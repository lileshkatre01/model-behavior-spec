import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ModelFailureRecord } from "../rules/types.js";
import type { DataRow, ModelAdapter } from "../types.js";

export const FAILURE_SCHEMA_VERSION = "1.0";
export const PACKAGE_VERSION = "0.4.0";

export interface FailureStorePayload {
  readonly schemaVersion: "1.0";
  readonly packageVersion: string;
  readonly createdAt: string;
  readonly modelName: string;
  readonly seed: number;
  readonly failureCount: number;
  readonly failures: ModelFailureRecord[];
}

export interface ReplayCaseResult {
  readonly ruleId: string;
  readonly ruleType: ModelFailureRecord["ruleType"];
  readonly feature: string;
  readonly resolved: boolean;
  readonly previousDelta: number;
  readonly currentOriginalOutput: number;
  readonly currentModifiedOutput: number;
  readonly currentDelta: number;
  readonly reason: string;
}

export interface ReplayReportData {
  readonly modelName: string;
  readonly totalReplayed: number;
  readonly resolvedCount: number;
  readonly stillFailingCount: number;
  readonly passed: boolean;
  readonly results: ReplayCaseResult[];
}

/** Structured summary returned by replayFailures(). */
export class ReplayReport {
  public readonly data: ReplayReportData;

  constructor(data: ReplayReportData) {
    this.data = data;
  }

  get passed(): boolean {
    return this.data.passed;
  }

  get stillFailing(): number {
    return this.data.stillFailingCount;
  }

  get resolved(): number {
    return this.data.resolvedCount;
  }

  printSummary(): void {
    const { modelName, totalReplayed, resolvedCount, stillFailingCount, passed, results } =
      this.data;
    console.log(
      `\n[Replay:${modelName}] ${passed ? "PASS" : "FAIL"} — replayed=${totalReplayed} | ` +
        `resolved=${resolvedCount}, stillFailing=${stillFailingCount}`
    );
    for (const r of results.filter((x) => !x.resolved).slice(0, 5)) {
      console.log(`  - [STILL FAILING] ${r.ruleId} (${r.feature}): ${r.reason}`);
    }
  }
}

/** Builds a versioned JSON failure payload from failure records. */
export function createFailureStorePayload(
  failures: readonly ModelFailureRecord[],
  meta: { modelName: string; seed: number }
): FailureStorePayload {
  return {
    schemaVersion: FAILURE_SCHEMA_VERSION,
    packageVersion: PACKAGE_VERSION,
    createdAt: new Date().toISOString(),
    modelName: meta.modelName,
    seed: meta.seed,
    failureCount: failures.length,
    failures: [...failures],
  };
}

/** Saves versioned failure records to disk for regression replay. */
export async function saveFailureStore(
  filePath: string,
  payload: FailureStorePayload
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(payload, null, 2), "utf-8");
}

/** Loads and validates a saved failed_cases.json file from disk. */
export async function loadFailures(filePath: string): Promise<FailureStorePayload> {
  const raw = await readFile(filePath, "utf-8");
  const parsed = JSON.parse(raw) as Partial<FailureStorePayload>;

  if (parsed.schemaVersion !== FAILURE_SCHEMA_VERSION || !Array.isArray(parsed.failures)) {
    throw new Error(
      `Invalid or unsupported failure store format in "${filePath}" (expected schemaVersion "${FAILURE_SCHEMA_VERSION}").`
    );
  }

  return parsed as FailureStorePayload;
}

export interface ReplayOptions {
  readonly usePredictProba?: boolean;
}

/**
 * Replays previously saved failure cases against a new or updated ModelAdapter
 * to verify whether regressions are fixed or still failing.
 */
