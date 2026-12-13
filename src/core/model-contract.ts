import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createFailureStorePayload, saveFailureStore } from "../failures/store.js";
import { createSeededRng, type SeededRng } from "../generation/rng.js";
import { renderModelReportHTML, writeHTMLReport } from "../reporting/html-export.js";
import { matchesConditions, sampleRows, type ConditionMap } from "../generation/sampler.js";
import {
  buildBoundaryPairs,
  evaluateBoundaryResults,
  validateBoundaryRule,
  type BoundaryRuleConfig,
} from "../rules/boundary.js";
import {
  buildCounterfactualPairs,
  evaluateCounterfactualPairs,
  validateCounterfactualRule,
  type CounterfactualRuleConfig,
} from "../rules/counterfactual.js";
import {
  buildInvariancePairs,
  evaluateInvariancePairs,
  validateInvarianceRule,
  type InvarianceRuleConfig,
} from "../rules/invariance.js";
import {
  buildMonotonicityPairs,
  evaluateMonotonicityPairs,
  validateMonotonicityRule,
  type MonotonicityRuleConfig,
} from "../rules/monotonicity.js";
import type {
  ModelFailureRecord,
  PerturbationPair,
  RuleEvaluationOutcome,
} from "../rules/types.js";
import type { DataRow, FeatureSchema, ModelAdapter } from "../types.js";
import { validateFeatureSchema, validateRows } from "../validation/schema.js";

export interface ModelContractOptions {
  readonly model: ModelAdapter;
  readonly features: FeatureSchema;
  readonly seed?: number;
  readonly maxSamples?: number;
  /** Use adapter.predictProba instead of adapter.predict when true. */
  readonly usePredictProba?: boolean;
}

export interface ModelContractReportData {
  readonly schemaVersion: "1.0";
  readonly modelName: string;
  readonly seed: number;
  readonly sampledRows: number;
  readonly passed: boolean;
  readonly summary: {
    readonly totalRules: number;
    readonly passedRules: number;
    readonly warnedRules: number;
    readonly failedRules: number;
    readonly totalFailures: number;
  };
  readonly rules: RuleEvaluationOutcome[];
  readonly failures: ModelFailureRecord[];
}

type RegisteredRule =
  | { kind: "monotonicity"; id: string; config: MonotonicityRuleConfig }
  | { kind: "invariance"; id: string; config: InvarianceRuleConfig }
  | { kind: "boundary"; id: string; config: BoundaryRuleConfig }
  | { kind: "counterfactual"; id: string; config: CounterfactualRuleConfig };

/** Structured behavioural evaluation report returned by ModelContract.test(). */
export class ModelContractReport {
  public readonly data: ModelContractReportData;

  constructor(data: ModelContractReportData) {
    this.data = data;
  }

  get passed(): boolean {
    return this.data.passed;
  }

  get failedCount(): number {
    return this.data.summary.totalFailures;
  }

  /** Prints a concise summary of all evaluated rules and sample failures. */
  printSummary(): void {
    const { modelName, sampledRows, passed, summary, rules, failures } = this.data;
    console.log(
      `\n[ModelContract:${modelName}] ${passed ? "PASS" : "FAIL"} — ${sampledRows} rows sampled | ` +
        `rules=${summary.totalRules} (pass=${summary.passedRules}, warn=${summary.warnedRules}, fail=${summary.failedRules}) | ` +
        `failures=${summary.totalFailures}`
    );
    for (const rule of rules) {
      console.log(
        `  - [${rule.status.toUpperCase()}] ${rule.ruleId} (${rule.evaluatedCount} pairs: ` +
          `pass=${rule.passCount}, warn=${rule.warnCount}, fail=${rule.failCount})`
      );
    }
    if (failures.length > 0) {
      console.log(`  Showing first ${Math.min(5, failures.length)} failure(s):`);
      for (const f of failures.slice(0, 5)) {
        console.log(`    * [${f.ruleId}] row ${f.rowIndex}: ${f.reason}`);
      }
    }
  }

  toJSON(): ModelContractReportData {
    return this.data;
  }

