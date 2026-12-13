import type { DataRow, MonotonicDirection, RuleStatus } from "../types.js";

export interface EmpiricalTrendSpec {
  readonly x: string;
  readonly y: string;
  readonly direction: MonotonicDirection;
  /** Minimum absolute Spearman rank correlation required to pass (default: 0.1). */
  readonly minCorrelation?: number;
  /** Optional correlation below which a warning is raised even if >= minCorrelation. */
  readonly warnThreshold?: number;
}

export interface EmpiricalTrendResult {
  readonly x: string;
  readonly y: string;
  readonly direction: MonotonicDirection;
  readonly sampleSize: number;
  readonly spearmanCorrelation: number;
  readonly status: RuleStatus;
  readonly reason: string;
}

function assignAverageRanks(values: readonly number[]): number[] {
  const indexed = values.map((value, index) => ({ value, index }));
  indexed.sort((a, b) => a.value - b.value);

  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1]?.value === indexed[i]?.value) {
      j++;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      ranks[indexed[k]!.index] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

function pearson(xs: readonly number[], ys: readonly number[]): number {
  const n = xs.length;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i] as number;
    sumY += ys[i] as number;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = (xs[i] as number) - meanX;
    const dy = (ys[i] as number) - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }

  const denom = Math.sqrt(denX * denY);
  return denom === 0 ? 0 : num / denom;
}

/**
 * Evaluates whether two numeric columns in a dataset exhibit the expected
 * monotonic directional trend using Spearman rank correlation.
 */
export function evaluateEmpiricalTrend(
  rows: readonly DataRow[],
  spec: EmpiricalTrendSpec
): EmpiricalTrendResult {
  const minCorr = spec.minCorrelation ?? 0.1;
  if (!Number.isFinite(minCorr) || minCorr < 0 || minCorr > 1) {
    throw new Error(`minCorrelation must be in [0, 1], received: ${String(minCorr)}`);
  }

  const xs: number[] = [];
  const ys: number[] = [];

  for (const row of rows) {
    const vx = row[spec.x];
    const vy = row[spec.y];
    if (
      typeof vx === "number" &&
      Number.isFinite(vx) &&
      typeof vy === "number" &&
      Number.isFinite(vy)
    ) {
      xs.push(vx);
      ys.push(vy);
    }
  }

  if (xs.length < 3) {
    return {
      x: spec.x,
      y: spec.y,
      direction: spec.direction,
      sampleSize: xs.length,
      spearmanCorrelation: 0,
      status: "fail",
      reason: `Insufficient finite numeric pairs (${xs.length}; need at least 3) for "${spec.x}" vs "${spec.y}".`,
    };
  }

  const rho = pearson(assignAverageRanks(xs), assignAverageRanks(ys));
  const signedRho = spec.direction === "increasing" ? rho : -rho;

  if (signedRho < minCorr) {
    return {
      x: spec.x,
      y: spec.y,
      direction: spec.direction,
      sampleSize: xs.length,
      spearmanCorrelation: Number(rho.toFixed(4)),
      status: "fail",
      reason: `Expected ${spec.direction} trend (${spec.x} -> ${spec.y}) with correlation >= ${minCorr}, observed Spearman rho = ${rho.toFixed(4)}.`,
    };
  }

  if (spec.warnThreshold !== undefined && signedRho < spec.warnThreshold) {
    return {
      x: spec.x,
      y: spec.y,
      direction: spec.direction,
      sampleSize: xs.length,
      spearmanCorrelation: Number(rho.toFixed(4)),
      status: "warn",
      reason: `Weak ${spec.direction} trend (${spec.x} -> ${spec.y}): rho = ${rho.toFixed(4)} is below warnThreshold ${spec.warnThreshold}.`,
    };
  }

  return {
    x: spec.x,
    y: spec.y,
    direction: spec.direction,
    sampleSize: xs.length,
    spearmanCorrelation: Number(rho.toFixed(4)),
    status: "pass",
    reason: `Observed ${spec.direction} trend (${spec.x} -> ${spec.y}) with Spearman rho = ${rho.toFixed(4)}.`,
  };
}
