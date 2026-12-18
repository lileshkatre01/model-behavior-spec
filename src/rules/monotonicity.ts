import type { ConditionMap } from "../generation/sampler.js";
import type { SeededRng } from "../generation/rng.js";
import type {
  DataRow,
  FeatureSpec,
  MonotonicDirection,
  ToleranceConfig,
} from "../types.js";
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

export interface MonotonicityRuleConfig extends ToleranceConfig {
  readonly id?: string;
  readonly feature: string;
  readonly direction: MonotonicDirection;
  /** Optional fixed positive increment; otherwise chosen deterministically inside bounds. */
  readonly step?: number;
  readonly conditions?: ConditionMap;
  readonly rationale?: string;
}

/**
 * Parses shorthand monotonicity tokens like "+debt", "-income", or "debt:increasing".
 */
export function parseMonotonicShorthand(token: string): {
  feature: string;
  direction: MonotonicDirection;
} {
  const trimmed = token.trim();
  if (trimmed.startsWith("+") && trimmed.length > 1) {
    return { feature: trimmed.slice(1).trim(), direction: "increasing" };
  }
  if (trimmed.startsWith("-") && trimmed.length > 1) {
    return { feature: trimmed.slice(1).trim(), direction: "decreasing" };
  }
  const [feature, dir] = trimmed.split(":");
  if (feature && feature.trim().length > 0 && (dir === "increasing" || dir === "decreasing")) {
    return { feature: feature.trim(), direction: dir };
  }
  throw new Error(
    `Invalid monotonic shorthand "${token}". Use "+feature", "-feature", or "feature:increasing|decreasing".`
  );
}

export function validateMonotonicityRule(
  rule: MonotonicityRuleConfig,
  spec: FeatureSpec | undefined
): void {
  if (!spec) {
    throw new Error(`Monotonicity rule references unknown feature "${rule.feature}".`);
  }
  if (spec.type !== "number") {
    throw new Error(
      `Monotonicity rule requires numeric feature, but "${rule.feature}" has type "${spec.type}".`
    );
  }
  if (rule.direction !== "increasing" && rule.direction !== "decreasing") {
    throw new Error(
      `Monotonicity rule direction must be "increasing" or "decreasing", got "${String(rule.direction)}".`
    );
  }
  if (rule.step !== undefined && (!Number.isFinite(rule.step) || rule.step <= 0)) {
    throw new Error(`Monotonicity rule "${rule.feature}" step must be a positive number.`);
  }
  validateToleranceConfig(rule, `Monotonicity(${rule.feature})`);
}

export function buildMonotonicityPairs(
  rows: readonly DataRow[],
  rule: MonotonicityRuleConfig,
  spec: FeatureSpec,
  rng: SeededRng
): PerturbationPair[] {
  const pairs: PerturbationPair[] = [];

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex] as DataRow;
    const rawVal = row[rule.feature];
    if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) {
      continue;
    }

    const perturbedVal = computeMonotonicValue(rawVal, spec, rule.step, rng);
    if (perturbedVal === null || perturbedVal === rawVal) {
      continue;
    }

    pairs.push({
      rowIndex,
      originalInput: { ...row },
      modifiedInput: { ...row, [rule.feature]: perturbedVal },
    });
  }

  return pairs;
}

function computeMonotonicValue(
  current: number,
  spec: FeatureSpec,
  step: number | undefined,
  rng: SeededRng
): number | null {
  const min = spec.min ?? -Infinity;
  const max = spec.max ?? Infinity;

  if (step !== undefined) {
    if (current + step <= max) return current + step;
    if (current - step >= min) return current - step;
    return null;
  }

  const span =
    Number.isFinite(min) && Number.isFinite(max)
      ? Math.max(max - min, 1e-6)
      : Math.max(Math.abs(current) * 0.5, 1);

  if (current < max) {
    const upperBound = Number.isFinite(max) ? max : current + span;
    const delta = rng.nextFloat(0.1, 0.5) * (upperBound - current);
    return Math.min(upperBound, current + Math.max(delta, 1e-6));
  }

  if (current > min) {
    const lowerBound = Number.isFinite(min) ? min : current - span;
    const delta = rng.nextFloat(0.1, 0.5) * (current - lowerBound);
    return Math.max(lowerBound, current - Math.max(delta, 1e-6));
  }

  return null;
}

export function evaluateMonotonicityPairs(
  ruleId: string,
  rule: MonotonicityRuleConfig,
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
    const xOrig = pair.originalInput[rule.feature] as number;
    const xMod = pair.modifiedInput[rule.feature] as number;
    const yOrig = originalOutputs[i] as number;
    const yMod = modifiedOutputs[i] as number;

    const inputIncreased = xMod > xOrig;
    const rawDiff = yMod - yOrig;
    // Signed violation > 0 means prediction moved opposite to expected direction
    const expectedPositive =
      (rule.direction === "increasing" && inputIncreased) ||
      (rule.direction === "decreasing" && !inputIncreased);
    const violation = expectedPositive ? -rawDiff : rawDiff;

    const effTol = resolveEffectiveTolerance(yOrig, rule);
    const status =
      violation <= 0
        ? "pass"
        : classifyDeviation(violation, effTol, rule.warnThreshold);

    if (status === "pass") {
      passCount++;
    } else if (status === "warn") {
      warnCount++;
    } else {
      failCount++;
      failures.push({
        ruleId,
        ruleType: "monotonicity",
        rowIndex: pair.rowIndex,
        feature: rule.feature,
        originalInput: pair.originalInput,
        modifiedInput: pair.modifiedInput,
        originalOutput: yOrig,
        modifiedOutput: yMod,
        observedDelta: Number(rawDiff.toFixed(6)),
        effectiveTolerance: effTol,
        reason: `Monotonicity (${rule.direction}) violated on "${rule.feature}": input ${xOrig} -> ${xMod}, prediction ${yOrig} -> ${yMod} (violation ${violation.toFixed(4)} > tol ${effTol}).`,
        ruleMeta: { direction: rule.direction },
        ...(rule.rationale !== undefined ? { rationale: rule.rationale } : {}),
      });
    }
  }

  return {
    ruleId,
    ruleType: "monotonicity",
    feature: rule.feature,
    evaluatedCount: pairs.length,
    passCount,
    warnCount,
    failCount,
    status: failCount > 0 ? "fail" : warnCount > 0 ? "warn" : "pass",
    failures,
  };
}
