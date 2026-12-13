import type { DataRow, RuleStatus } from "../types.js";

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
