import type { SeededRng } from "./rng.js";
import type { DataRow } from "../types.js";

/** Filter condition deciding whether a row is eligible for a rule. */
export interface ConditionClause {
  readonly min?: number;
  readonly max?: number;
  readonly eq?: string | number | boolean;
  readonly in?: ReadonlyArray<string | number | boolean>;
}

/** Map of feature names to condition clauses (AND semantics across features). */
export type ConditionMap = Record<string, ConditionClause>;

/** Returns true if `row` satisfies every clause in `conditions`. */
export function matchesConditions(row: DataRow, conditions?: ConditionMap): boolean {
  if (!conditions) return true;

  for (const [feature, clause] of Object.entries(conditions)) {
    const val = row[feature];
    if (clause.eq !== undefined && val !== clause.eq) {
      return false;
    }
    if (clause.in !== undefined && !clause.in.includes(val as string | number | boolean)) {
      return false;
    }
    if (clause.min !== undefined) {
      if (typeof val !== "number" || !Number.isFinite(val) || val < clause.min) {
        return false;
      }
    }
    if (clause.max !== undefined) {
      if (typeof val !== "number" || !Number.isFinite(val) || val > clause.max) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Deterministically samples up to `maxSamples` rows without mutating the source array.
 */
export function sampleRows(
  rows: readonly DataRow[],
  maxSamples: number | undefined,
  rng: SeededRng
): DataRow[] {
  if (maxSamples === undefined || maxSamples >= rows.length) {
    return [...rows];
  }
  if (!Number.isInteger(maxSamples) || maxSamples <= 0) {
    throw new Error(`maxSamples must be a positive integer, received: ${String(maxSamples)}`);
  }

  // Partial Fisher-Yates shuffle on index array for deterministic O(n) sampling
  const indices = Array.from({ length: rows.length }, (_, i) => i);
  for (let i = 0; i < maxSamples; i++) {
    const j = rng.nextInt(i, indices.length - 1);
    const tmp = indices[i] as number;
    indices[i] = indices[j] as number;
    indices[j] = tmp;
  }

  return indices.slice(0, maxSamples).map((idx) => rows[idx] as DataRow);
}
