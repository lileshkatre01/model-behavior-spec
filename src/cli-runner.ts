import { readFile, writeFile } from "node:fs/promises";
import { extname } from "node:path";
import { httpAdapter } from "./adapters/http-adapter.js";
import { ModelContract } from "./core/model-contract.js";
import { loadCSV } from "./data/csv-loader.js";
import { DataContract, inferSchema } from "./data/data-contract.js";
import type { EmpiricalTrendSpec } from "./data/trend.js";
import { replayFailures } from "./failures/store.js";
import type { DataRow, FeatureSchema, MonotonicDirection } from "./types.js";

export interface PortableSpecFile {
  readonly schemaVersion: "1.0";
  readonly features: FeatureSchema;
  readonly data?: {
    readonly unique?: readonly string[];
    readonly maxMissingRate?: Record<string, number>;
    readonly trends?: readonly EmpiricalTrendSpec[];
  };
  readonly model?: {
    readonly url?: string;
    readonly outputKey?: string;
    readonly seed?: number;
    readonly maxSamples?: number;
    readonly tolerance?: number;
    readonly monotonic?: readonly string[];
    readonly invariant?: readonly string[];
    readonly boundary?: readonly string[];
  };
}

interface ParsedArgs {
  command: string;
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const command = argv[0] && !argv[0].startsWith("-") ? argv[0] : "help";
  const startIndex = command === "help" && argv[0]?.startsWith("-") ? 0 : 1;
  const flags: Record<string, string | boolean> = {};

  for (let i = startIndex; i < argv.length; i++) {
    const token = argv[i] as string;
    if (!token.startsWith("--")) {
      if (token === "-h") flags["help"] = true;
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = true;
    }
  }

