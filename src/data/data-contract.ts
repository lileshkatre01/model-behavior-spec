import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { renderDataReportHTML, writeHTMLReport } from "../reporting/html-export.js";
import type {
  DataRow,
  FeatureSchema,
  FeatureSpec,
  RuleStatus,
  ValidationIssue,
} from "../types.js";
import { validateFeatureSchema, validateRows } from "../validation/schema.js";
import {
  evaluateEmpiricalTrend,
  type EmpiricalTrendSpec,
} from "./trend.js";

export interface DataCheckResult {
  readonly id: string;
  readonly kind: "schema" | "missing_rate" | "uniqueness" | "empirical_trend";
  readonly status: RuleStatus;
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

export interface DataContractReportData {
  readonly schemaVersion: "1.0";
  readonly passed: boolean;
  readonly checkedRows: number;
  readonly summary: {
    readonly passCount: number;
    readonly warnCount: number;
    readonly failCount: number;
  };
  readonly checks: DataCheckResult[];
  readonly rowIssues: ValidationIssue[];
}

/**
 * Infers a baseline FeatureSchema directly from sample rows (used by quickDataCheck / CLI init).
 */
export function inferSchema(rows: readonly DataRow[]): FeatureSchema {
  if (rows.length === 0) {
    throw new Error("Cannot infer schema from an empty dataset.");
  }

  const columns = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      columns.add(key);
    }
  }

  const schema: FeatureSchema = {};
  for (const col of columns) {
    let hasMissing = false;
    const types = new Set<string>();
    const nums: number[] = [];

    for (const row of rows) {
      const val = row[col];
      if (val === undefined || val === null || (typeof val === "number" && Number.isNaN(val))) {
        hasMissing = true;
        continue;
      }
      types.add(typeof val);
      if (typeof val === "number" && Number.isFinite(val)) {
        nums.push(val);
      }
    }

    let spec: FeatureSpec;
    if (types.size === 1 && types.has("number") && nums.length > 0) {
      spec = {
        type: "number",
        min: Math.min(...nums),
        max: Math.max(...nums),
        ...(hasMissing ? { nullable: true } : {}),
      };
    } else if (types.size === 1 && types.has("boolean")) {
      spec = { type: "boolean", ...(hasMissing ? { nullable: true } : {}) };
    } else {
      spec = { type: "string", ...(hasMissing ? { nullable: true } : {}) };
    }

    schema[col] = spec;
  }

  return schema;
}

/** Structured report produced by DataContract.validate(). */
export class DataContractReport {
  public readonly data: DataContractReportData;

  constructor(data: DataContractReportData) {
    this.data = data;
  }

  get passed(): boolean {
    return this.data.passed;
  }

  /** Prints a clean human-readable summary table to the console. */
  printSummary(): void {
    const { checkedRows, summary, checks, rowIssues, passed } = this.data;
    console.log(
      `\n[DataContract] ${passed ? "PASS" : "FAIL"} — ${checkedRows} rows checked | ` +
        `pass=${summary.passCount}, warn=${summary.warnCount}, fail=${summary.failCount}`
    );
    for (const check of checks) {
      console.log(`  - [${check.status.toUpperCase()}] ${check.id}: ${check.message}`);
    }
    if (rowIssues.length > 0) {
      console.log(`  Showing first ${Math.min(5, rowIssues.length)} of ${rowIssues.length} row issues:`);
      for (const issue of rowIssues.slice(0, 5)) {
        console.log(`    * row ${issue.rowIndex} (${issue.feature}): ${issue.reason}`);
      }
    }
  }

  toJSON(): DataContractReportData {
    return this.data;
  }

  /** Exports the structured data validation report to a JSON file. */
  async exportJSON(filePath: string): Promise<void> {
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, JSON.stringify(this.data, null, 2), "utf-8");
  }

  /** Exports a self-contained HTML data validation report. */
  async exportHTML(filePath: string): Promise<void> {
    await writeHTMLReport(filePath, renderDataReportHTML(this.data));
  }
}

export interface DataContractOptions {
  readonly features: FeatureSchema;
}

/**
 * Validates tabular datasets (CSV, JSON, row arrays) against schema, bounds,
 * missing-rate limits, uniqueness, and empirical analytics trends—without requiring an ML model.
 */
export class DataContract {
  private readonly features: FeatureSchema;
  private readonly missingRateRules: Array<{ feature: string; maxRate: number }> = [];
  private readonly uniqueRules: string[] = [];
  private readonly trendRules: EmpiricalTrendSpec[] = [];

  constructor(options: DataContractOptions) {
    validateFeatureSchema(options.features);
    this.features = options.features;
  }

  /** Fails if the fraction of null/undefined/NaN cells for `feature` exceeds `maxRate` (0..1). */
  expectMaxMissingRate(feature: string, maxRate: number): this {
    if (!Number.isFinite(maxRate) || maxRate < 0 || maxRate > 1) {
      throw new Error(`maxRate must be between 0 and 1, received: ${String(maxRate)}`);
    }
    this.missingRateRules.push({ feature, maxRate });
    return this;
  }

