import type { DataRow, ModelAdapter } from "../types.js";

/** Predictor callback accepting a batch of rows and returning numeric predictions. */
export type BatchPredictFn = (
  rows: readonly DataRow[]
) => number[] | Promise<number[]>;

/** Predictor callback accepting a single row and returning one numeric prediction. */
export type SinglePredictFn = (row: DataRow) => number | Promise<number>;

export interface FunctionAdapterOptions {
  readonly name?: string;
  /** Batch predictor (preferred for performance). */
  readonly predict?: BatchPredictFn;
  /** Single-row predictor fallback. */
  readonly predictOne?: SinglePredictFn;
  /** Optional batch probability predictor. */
  readonly predictProba?: BatchPredictFn;
}

function assertValidOutputs(outputs: unknown, expectedCount: number, method: string): number[] {
  if (!Array.isArray(outputs)) {
    throw new Error(`Model ${method} must return an array of numbers.`);
  }
  if (outputs.length !== expectedCount) {
    throw new Error(
      `Model ${method} returned ${outputs.length} predictions, expected ${expectedCount}.`
    );
  }
  for (let i = 0; i < outputs.length; i++) {
    const val = outputs[i];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new Error(
        `Model ${method} returned invalid prediction at index ${i}: ${String(val)}`
      );
    }
  }
  return outputs as number[];
}

/**
 * Wraps any synchronous or asynchronous JavaScript/TypeScript prediction function
 * into a validated ModelAdapter.
 */
export function functionAdapter(options: FunctionAdapterOptions): ModelAdapter {
  const { name = "function-model", predict, predictOne, predictProba } = options;

  if (!predict && !predictOne) {
    throw new Error("functionAdapter requires either a `predict` or `predictOne` function.");
  }

  const runPredict = async (rows: readonly DataRow[]): Promise<number[]> => {
    if (rows.length === 0) return [];
    const raw = predict
      ? await predict(rows)
      : await Promise.all(rows.map((row) => (predictOne as SinglePredictFn)(row)));
    return assertValidOutputs(raw, rows.length, "predict");
  };

  const adapter: ModelAdapter = {
    name,
    predict: runPredict,
    ...(predictProba
      ? {
          predictProba: async (rows: readonly DataRow[]): Promise<number[]> => {
            if (rows.length === 0) return [];
            const raw = await predictProba(rows);
            return assertValidOutputs(raw, rows.length, "predictProba");
          },
        }
      : {}),
  };

  return adapter;
}
