/**
 * Deterministic seeded pseudo-random number generator interface.
 * Ensures test perturbations and sampling are 100% reproducible across runs.
 */
export interface SeededRng {
  /** Returns a float in [0, 1). */
  next(): number;
  /** Returns an integer in [min, max] inclusive. */
  nextInt(min: number, max: number): number;
  /** Returns a float in [min, max). */
  nextFloat(min: number, max: number): number;
  /** Picks one element from a non-empty array. */
  pick<T>(items: readonly T[]): T;
}

/**
 * Creates a deterministic Mulberry32 PRNG from an integer seed.
 * Throws if the seed is not a finite number.
 */
export function createSeededRng(seed: number = 42): SeededRng {
  if (!Number.isFinite(seed)) {
    throw new Error(`Seed must be a finite number, received: ${String(seed)}`);
  }

  let state = seed >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const nextInt = (min: number, max: number): number => {
    if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
      throw new Error(`Invalid integer range [${min}, ${max}]`);
    }
    return Math.floor(next() * (max - min + 1)) + min;
  };

  const nextFloat = (min: number, max: number): number => {
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
      throw new Error(`Invalid float range [${min}, ${max}]`);
    }
    return min + next() * (max - min);
  };

  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) {
      throw new Error("Cannot pick from an empty array");
    }
    const index = Math.floor(next() * items.length);
    return items[index] as T;
  };

  return { next, nextInt, nextFloat, pick };
}