  /** Fails if any non-null value in `feature` appears more than once. */
  expectUnique(feature: string): this {
    if (!feature.trim()) {
      throw new Error("Unique feature name cannot be empty.");
    }
    this.uniqueRules.push(feature);
    return this;
  }

  /** Verifies an empirical monotonic trend between two numeric columns in the dataset. */
  expectTrend(spec: EmpiricalTrendSpec): this {
    this.trendRules.push(spec);
    return this;
  }

  /** Runs all configured dataset checks against `rows` and returns a DataContractReport. */
  validate(rows: readonly DataRow[]): DataContractReport {
    const rowValidation = validateRows(rows, this.features);
    const checks: DataCheckResult[] = [];

    checks.push({
      id: "schema_and_bounds",
      kind: "schema",
      status: rowValidation.valid ? "pass" : "fail",
      message: rowValidation.valid
        ? `All ${rowValidation.checkedRows} rows match schema and bounds.`
        : `Found ${rowValidation.issues.length} schema/bound violation(s).`,
      details: { issueCount: rowValidation.issues.length },
    });

    for (const rule of this.missingRateRules) {
      checks.push(checkMissingRate(rows, rule.feature, rule.maxRate));
    }

    for (const feature of this.uniqueRules) {
      checks.push(checkUniqueness(rows, feature));
    }

    for (const trend of this.trendRules) {
      const res = evaluateEmpiricalTrend(rows, trend);
      checks.push({
        id: `trend:${trend.x}->${trend.y}`,
        kind: "empirical_trend",
        status: res.status,
        message: res.reason,
        details: {
          sampleSize: res.sampleSize,
          spearmanCorrelation: res.spearmanCorrelation,
          direction: res.direction,
        },
      });
    }

    const passCount = checks.filter((c) => c.status === "pass").length;
    const warnCount = checks.filter((c) => c.status === "warn").length;
    const failCount = checks.filter((c) => c.status === "fail").length;

    return new DataContractReport({
      schemaVersion: "1.0",
      passed: failCount === 0,
      checkedRows: rows.length,
      summary: { passCount, warnCount, failCount },
      checks,
      rowIssues: rowValidation.issues,
    });
  }
}

function checkMissingRate(
  rows: readonly DataRow[],
  feature: string,
  maxRate: number
): DataCheckResult {
  let missingCount = 0;
  for (const row of rows) {
    const val = row[feature];
    if (val === undefined || val === null || (typeof val === "number" && Number.isNaN(val))) {
      missingCount++;
    }
  }
  const rate = missingCount / rows.length;
  const passed = rate <= maxRate;
  return {
    id: `missing_rate:${feature}`,
    kind: "missing_rate",
    status: passed ? "pass" : "fail",
    message: passed
      ? `Missing rate for "${feature}" is ${(rate * 100).toFixed(2)}% (limit ${(maxRate * 100).toFixed(2)}%).`
      : `Missing rate for "${feature}" is ${(rate * 100).toFixed(2)}%, exceeding limit ${(maxRate * 100).toFixed(2)}%.`,
    details: { missingCount, totalRows: rows.length, rate, maxRate },
  };
}

function checkUniqueness(rows: readonly DataRow[], feature: string): DataCheckResult {
  const seen = new Map<string, number>();
  const duplicates: Array<{ value: unknown; firstRow: number; duplicateRow: number }> = [];

  for (let i = 0; i < rows.length; i++) {
    const val = rows[i]?.[feature];
    if (val === undefined || val === null) continue;
    const key = `${typeof val}:${String(val)}`;
    const first = seen.get(key);
    if (first !== undefined) {
      duplicates.push({ value: val, firstRow: first, duplicateRow: i });
    } else {
      seen.set(key, i);
    }
  }

  const passed = duplicates.length === 0;
  return {
    id: `unique:${feature}`,
    kind: "uniqueness",
    status: passed ? "pass" : "fail",
    message: passed
      ? `All non-null values in "${feature}" are unique.`
      : `Found ${duplicates.length} duplicate value(s) in "${feature}".`,
    details: { duplicateCount: duplicates.length, sampleDuplicates: duplicates.slice(0, 5) },
  };
}

/**
 * Zero-config helper for notebooks & quick scripts: infers schema from rows and validates immediately.
 */
export function quickDataCheck(
  rows: readonly DataRow[],
  options: {
    unique?: readonly string[];
    trends?: readonly EmpiricalTrendSpec[];
  } = {}
): DataContractReport {
  const contract = new DataContract({ features: inferSchema(rows) });
  for (const col of options.unique ?? []) {
    contract.expectUnique(col);
  }
  for (const trend of options.trends ?? []) {
    contract.expectTrend(trend);
  }
  return contract.validate(rows);
}