  return { command, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === "string" ? val : undefined;
}

function parseListFlag(val: string | undefined): string[] {
  if (!val) return [];
  return val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseMonotonicToken(token: string): {
  feature: string;
  direction: MonotonicDirection;
} {
  const trimmed = token.trim();
  if (trimmed.startsWith("+")) return { feature: trimmed.slice(1), direction: "increasing" };
  if (trimmed.startsWith("-")) return { feature: trimmed.slice(1), direction: "decreasing" };
  const [feature, dir] = trimmed.split(":");
  if (feature && (dir === "increasing" || dir === "decreasing")) {
    return { feature: feature.trim(), direction: dir };
  }
  throw new Error(
    `Invalid monotonic token "${token}". Use "+feature", "-feature", or "feature:increasing|decreasing".`
  );
}

function parseTrendToken(token: string): EmpiricalTrendSpec {
  const parts = token.split(":").map((p) => p.trim());
  const x = parts[0];
  const y = parts[1];
  const dirToken = parts[2] ?? "+";
  if (!x || !y) {
    throw new Error(`Invalid trend token "${token}". Use "x:y:+" or "x:y:decreasing".`);
  }
  const direction: MonotonicDirection =
    dirToken === "-" || dirToken === "decreasing" ? "decreasing" : "increasing";
  return { x, y, direction };
}

async function loadDatasetFile(filePath: string): Promise<DataRow[]> {
  if (extname(filePath).toLowerCase() === ".json") {
    const parsed = JSON.parse(await readFile(filePath, "utf-8"));
    if (!Array.isArray(parsed)) {
      throw new Error(`JSON dataset "${filePath}" must be an array of row objects.`);
    }
    return parsed as DataRow[];
  }
  return loadCSV(filePath);
}

function printHelp(): void {
  console.log(`
model-behavior-spec CLI — Data & ML Behavioral Contract Checker

Commands:
  init    --data <file.csv|json> [--out model-spec.json]
          Infer schema from dataset and create an editable spec file.

  check   --data <file.csv|json> [--spec model-spec.json]
          [--url http://localhost:8000/predict] [--output-key predictions]
          [--monotonic "+debt,-income"] [--invariant "user_id"] [--boundary "debt"]
          [--unique "id"] [--trend "experience:salary:+"]
          [--failures-out failed_cases.json] [--html-out report.html] [--json-out report.json]

  replay  --failures <failed_cases.json> --url <http://localhost:8000/predict>
          [--output-key predictions]

Options:
  --no-exit-code   Always exit 0 even when checks fail (inspection mode)
  -h, --help       Show this help message
`);
}

/**
 * Executes CLI commands and returns process exit code (0 = pass, 1 = fail/error).
 */
export async function runCli(argv: readonly string[]): Promise<number> {
  const { command, flags } = parseArgs(argv);

  if (flags["help"] || command === "help") {
    printHelp();
    return 0;
  }

  try {
    if (command === "init") {
      return await handleInit(flags);
    }
    if (command === "check") {
      return await handleCheck(flags);
    }
    if (command === "replay") {
      return await handleReplay(flags);
    }
    console.error(`Unknown command "${command}". Run with --help for usage.`);
    return 1;
  } catch (err) {
    console.error(`[Error] ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

async function handleInit(flags: Record<string, string | boolean>): Promise<number> {
  const dataPath = getStringFlag(flags, "data");
  if (!dataPath) {
    throw new Error("init requires --data <file.csv|json>");
  }
  const outPath = getStringFlag(flags, "out") ?? "model-spec.json";
  const rows = await loadDatasetFile(dataPath);
  const features = inferSchema(rows);

  const spec: PortableSpecFile = {
    schemaVersion: "1.0",
    features,
    data: {
      unique: [],
      maxMissingRate: {},
      trends: [],
    },
    model: {
      url: "http://localhost:8000/predict",
      outputKey: "predictions",
      seed: 42,
      maxSamples: 200,
      tolerance: 0.01,
      monotonic: [],
      invariant: [],
      boundary: [],
    },
  };

  await writeFile(outPath, JSON.stringify(spec, null, 2), "utf-8");
  console.log(`Generated portable spec at ${outPath} (${Object.keys(features).length} features inferred).`);
  return 0;
}

async function handleCheck(flags: Record<string, string | boolean>): Promise<number> {
  const dataPath = getStringFlag(flags, "data");
  if (!dataPath) {
    throw new Error("check requires --data <file.csv|json>");
  }

  const rows = await loadDatasetFile(dataPath);
  const specPath = getStringFlag(flags, "spec");
  const specFile = specPath
    ? (JSON.parse(await readFile(specPath, "utf-8")) as PortableSpecFile)
    : undefined;

  const features = specFile?.features ?? inferSchema(rows);
  const dataContract = new DataContract({ features });

  for (const col of specFile?.data?.unique ?? []) dataContract.expectUnique(col);
  for (const col of parseListFlag(getStringFlag(flags, "unique"))) dataContract.expectUnique(col);
  for (const [col, maxRate] of Object.entries(specFile?.data?.maxMissingRate ?? {})) {
    dataContract.expectMaxMissingRate(col, maxRate);
  }
  for (const trend of specFile?.data?.trends ?? []) dataContract.expectTrend(trend);
  for (const t of parseListFlag(getStringFlag(flags, "trend"))) {
    dataContract.expectTrend(parseTrendToken(t));
  }

  const dataReport = dataContract.validate(rows);
  dataReport.printSummary();

  let allPassed = dataReport.passed;

  const url = getStringFlag(flags, "url") ?? specFile?.model?.url;
  const monotonicTokens = [
    ...(specFile?.model?.monotonic ?? []),
    ...parseListFlag(getStringFlag(flags, "monotonic")),
  ];
  const invariantCols = [
    ...(specFile?.model?.invariant ?? []),
    ...parseListFlag(getStringFlag(flags, "invariant")),
  ];
  const boundaryCols = [
    ...(specFile?.model?.boundary ?? []),
    ...parseListFlag(getStringFlag(flags, "boundary")),
  ];

  const hasModelRules =
    monotonicTokens.length > 0 || invariantCols.length > 0 || boundaryCols.length > 0;

  if (hasModelRules) {
    if (!url) {
      throw new Error("Model rules were specified, so --url (or model.url in spec) is required.");
    }
    const outputKey = getStringFlag(flags, "output-key") ?? specFile?.model?.outputKey;
    const model = httpAdapter({
      url,
      ...(outputKey ? { outputKey } : {}),
    });

    const tolFlag = getStringFlag(flags, "tolerance");
    const tolerance = tolFlag ? Number(tolFlag) : (specFile?.model?.tolerance ?? 0.01);

    const modelContract = new ModelContract({
      model,
      features,
      seed: specFile?.model?.seed ?? 42,
      ...(specFile?.model?.maxSamples !== undefined
        ? { maxSamples: specFile.model.maxSamples }
        : {}),
    });

    for (const token of monotonicTokens) {
      const { feature, direction } = parseMonotonicToken(token);
      modelContract.addMonotonicity({ feature, direction, tolerance });
    }
    for (const col of invariantCols) {
      modelContract.addInvariance({ feature: col, tolerance });
    }
    for (const col of boundaryCols) {
      modelContract.addBoundary({ feature: col });
    }

    const modelReport = await modelContract.test(rows);
    modelReport.printSummary();

    const failuresOut = getStringFlag(flags, "failures-out");
    if (failuresOut) {
      await modelReport.saveFailures(failuresOut);
      console.log(`Saved failures to ${failuresOut}`);
    }
    const htmlOut = getStringFlag(flags, "html-out");
    if (htmlOut) {
      await modelReport.exportHTML(htmlOut);
      console.log(`Saved HTML report to ${htmlOut}`);
    }
    const jsonOut = getStringFlag(flags, "json-out");
    if (jsonOut) {
      await modelReport.exportJSON(jsonOut);
      console.log(`Saved JSON report to ${jsonOut}`);
    }

    allPassed = allPassed && modelReport.passed;
  } else {
    const htmlOut = getStringFlag(flags, "html-out");
    if (htmlOut) await dataReport.exportHTML(htmlOut);
    const jsonOut = getStringFlag(flags, "json-out");
    if (jsonOut) await dataReport.exportJSON(jsonOut);
  }

  if (flags["no-exit-code"]) return 0;
  return allPassed ? 0 : 1;
}

async function handleReplay(flags: Record<string, string | boolean>): Promise<number> {
  const failuresPath = getStringFlag(flags, "failures");
  const url = getStringFlag(flags, "url");
  if (!failuresPath || !url) {
    throw new Error("replay requires --failures <failed_cases.json> and --url <http://...>");
  }

  const outputKey = getStringFlag(flags, "output-key");
  const model = httpAdapter({
    url,
    ...(outputKey ? { outputKey } : {}),
  });

  const report = await replayFailures(model, failuresPath);
  report.printSummary();

  if (flags["no-exit-code"]) return 0;
  return report.passed ? 0 : 1;
}
