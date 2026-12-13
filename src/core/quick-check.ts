import { functionAdapter, type BatchPredictFn } from "../adapters/function-adapter.js";
import { ModelContract, type ModelContractReport } from "../core/model-contract.js";
import { inferSchema } from "../data/data-contract.js";
import type { DataRow, FeatureSchema, ModelAdapter, MonotonicDirection } from "../types.js";

export interface QuickCheckOptions {
  /** Shorthand monotonicity specs, e.g. ["+debt", "-income", "temperature:increasing"]. */
  readonly monotonic?: readonly string[];
  /** Irrelevant feature names expected not to change predictions. */
  readonly invariant?: readonly string[];
  /** Numeric feature names to boundary-test at inferred min/max edges. */
  readonly boundary?: readonly string[];
  readonly features?: FeatureSchema;
  readonly tolerance?: number;
  readonly seed?: number;
  readonly maxSamples?: number;
}

function parseMonotonicShorthand(token: string): {
  feature: string;
  direction: MonotonicDirection;
} {
  const trimmed = token.trim();
  if (trimmed.startsWith("+") && trimmed.length > 1) {
    return { feature: trimmed.slice(1), direction: "increasing" };
  }
  if (trimmed.startsWith("-") && trimmed.length > 1) {
    return { feature: trimmed.slice(1), direction: "decreasing" };
  }
  const [feature, dir] = trimmed.split(":");
  if (feature && (dir === "increasing" || dir === "decreasing")) {
    return { feature: feature.trim(), direction: dir };
  }
  throw new Error(
    `Invalid monotonic shorthand "${token}". Use "+feature", "-feature", or "feature:increasing|decreasing".`
  );
}

/**
 * 3-line notebook/script helper: automatically infers feature bounds from `rows`,
 * wraps a plain function if needed, and runs behavioral checks immediately.
 */
export async function quickCheck(
  modelOrFn: ModelAdapter | BatchPredictFn,
  rows: readonly DataRow[],
  options: QuickCheckOptions = {}
): Promise<ModelContractReport> {
  const model: ModelAdapter =
    typeof modelOrFn === "function"
      ? functionAdapter({ name: "quick-model", predict: modelOrFn })
      : modelOrFn;

  const features = options.features ?? inferSchema(rows);
  const tolerance = options.tolerance ?? 0.01;

  const contract = new ModelContract({
    model,
    features,
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(options.maxSamples !== undefined ? { maxSamples: options.maxSamples } : {}),
  });

  for (const token of options.monotonic ?? []) {
    const { feature, direction } = parseMonotonicShorthand(token);
    contract.addMonotonicity({ feature, direction, tolerance });
  }

  for (const feature of options.invariant ?? []) {
    contract.addInvariance({ feature, tolerance });
  }

  for (const feature of options.boundary ?? []) {
    contract.addBoundary({ feature });
  }

  return contract.test(rows);
}