export async function replayFailures(
  model: ModelAdapter,
  source: string | FailureStorePayload,
  options: ReplayOptions = {}
): Promise<ReplayReport> {
  if (!model || typeof model.predict !== "function") {
    throw new Error("replayFailures requires a valid ModelAdapter.");
  }

  const payload = typeof source === "string" ? await loadFailures(source) : source;
  if (payload.failures.length === 0) {
    return new ReplayReport({
      modelName: model.name,
      totalReplayed: 0,
      resolvedCount: 0,
      stillFailingCount: 0,
      passed: true,
      results: [],
    });
  }

  if (options.usePredictProba && typeof model.predictProba !== "function") {
    throw new Error(
      `Model "${model.name}" does not implement predictProba(), but usePredictProba is true.`
    );
  }

  const predictFn = options.usePredictProba
    ? model.predictProba!.bind(model)
    : model.predict.bind(model);

  const origInputs: DataRow[] = payload.failures.map((f) => f.originalInput);
  const modInputs: DataRow[] = payload.failures.map((f) => f.modifiedInput);

  const origOutputs = await predictFn(origInputs);
  const modOutputs = await safeReplayPredict(predictFn, modInputs);

  const results: ReplayCaseResult[] = [];
  for (let i = 0; i < payload.failures.length; i++) {
    const failure = payload.failures[i] as ModelFailureRecord;
    const yOrig = origOutputs[i] as number;
    const yMod = modOutputs[i] as number;
    results.push(evaluateReplayedCase(failure, yOrig, yMod));
  }

  const resolvedCount = results.filter((r) => r.resolved).length;
  const stillFailingCount = results.length - resolvedCount;

  return new ReplayReport({
    modelName: model.name,
    totalReplayed: results.length,
    resolvedCount,
    stillFailingCount,
    passed: stillFailingCount === 0,
    results,
  });
}

async function safeReplayPredict(
  predictFn: (rows: readonly DataRow[]) => Promise<number[]>,
  inputs: readonly DataRow[]
): Promise<number[]> {
  try {
    return await predictFn(inputs);
  } catch {
    return Promise.all(
      inputs.map(async (row) => {
        try {
          const out = await predictFn([row]);
          return out[0] ?? Number.NaN;
        } catch {
          return Number.NaN;
        }
      })
    );
  }
}

function evaluateReplayedCase(
  failure: ModelFailureRecord,
  yOrig: number,
  yMod: number
): ReplayCaseResult {
  const delta = Number.isFinite(yMod) ? yMod - yOrig : Number.NaN;

  if (!Number.isFinite(yOrig) || !Number.isFinite(yMod)) {
    return {
      ruleId: failure.ruleId,
      ruleType: failure.ruleType,
      feature: failure.feature,
      resolved: false,
      previousDelta: failure.observedDelta,
      currentOriginalOutput: yOrig,
      currentModifiedOutput: yMod,
      currentDelta: delta,
      reason: `Replay produced non-finite output (${String(yOrig)} -> ${String(yMod)}).`,
    };
  }

  const tol = failure.effectiveTolerance;
  let resolved = false;
  let reason = "Passed replay check.";

  switch (failure.ruleType) {
    case "monotonicity": {
      const direction =
        failure.ruleMeta?.direction ??
        (failure.ruleId.endsWith(":decreasing") ? "decreasing" : "increasing");
      const xOrig = Number(failure.originalInput[failure.feature]);
      const xMod = Number(failure.modifiedInput[failure.feature]);
      const inputIncreased = xMod > xOrig;
      const expectedPositive =
        (direction === "increasing" && inputIncreased) ||
        (direction === "decreasing" && !inputIncreased);
      const violation = expectedPositive ? -delta : delta;
      resolved = violation <= tol;
      if (!resolved) {
        reason = `Still violating ${direction} monotonicity on "${failure.feature}" (violation ${violation.toFixed(4)} > tol ${tol}).`;
      }
      break;
    }
    case "invariance": {
      const absChange = Math.abs(delta);
      resolved = absChange <= tol;
      if (!resolved) {
        reason = `Still violating invariance on "${failure.feature}" (|delta|=${absChange.toFixed(4)} > tol ${tol}).`;
      }
      break;
    }
    case "boundary": {
      const minOut = failure.ruleMeta?.outputMin ?? -Infinity;
      const maxOut = failure.ruleMeta?.outputMax ?? Infinity;
      resolved = yMod >= minOut && yMod <= maxOut;
      if (!resolved) {
        reason = `Boundary output ${yMod} outside allowed range [${minOut}, ${maxOut}].`;
      }
      break;
    }
    case "counterfactual": {
      const absChange = Math.abs(delta);
      const minChange = failure.ruleMeta?.minChange ?? 0;
      const maxChange = failure.ruleMeta?.maxChange ?? Infinity;
      resolved = absChange >= minChange && absChange <= maxChange;
      if (!resolved) {
        reason = `Counterfactual |delta|=${absChange.toFixed(4)} outside [${minChange}, ${maxChange}].`;
      }
      break;
    }
  }

  return {
    ruleId: failure.ruleId,
    ruleType: failure.ruleType,
    feature: failure.feature,
    resolved,
    previousDelta: failure.observedDelta,
    currentOriginalOutput: yOrig,
    currentModifiedOutput: yMod,
    currentDelta: Number(delta.toFixed(6)),
    reason,
  };
}
