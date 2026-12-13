import type { ConditionMap } from "../generation/sampler.js";
import type { DataRow, FeatureSpec } from "../types.js";
import type {
  ModelFailureRecord,
  PerturbationPair,
  RuleEvaluationOutcome,
} from "./types.js";

export interface BoundaryRuleConfig {
  readonly id?: string;
  readonly feature: string;
  /** Explicit edge values to test; defaults to schema [min, max] when omitted. */
  readonly values?: readonly unknown[];
  /** Optional allowed prediction range for edge inputs. */
  readonly outputMin?: number;
  readonly outputMax?: number;
  readonly conditions?: ConditionMap;
  readonly rationale?: string;
}

export function validateBoundaryRule(
  rule: BoundaryRuleConfig,
  spec: FeatureSpec | undefined
): void {
  if (!spec) {
    throw new Error(`Boundary rule references unknown feature "${rule.feature}".`);
  }
  const values = resolveBoundaryValues(rule, spec);
  if (values.length === 0) {
    throw new Error(
      `Boundary rule on "${rule.feature}" needs explicit \`values\` or schema \`min\`/\`max\`.`
    );
  }
}

export function resolveBoundaryValues(
  rule: BoundaryRuleConfig,
  spec: FeatureSpec
): unknown[] {
  if (rule.values && rule.values.length > 0) {
    return [...rule.values];
  }
  const defaults: unknown[] = [];
  if (spec.min !== undefined) defaults.push(spec.min);
  if (spec.max !== undefined && spec.max !== spec.min) defaults.push(spec.max);
  return defaults;
}

export function buildBoundaryPairs(
  rows: readonly DataRow[],
  rule: BoundaryRuleConfig,
  spec: FeatureSpec
): PerturbationPair[] {
  const edgeValues = resolveBoundaryValues(rule, spec);
  const pairs: PerturbationPair[] = [];

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex] as DataRow;
    for (const edgeVal of edgeValues) {
      pairs.push({
        rowIndex,
        originalInput: { ...row },
        modifiedInput: { ...row, [rule.feature]: edgeVal },
      });
    }
  }

  return pairs;
}

export function evaluateBoundaryResults(
  ruleId: string,
  rule: BoundaryRuleConfig,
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
    const outMin = rule.outputMin ?? -Infinity;
    const outMax = rule.outputMax ?? Infinity;

    const validFinite = typeof yMod === "number" && Number.isFinite(yMod);
    const inRange = validFinite && yMod >= outMin && yMod <= outMax;

    if (inRange) {
      passCount++;
    } else {
      failCount++;
      failures.push({
        ruleId,
        ruleType: "boundary",
        rowIndex: pair.rowIndex,
        feature: rule.feature,
        originalInput: pair.originalInput,
        modifiedInput: pair.modifiedInput,
        originalOutput: yOrig,
        modifiedOutput: yMod,
        observedDelta: Number.isFinite(yMod) ? Number((yMod - yOrig).toFixed(6)) : Number.NaN,
        effectiveTolerance: 0,
        reason: !validFinite
          ? `Boundary value "${String(pair.modifiedInput[rule.feature])}" produced non-finite output: ${String(yMod)}.`
          : `Boundary prediction ${yMod} outside allowed output range [${outMin}, ${outMax}].`,
        ruleMeta: {
          ...(rule.outputMin !== undefined ? { outputMin: rule.outputMin } : {}),
          ...(rule.outputMax !== undefined ? { outputMax: rule.outputMax } : {}),
        },
        ...(rule.rationale !== undefined ? { rationale: rule.rationale } : {}),
      });
    }
  }

  return {
    ruleId,
    ruleType: "boundary",
    feature: rule.feature,
    evaluatedCount: pairs.length,
    passCount,
    warnCount: 0,
    failCount,
    status: failCount > 0 ? "fail" : "pass",
    failures,
  };
}
