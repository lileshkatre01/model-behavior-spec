import type { DataRow, MonotonicDirection, RuleStatus } from "../types.js";

export type BehavioralRuleType =
  | "monotonicity"
  | "invariance"
  | "boundary"
  | "counterfactual";

export interface PerturbationPair {
  readonly rowIndex: number;
  readonly originalInput: DataRow;
  readonly modifiedInput: DataRow;
}

/** Rule parameters attached to failure records for exact deterministic replay. */
export interface FailureRuleMetadata {
  readonly direction?: MonotonicDirection;
  readonly outputMin?: number;
  readonly outputMax?: number;
  readonly minChange?: number;
  readonly maxChange?: number;
}

export interface ModelFailureRecord {
  readonly ruleId: string;
  readonly ruleType: BehavioralRuleType;
  readonly rowIndex: number;
  readonly feature: string;
  readonly originalInput: DataRow;
  readonly modifiedInput: DataRow;
  readonly originalOutput: number;
  readonly modifiedOutput: number;
  readonly observedDelta: number;
  readonly effectiveTolerance: number;
  readonly reason: string;
  readonly rationale?: string;
  readonly ruleMeta?: FailureRuleMetadata;
}

export interface RuleEvaluationOutcome {
  readonly ruleId: string;
  readonly ruleType: BehavioralRuleType;
  readonly feature: string;
  readonly evaluatedCount: number;
  readonly passCount: number;
  readonly warnCount: number;
  readonly failCount: number;
  readonly status: RuleStatus;
  readonly failures: ModelFailureRecord[];
}
