import type { ConditionMap } from "../generation/sampler.js";
import type { SeededRng } from "../generation/rng.js";
import type { DataRow, FeatureSpec, ToleranceConfig } from "../types.js";
import {
  classifyDeviation,
  resolveEffectiveTolerance,
  validateToleranceConfig,
} from "./tolerance.js";
import type {
  ModelFailureRecord,
  PerturbationPair,
  RuleEvaluationOutcome,
} from "./types.js";

export interface InvarianceRuleConfig extends ToleranceConfig {
  readonly id?: string;
  readonly feature: string;
  readonly conditions?: ConditionMap;
  readonly rationale?: string;
}

export function validateInvarianceRule(
  rule: InvarianceRuleConfig,
  spec: FeatureSpec | undefined
): void {
  if (!spec) {
    throw new Error(`Invariance rule references unknown feature "${rule.feature}".`);
  }
  validateToleranceConfig(rule, `Invariance(${rule.feature})`);
}

export function buildInvariancePairs(
  rows: readonly DataRow[],
  rule: InvarianceRuleConfig,
  spec: FeatureSpec,
  rng: SeededRng
): PerturbationPair[] {
  const pairs: PerturbationPair[] = [];

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex] as DataRow;
    const orig = row[rule.feature];
    const modified = pickInvariantReplacement(orig, spec, rng);
    if (modified === orig) continue;

    pairs.push({
      rowIndex,
      originalInput: { ...row },
      modifiedInput: { ...row, [rule.feature]: modified },
    });
  }

  return pairs;
}

function pickInvariantReplacement(
  original: unknown,
  spec: FeatureSpec,
  rng: SeededRng
): unknown {
  if (spec.allowed && spec.allowed.length > 1) {
    const candidates = spec.allowed.filter((val) => val !== original);
    if (candidates.length > 0) {
      return rng.pick(candidates);
    }
  }

  if (spec.type === "boolean") {
    return typeof original === "boolean" ? !original : true;
  }

  if (spec.type === "number") {
    const min = spec.min ?? 0;
    const max = spec.max ?? (typeof original === "number" ? original + 100 : 100);
    if (min < max) {
      const candidate = rng.nextFloat(min, max);
      return candidate !== original ? candidate : max;
    }
    return original;
  }

  const base = typeof original === "string" ? original : "item";
  return `${base}_alt_${rng.nextInt(100, 999)}`;
}

export function evaluateInvariancePairs(
  ruleId: string,
  rule: InvarianceRuleConfig,
  pairs: readonly PerturbationPair[],
  originalOutputs: readonly number[],
  modifiedOutputs: readonly number[]
): RuleEvaluationOutcome {
  let passCount = 0;
  let warnCount = 0;
  let failCount = 0;
  const failures: ModelFailureRecord[] = [];

  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i] as PerturbationPair;
    const yOrig = originalOutputs[i] as number;
    const yMod = modifiedOutputs[i] as number;
    const delta = yMod - yOrig;
    const absChange = Math.abs(delta);
    const effTol = resolveEffectiveTolerance(yOrig, rule);
    const status = classifyDeviation(absChange, effTol, rule.warnThreshold);

    if (status === "pass") {
      passCount++;
    } else if (status === "warn") {
      warnCount++;
    } else {
      failCount++;
      failures.push({
        ruleId,
        ruleType: "invariance",
        rowIndex: pair.rowIndex,
        feature: rule.feature,
        originalInput: pair.originalInput,
        modifiedInput: pair.modifiedInput,
        originalOutput: yOrig,
        modifiedOutput: yMod,
        observedDelta: Number(delta.toFixed(6)),
        effectiveTolerance: effTol,
        reason: `Invariance violated on "${rule.feature}": prediction changed by ${absChange.toFixed(4)} (> tol ${effTol}).`,
        ...(rule.rationale !== undefined ? { rationale: rule.rationale } : {}),
      });
    }
  }

  return {
    ruleId,
    ruleType: "invariance",
    feature: rule.feature,
    evaluatedCount: pairs.length,
    passCount,
    warnCount,
    failCount,
    status: failCount > 0 ? "fail" : warnCount > 0 ? "warn" : "pass",
    failures,
  };
}
