/** Supported primitive feature types in tabular data and ML contracts. */
export type FeatureType = "number" | "string" | "boolean";

/** Constraints describing a single feature/column in a dataset or model input. */
export interface FeatureSpec {
  readonly type: FeatureType;
  readonly min?: number;
  readonly max?: number;
  readonly allowed?: ReadonlyArray<string | number | boolean>;
  readonly nullable?: boolean;
}

/** Mapping of column/feature names to their schema specifications. */
export type FeatureSchema = Record<string, FeatureSpec>;

/** Single tabular record passed to DataContract or ModelContract. */
export type DataRow = Record<string, unknown>;

/** Evaluation outcome severity for rules and checks. */
export type RuleStatus = "pass" | "warn" | "fail";

/** Monotonic direction expected when a feature increases. */
export type MonotonicDirection = "increasing" | "decreasing";

/** Configurable numeric tolerances for prediction comparisons. */
export interface ToleranceConfig {
  /** Allowed absolute change before a rule fails (must be >= 0). */
  readonly tolerance?: number;
  /** Optional relative tolerance ratio (e.g., 0.05 = 5% of original magnitude). */
  readonly relativeTolerance?: number;
  /** Optional threshold above which a warning is emitted even if within tolerance. */
  readonly warnThreshold?: number;
}

/** Unified adapter contract for any local, ONNX, TF.js, or HTTP ML model. */
export interface ModelAdapter {
  readonly name: string;
  /** Predicts a single numeric scalar output per input row. */
  predict(rows: readonly DataRow[]): Promise<number[]>;
  /** Optional probability output selector when supported by the model. */
  predictProba?(rows: readonly DataRow[]): Promise<number[]>;
}

/** Detailed validation issue for a single cell or row. */
export interface ValidationIssue {
  readonly rowIndex: number;
  readonly feature: string;
  readonly reason: string;
  readonly value: unknown;
}

/** Summary result returned by row validation. */
export interface RowValidationResult {
  readonly valid: boolean;
  readonly checkedRows: number;
  readonly issues: ValidationIssue[];
}
