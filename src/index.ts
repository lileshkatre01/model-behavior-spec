export type {
  DataRow,
  FeatureSchema,
  FeatureSpec,
  FeatureType,
  ModelAdapter,
  MonotonicDirection,
  RowValidationResult,
  RuleStatus,
  ToleranceConfig,
  ValidationIssue,
} from "./types.js";

export { createSeededRng } from "./generation/rng.js";
export type { SeededRng } from "./generation/rng.js";

export { matchesConditions, sampleRows } from "./generation/sampler.js";
export type { ConditionClause, ConditionMap } from "./generation/sampler.js";

export { validateFeatureSchema, validateRows } from "./validation/schema.js";

export { functionAdapter } from "./adapters/function-adapter.js";
export type {
  BatchPredictFn,
  FunctionAdapterOptions,
  SinglePredictFn,
} from "./adapters/function-adapter.js";

export { httpAdapter } from "./adapters/http-adapter.js";
export type { HttpAdapterOptions } from "./adapters/http-adapter.js";

export {
  findPythonExecutable,
  inspectPythonModels,
  pythonModelAdapter,
} from "./adapters/python-adapter.js";
export type {
  ModelMetricsSummary,
  PythonAdapterOptions,
  PythonInspectionResult,
  PythonModelArtifactInfo,
} from "./adapters/python-adapter.js";

export { loadCSV, parseCSV } from "./data/csv-loader.js";
export type { CsvParseOptions } from "./data/csv-loader.js";

export { evaluateEmpiricalTrend } from "./data/trend.js";
export type { EmpiricalTrendResult, EmpiricalTrendSpec } from "./data/trend.js";

export {
  DataContract,
  DataContractReport,
  inferSchema,
  quickDataCheck,
} from "./data/data-contract.js";
export type {
  DataCheckResult,
  DataContractOptions,
  DataContractReportData,
} from "./data/data-contract.js";

export { printDatasetProfile, profileDataset } from "./data/profiler.js";
export type {
  AutoTrendInsight,
  ColumnProfile,
  DatasetProfile,
} from "./data/profiler.js";

export { ModelContract, ModelContractReport } from "./core/model-contract.js";
export type {
  ModelContractOptions,
  ModelContractReportData,
} from "./core/model-contract.js";

export { quickCheck } from "./core/quick-check.js";
export type { QuickCheckOptions } from "./core/quick-check.js";

export {
  FAILURE_SCHEMA_VERSION,
  PACKAGE_VERSION,
  ReplayReport,
  createFailureStorePayload,
  loadFailures,
  replayFailures,
  saveFailureStore,
} from "./failures/store.js";
export type {
  FailureStorePayload,
  ReplayCaseResult,
  ReplayOptions,
  ReplayReportData,
} from "./failures/store.js";

export {
  renderDataReportHTML,
  renderModelReportHTML,
  renderUnifiedReportHTML,
  writeHTMLReport,
} from "./reporting/html-export.js";
export type { UnifiedReportInput } from "./reporting/html-export.js";

export {
  renderBoxTable,
  renderKeyValueBox,
  renderTerminalDashboard,
} from "./reporting/terminal-ui.js";
export type { TerminalDashboardInput } from "./reporting/terminal-ui.js";

export { printProjectScan, scanProject } from "./scanner/project-scanner.js";
export type {
  DiscoveredFile,
  ProjectScanResult,
  PurityCheck,
  PurityStatus,
} from "./scanner/project-scanner.js";

export { runCli } from "./cli-runner.js";
export type { PortableSpecFile } from "./cli-runner.js";

export type {
  BehavioralRuleType,
  FailureRuleMetadata,
  ModelFailureRecord,
  PerturbationPair,
  RuleEvaluationOutcome,
} from "./rules/types.js";

export { parseMonotonicShorthand } from "./rules/monotonicity.js";
export type { MonotonicityRuleConfig } from "./rules/monotonicity.js";
export type { InvarianceRuleConfig } from "./rules/invariance.js";
export type { BoundaryRuleConfig } from "./rules/boundary.js";
export type { CounterfactualRuleConfig } from "./rules/counterfactual.js";
