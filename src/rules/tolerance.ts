import type { RuleStatus, ToleranceConfig } from "../types.js";

/** Validates tolerance values so negative or NaN thresholds are rejected upfront. */
export function validateToleranceConfig(config: ToleranceConfig, ruleLabel: string): void {
  const { tolerance, relativeTolerance, warnThreshold } = config;
  if (tolerance !== undefined && (!Number.isFinite(tolerance) || tolerance < 0)) {
    throw new Error(`${ruleLabel}: tolerance must be a finite number >= 0.`);
  }
  if (
    relativeTolerance !== undefined &&
    (!Number.isFinite(relativeTolerance) || relativeTolerance < 0)
  ) {
    throw new Error(`${ruleLabel}: relativeTolerance must be a finite number >= 0.`);
  }
  if (
    warnThreshold !== undefined &&
    (!Number.isFinite(warnThreshold) || warnThreshold < 0)
  ) {
    throw new Error(`${ruleLabel}: warnThreshold must be a finite number >= 0.`);
  }
}

/**
 * Computes effective tolerance combining absolute and relative tolerances.
 */
export function resolveEffectiveTolerance(
  originalOutput: number,
  config: ToleranceConfig
): number {
  const absTol = config.tolerance ?? 0;
  const relTol =
    config.relativeTolerance !== undefined
      ? Math.abs(originalOutput) * config.relativeTolerance
      : 0;
  return Math.max(absTol, relTol);
}

/**
 * Classifies a non-negative violation/magnitude against effectiveTolerance and warnThreshold.
 */
export function classifyDeviation(
  magnitude: number,
  effectiveTolerance: number,
  warnThreshold?: number
): RuleStatus {
  if (magnitude > effectiveTolerance) {
    return "fail";
  }
  if (warnThreshold !== undefined && magnitude > warnThreshold) {
    return "warn";
  }
  return "pass";
}