  async exportJSON(filePath: string): Promise<void> {
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, JSON.stringify(this.data, null, 2), "utf-8");
  }

  /** Saves recorded failures in a versioned JSON format for regression replay. */
  async saveFailures(filePath: string): Promise<void> {
    const payload = createFailureStorePayload(this.data.failures, {
      modelName: this.data.modelName,
      seed: this.data.seed,
    });
    await saveFailureStore(filePath, payload);
  }

  /** Exports a self-contained HTML report for team/stakeholder review. */
  async exportHTML(filePath: string): Promise<void> {
    await writeHTMLReport(filePath, renderModelReportHTML(this.data));
  }
}

/**
 * Fluent contract engine for testing trained ML models against explicit
 * behavioral rules (monotonicity, invariance, boundary, counterfactual sensitivity).
 */
export class ModelContract {
  private readonly model: ModelAdapter;
  private readonly features: FeatureSchema;
  private readonly seed: number;
  private readonly maxSamples: number | undefined;
  private readonly usePredictProba: boolean;
  private readonly rules: RegisteredRule[] = [];

  constructor(options: ModelContractOptions) {
    if (!options.model || typeof options.model.predict !== "function") {
      throw new Error("ModelContract requires a valid ModelAdapter with a predict() method.");
    }
    if (options.usePredictProba && typeof options.model.predictProba !== "function") {
      throw new Error(
        `Model "${options.model.name}" does not implement predictProba(), but usePredictProba is true.`
      );
    }
    validateFeatureSchema(options.features);

    this.model = options.model;
    this.features = options.features;
    this.seed = options.seed ?? 42;
    this.maxSamples = options.maxSamples;
    this.usePredictProba = options.usePredictProba ?? false;
  }

  /** Adds a monotonicity expectation on a numeric feature. */
  addMonotonicity(config: MonotonicityRuleConfig): this {
    validateMonotonicityRule(config, this.features[config.feature]);
    const id = config.id ?? `monotonicity:${config.feature}:${config.direction}`;
    this.rules.push({ kind: "monotonicity", id, config });
    return this;
  }

  /** Adds an invariance expectation for an irrelevant feature. */
  addInvariance(config: InvarianceRuleConfig): this {
    validateInvarianceRule(config, this.features[config.feature]);
    const id = config.id ?? `invariance:${config.feature}`;
    this.rules.push({ kind: "invariance", id, config });
    return this;
  }

  /** Adds a valid-range boundary / edge-value check. */
  addBoundary(config: BoundaryRuleConfig): this {
    validateBoundaryRule(config, this.features[config.feature]);
    const id = config.id ?? `boundary:${config.feature}`;
    this.rules.push({ kind: "boundary", id, config });
    return this;
  }

  /** Adds a controlled what-if sensitivity check (not causal proof). */
  addCounterfactual(config: CounterfactualRuleConfig): this {
    validateCounterfactualRule(config, this.features);
    const id = config.id ?? `counterfactual:${config.feature}`;
    this.rules.push({ kind: "counterfactual", id, config });
    return this;
  }

  /** Validates `rows` and executes all configured behavioural rules. */
  async test(rows: readonly DataRow[]): Promise<ModelContractReport> {
    if (this.rules.length === 0) {
      throw new Error("ModelContract has no rules configured. Add at least one rule before testing.");
    }

    const rowValidation = validateRows(rows, this.features);
    if (!rowValidation.valid) {
      const sample = rowValidation.issues
        .slice(0, 3)
        .map((i) => `row ${i.rowIndex} (${i.feature}): ${i.reason}`)
        .join("; ");
      throw new Error(
        `Input validation failed with ${rowValidation.issues.length} issue(s): ${sample}`
      );
    }

    const rng = createSeededRng(this.seed);
    const sampled = sampleRows(rows, this.maxSamples, rng);
    const outcomes: RuleEvaluationOutcome[] = [];
    const allFailures: ModelFailureRecord[] = [];

    for (const registered of this.rules) {
      const outcome = await this.evaluateSingleRule(registered, sampled, rng);
      outcomes.push(outcome);
      allFailures.push(...outcome.failures);
    }

    const passedRules = outcomes.filter((o) => o.status === "pass").length;
    const warnedRules = outcomes.filter((o) => o.status === "warn").length;
    const failedRules = outcomes.filter((o) => o.status === "fail").length;

    return new ModelContractReport({
      schemaVersion: "1.0",
      modelName: this.model.name,
      seed: this.seed,
      sampledRows: sampled.length,
      passed: failedRules === 0,
      summary: {
        totalRules: outcomes.length,
        passedRules,
        warnedRules,
        failedRules,
        totalFailures: allFailures.length,
      },
      rules: outcomes,
      failures: allFailures,
    });
  }

