import type { ConditionMap } from "../generation/sampler.js";
import type { DataRow, FeatureSchema } from "../types.js";
import type {
  ModelFailureRecord,
  PerturbationPair,
  RuleEvaluationOutcome,
} from "./types.js";

/**
 * Controlled "what-if" perturbation sensitivity test.
 * Explicitly inspects sensitivity under controlled input overrides (not causal proof).
 */
export interface CounterfactualRuleConfig {
  readonly id?: string;
  /** Primary feature label for reporting. */
  readonly feature: string;
  /** Feature delta (numeric) OR explicit value override. */
  readonly delta?: number;
  readonly setValue?: unknown;
  /** Optional minimum expected absolute change in prediction. */
  readonly minChange?: number;
  /** Optional maximum allowed absolute change in prediction. */
  readonly maxChange?: number;
  readonly conditions?: ConditionMap;
  readonly rationale?: string;
}

export function validateCounterfactualRule(
  rule: CounterfactualRuleConfig,
  schema: FeatureSchema
): void {
  const spec = schema[rule.feature];
  if (!spec) {
    throw new Error(`Counterfactual rule references unknown feature "${rule.feature}".`);
  }
  if (rule.delta === undefined && rule.setValue === undefined) {
    throw new Error(
      `Counterfactual rule on "${rule.feature}" requires either \`delta\` or \`setValue\`.`
    );
  }
  if (rule.delta !== undefined && spec.type !== "number") {
    throw new Error(
      `Counterfactual \`delta\` requires numeric feature, got "${spec.type}".`
    );
  }
}

export function buildCounterfactualPairs(
  rows: readonly DataRow[],
  rule: CounterfactualRuleConfig,
  schema: FeatureSchema
): PerturbationPair[] {
  const spec = schema[rule.feature]!;
  const pairs: PerturbationPair[] = [];

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex] as DataRow;
    let nextVal = rule.setValue;

    if (rule.delta !== undefined) {
      const curr = row[rule.feature];
      if (typeof curr !== "number" || !Number.isFinite(curr)) continue;
      const min = spec.min ?? -Infinity;
      const max = spec.max ?? Infinity;
      nextVal = Math.min(max, Math.max(min, curr + rule.delta));
    }

    if (nextVal === row[rule.feature]) continue;

    pairs.push({
      rowIndex,
      originalInput: { ...row },
      modifiedInput: { ...row, [rule.feature]: nextVal },
    });
  }

  return pairs;
}

export function evaluateCounterfactualPairs(
  ruleId: string,
  rule: CounterfactualRuleConfig,
  pairs: readonly PerturbationPair[],
  originalOutputs: readonly number[],
  modifiedOutputs: readonly number[]
): RuleEvaluationOutcome {
  let passCount = 0;
  let failCount = 0;
  const failures: ModelFailureRecord[] = [];

  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i] as PerturbationPair;
    const yOrig = originalOutputs[i] as number;
    const yMod = modifiedOutputs[i] as number;
    const delta = yMod - yOrig;
    const absChange = Math.abs(delta);

    const belowMin = rule.minChange !== undefined && absChange < rule.minChange;
    const aboveMax = rule.maxChange !== undefined && absChange > rule.maxChange;

    if (!belowMin && !aboveMax) {
      passCount++;
    } else {
      failCount++;
      failures.push({
        ruleId,
        ruleType: "counterfactual",
        rowIndex: pair.rowIndex,
        feature: rule.feature,
        originalInput: pair.originalInput,
        modifiedInput: pair.modifiedInput,
        originalOutput: yOrig,
        modifiedOutput: yMod,
        observedDelta: Number(delta.toFixed(6)),
        effectiveTolerance: rule.maxChange ?? rule.minChange ?? 0,
        reason: belowMin
          ? `Counterfactual sensitivity too low on "${rule.feature}": |delta|=${absChange.toFixed(4)} < minChange ${rule.minChange}.`
          : `Counterfactual sensitivity too high on "${rule.feature}": |delta|=${absChange.toFixed(4)} > maxChange ${rule.maxChange}.`,
        ruleMeta: {
          ...(rule.minChange !== undefined ? { minChange: rule.minChange } : {}),
          ...(rule.maxChange !== undefined ? { maxChange: rule.maxChange } : {}),
        },
        ...(rule.rationale !== undefined ? { rationale: rule.rationale } : {}),
      });
    }
  }

  return {
    ruleId,
    ruleType: "counterfactual",
    feature: rule.feature,
    evaluatedCount: pairs.length,
    passCount,
    warnCount: 0,
    failCount,
    status: failCount > 0 ? "fail" : "pass",
    failures,
  };
}
