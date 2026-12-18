import { evaluateEmpiricalTrend } from "./trend.js";
import type { DataRow, FeatureSchema } from "../types.js";
import { inferSchema } from "./data-contract.js";

export interface ColumnProfile {
  readonly column: string;
  readonly type: "number" | "string" | "boolean";
  readonly totalRows: number;
  readonly missingCount: number;
  readonly missingRate: number;
  readonly uniqueCount: number;
  readonly min?: number;
  readonly max?: number;
  readonly mean?: number;
  readonly sampleValues: string[];
}

export interface AutoTrendInsight {
  readonly x: string;
  readonly y: string;
  readonly spearmanCorrelation: number;
  readonly direction: "increasing" | "decreasing";
}

export interface DatasetProfile {
  readonly totalRows: number;
  readonly totalColumns: number;
  readonly columns: ColumnProfile[];
  readonly likelyIdColumns: string[];
  readonly duplicateIdColumns: Array<{ column: string; duplicateCount: number }>;
  readonly topCorrelations: AutoTrendInsight[];
}

function isMissing(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "number" && Number.isNaN(value));
}

function looksLikeIdColumn(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === "id" ||
    lower === "uuid" ||
    lower.endsWith("_id") ||
    lower.endsWith("-id") ||
    /^(?:user|customer|applicant|product|review|order|record|device|account|session|row|item)id$/i.test(
      name
    ) ||
    /[a-z]Id$/.test(name)
  );
}

/**
 * Generates an automatic health and statistical profile for any tabular dataset.
 */
export function profileDataset(
  rows: readonly DataRow[],
  schema?: FeatureSchema
): DatasetProfile {
  if (rows.length === 0) {
    throw new Error("Cannot profile an empty dataset.");
  }

  const resolvedSchema = schema ?? inferSchema(rows);
  const columns: ColumnProfile[] = [];
  const likelyIdColumns: string[] = [];
  const duplicateIdColumns: Array<{ column: string; duplicateCount: number }> = [];
  const numericCols: string[] = [];

  for (const [col, spec] of Object.entries(resolvedSchema)) {
    let missingCount = 0;
    const uniqueSet = new Set<string>();
    const nums: number[] = [];
    const samples: string[] = [];

    for (const row of rows) {
      const val = row[col];
      if (isMissing(val)) {
        missingCount++;
        continue;
      }
      const strVal = String(val);
      uniqueSet.add(`${typeof val}:${strVal}`);
      if (samples.length < 3 && !samples.includes(strVal)) {
        samples.push(strVal.length > 32 ? `${strVal.slice(0, 29)}...` : strVal);
      }
      if (typeof val === "number" && Number.isFinite(val)) {
        nums.push(val);
      }
    }

    const nonNullCount = rows.length - missingCount;
    if (spec.type === "number" && nums.length >= 3) {
      numericCols.push(col);
    }

    if (looksLikeIdColumn(col) && nonNullCount > 0) {
      likelyIdColumns.push(col);
      if (uniqueSet.size < nonNullCount) {
        duplicateIdColumns.push({
          column: col,
          duplicateCount: nonNullCount - uniqueSet.size,
        });
      }
    }

    let min: number | undefined;
    let max: number | undefined;
    let mean: number | undefined;
    if (spec.type === "number" && nums.length > 0) {
      min = Math.min(...nums);
      max = Math.max(...nums);
      mean = Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(4));
    }

    columns.push({
      column: col,
      type: spec.type,
      totalRows: rows.length,
      missingCount,
      missingRate: Number((missingCount / rows.length).toFixed(4)),
      uniqueCount: uniqueSet.size,
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(mean !== undefined ? { mean } : {}),
      sampleValues: samples,
    });
  }

  // Compute top correlations across up to first 6 numeric columns to keep O(1) fast
  const topCorrelations: AutoTrendInsight[] = [];
  const candidateCols = numericCols.slice(0, 6);
  for (let i = 0; i < candidateCols.length; i++) {
    for (let j = i + 1; j < candidateCols.length; j++) {
      const x = candidateCols[i] as string;
      const y = candidateCols[j] as string;
      const res = evaluateEmpiricalTrend(rows, {
        x,
        y,
        direction: "increasing",
        minCorrelation: 0,
      });
      if (Math.abs(res.spearmanCorrelation) >= 0.3) {
        topCorrelations.push({
          x,
          y,
          spearmanCorrelation: res.spearmanCorrelation,
          direction: res.spearmanCorrelation >= 0 ? "increasing" : "decreasing",
        });
      }
    }
  }
  topCorrelations.sort(
    (a, b) => Math.abs(b.spearmanCorrelation) - Math.abs(a.spearmanCorrelation)
  );

  return {
    totalRows: rows.length,
    totalColumns: columns.length,
    columns,
    likelyIdColumns,
    duplicateIdColumns,
    topCorrelations: topCorrelations.slice(0, 5),
  };
}

/** Prints a concise terminal health summary for a DatasetProfile. */
export function printDatasetProfile(profile: DatasetProfile): void {
  console.log(
    `\n[Dataset Profile] ${profile.totalRows} rows x ${profile.totalColumns} columns`
  );
  for (const c of profile.columns) {
    const missPct = `${(c.missingRate * 100).toFixed(1)}%`;
    const rangeInfo =
      c.min !== undefined && c.max !== undefined
        ? `min=${c.min}, max=${c.max}, mean=${c.mean}`
        : `samples=[${c.sampleValues.join(", ")}]`;
    console.log(
      `  * ${c.column} (${c.type}) | unique=${c.uniqueCount} | missing=${c.missingCount} (${missPct}) | ${rangeInfo}`
    );
  }
  if (profile.duplicateIdColumns.length > 0) {
    for (const dup of profile.duplicateIdColumns) {
      console.log(
        `  ! Duplicate ID alert: "${dup.column}" has ${dup.duplicateCount} duplicate value(s).`
      );
    }
  }
  if (profile.topCorrelations.length > 0) {
    console.log("  Top detected numeric trends (Spearman):");
    for (const t of profile.topCorrelations) {
      console.log(`    - ${t.x} -> ${t.y}: rho=${t.spearmanCorrelation} (${t.direction})`);
    }
  }
}