  private async evaluateSingleRule(
    registered: RegisteredRule,
    sampled: readonly DataRow[],
    rng: SeededRng
  ): Promise<RuleEvaluationOutcome> {
    const eligible = filterEligibleRows(sampled, registered.config.conditions);
    const pairs = this.buildPairsForRule(registered, eligible, rng);

    if (pairs.length === 0) {
      return {
        ruleId: registered.id,
        ruleType: registered.kind,
        feature: registered.config.feature,
        evaluatedCount: 0,
        passCount: 0,
        warnCount: 0,
        failCount: 0,
        status: "pass",
        failures: [],
      };
    }

    const predictFn = this.usePredictProba
      ? this.model.predictProba!.bind(this.model)
      : this.model.predict.bind(this.model);

    const originalInputs = pairs.map((p) => p.originalInput);
    const modifiedInputs = pairs.map((p) => p.modifiedInput);

    // For boundary tests, model crashes or non-finite values should be caught as failures if needed
    const [origPreds, modPreds] = await Promise.all([
      predictFn(originalInputs),
      registered.kind === "boundary"
        ? safeBoundaryPredict(predictFn, modifiedInputs)
        : predictFn(modifiedInputs),
    ]);

    switch (registered.kind) {
      case "monotonicity":
        return evaluateMonotonicityPairs(
          registered.id,
          registered.config,
          pairs,
          origPreds,
          modPreds
        );
      case "invariance":
        return evaluateInvariancePairs(
          registered.id,
          registered.config,
          pairs,
          origPreds,
          modPreds
        );
      case "boundary":
        return evaluateBoundaryResults(
          registered.id,
          registered.config,
          pairs,
          origPreds,
          modPreds
        );
      case "counterfactual":
        return evaluateCounterfactualPairs(
          registered.id,
          registered.config,
          pairs,
          origPreds,
          modPreds
        );
    }
  }

  private buildPairsForRule(
    registered: RegisteredRule,
    eligible: readonly DataRow[],
    rng: SeededRng
  ): PerturbationPair[] {
    switch (registered.kind) {
      case "monotonicity":
        return buildMonotonicityPairs(
          eligible,
          registered.config,
          this.features[registered.config.feature]!,
          rng
        );
      case "invariance":
        return buildInvariancePairs(
          eligible,
          registered.config,
          this.features[registered.config.feature]!,
          rng
        );
      case "boundary":
        return buildBoundaryPairs(
          eligible,
          registered.config,
          this.features[registered.config.feature]!
        );
      case "counterfactual":
        return buildCounterfactualPairs(eligible, registered.config, this.features);
    }
  }
}

function filterEligibleRows(
  rows: readonly DataRow[],
  conditions: ConditionMap | undefined
): DataRow[] {
  if (!conditions) return [...rows];
  return rows.filter((row) => matchesConditions(row, conditions));
}

async function safeBoundaryPredict(
  predictFn: (rows: readonly DataRow[]) => Promise<number[]>,
  inputs: readonly DataRow[]
): Promise<number[]> {
  try {
    return await predictFn(inputs);
  } catch {
    return Promise.all(
      inputs.map(async (row) => {
        try {
          const out = await predictFn([row]);
          return out[0] ?? Number.NaN;
        } catch {
          return Number.NaN;
        }
      })
    );
  }
}
