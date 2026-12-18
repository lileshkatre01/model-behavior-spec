import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { httpAdapter } from "./adapters/http-adapter.js";
import {
  inspectPythonModels,
  pythonModelAdapter,
  type PythonInspectionResult,
} from "./adapters/python-adapter.js";
import { ModelContract, type ModelContractReport } from "./core/model-contract.js";
import { loadCSV } from "./data/csv-loader.js";
import { DataContract, inferSchema } from "./data/data-contract.js";
import { profileDataset, type DatasetProfile } from "./data/profiler.js";
import type { EmpiricalTrendSpec } from "./data/trend.js";
import { replayFailures, type ReplayReport } from "./failures/store.js";
import { renderUnifiedReportHTML, writeHTMLReport } from "./reporting/html-export.js";
import { renderTerminalDashboard } from "./reporting/terminal-ui.js";
import { parseMonotonicShorthand } from "./rules/monotonicity.js";
import { scanProject } from "./scanner/project-scanner.js";
import type { DataRow, FeatureSchema, ModelAdapter, MonotonicDirection } from "./types.js";

export interface PortableSpecFile {
  readonly schemaVersion: "1.0";
  readonly dataFile?: string;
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
  positionalData?: string;
  flags: Record<string, string | boolean>;
}

const KNOWN_COMMANDS = new Set(["init", "setup", "check", "replay", "help"]);

function parseArgs(argv: readonly string[]): ParsedArgs {
  let command = "check";
  let positionalData: string | undefined;
  let startIndex = 0;

  const first = argv[0];
  if (first) {
    if (KNOWN_COMMANDS.has(first)) {
      command = first === "setup" ? "init" : first;
      startIndex = 1;
    } else if (!first.startsWith("-")) {
      command = "check";
      positionalData = first;
      startIndex = 1;
    }
  }

  const flags: Record<string, string | boolean> = {};
  for (let i = startIndex; i < argv.length; i++) {
    const token = argv[i] as string;
    if (!token.startsWith("-")) {
      if (!positionalData) positionalData = token;
      continue;
    }
    if (token === "-h") {
      flags["help"] = true;
      continue;
    }
    if (!token.startsWith("--")) continue;

    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = true;
    }
  }

  return {
    command,
    flags,
    ...(positionalData ? { positionalData } : {}),
  };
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

function resolveTolerance(flags: Record<string, string | boolean>, specTolerance?: number): number {
  const tolFlag = getStringFlag(flags, "tolerance");
  const tolerance = tolFlag !== undefined ? Number(tolFlag) : (specTolerance ?? 0.01);
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new Error(`Invalid --tolerance "${String(tolFlag)}": expected a finite number >= 0.`);
  }
  return tolerance;
}

function applyExplicitModelRules(
  contract: ModelContract,
  opts: {
    monotonicTokens: readonly string[];
    invariantCols: readonly string[];
    boundaryCols: readonly string[];
    tolerance: number;
  }
): void {
  for (const token of opts.monotonicTokens) {
    const { feature, direction } = parseMonotonicShorthand(token);
    contract.addMonotonicity({ feature, direction, tolerance: opts.tolerance });
  }
  for (const col of opts.invariantCols) {
    contract.addInvariance({ feature: col, tolerance: opts.tolerance });
  }
  for (const col of opts.boundaryCols) {
    contract.addBoundary({ feature: col });
  }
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

async function discoverCsvFiles(): Promise<string[]> {
  const candidates: string[] = [];
  for (const dir of [".", "./data"]) {
    if (!existsSync(dir)) continue;
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith(".csv")) {
        candidates.push(dir === "." ? `./${entry.name}` : `${dir}/${entry.name}`);
      }
    }
  }
  return candidates;
}

function openInBrowser(filePath: string): void {
  const abs = resolve(filePath);
  if (process.platform === "win32") {
    spawn("cmd", ["/c", "start", "", abs], { detached: true, stdio: "ignore" }).unref();
  } else if (process.platform === "darwin") {
    spawn("open", [abs], { detached: true, stdio: "ignore" }).unref();
  } else {
    spawn("xdg-open", [abs], { detached: true, stdio: "ignore" }).unref();
  }
}

function printHelp(): void {
  console.log(`
mbs (model-behavior-spec) — One-Command Data & ML Behavioral Checker

One-Command Mode (Zero Flags Needed):
  mbs                         Auto-loads model-spec.json or discovers CSV in ./data & runs full summary
  mbs ./data/reviews.csv      Profile dataset, validate schema, and save HTML/JSON reports
  mbs ./data.csv --open       Run full summary and open report.html in browser
  mbs ./data.csv --url http://localhost:8000/predict
                              Run Dataset Profile + Model Contract + Auto-Saved Failures/HTML

Interactive Setup:
  mbs init                    Guided setup creating model-spec.json (or non-interactive with --data)

Manual / Specific Flags:
  mbs check --data <file.csv|json> [--spec model-spec.json]
            [--url http://localhost:8000/predict] [--output-key predictions]
            [--monotonic "+debt,-income"] [--invariant "user_id"] [--boundary "debt"]
            [--unique "id"] [--trend "experience:salary:+"]
            [--failures-out path] [--html-out path] [--json-out path] [--no-artifacts]

  mbs replay --failures <failed_cases.json> --url <http://localhost:8000/predict>

Options:
  --open           Open generated HTML report in browser
  --no-artifacts   Skip writing mbs-artifacts/ files
  --no-exit-code   Always exit 0 even when checks fail
  -h, --help       Show this help message
`);
}

/**
 * Executes CLI commands and returns process exit code (0 = pass, 1 = fail/error).
 */
export async function runCli(argv: readonly string[]): Promise<number> {
  const { command, positionalData, flags } = parseArgs(argv);

  if (flags["help"] || command === "help") {
    printHelp();
    return 0;
  }

  try {
    if (command === "init") {
      return await handleInit(positionalData, flags);
    }
    if (command === "check") {
      return await handleCheck(positionalData, flags);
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

async function handleInit(
  positionalData: string | undefined,
  flags: Record<string, string | boolean>
): Promise<number> {
  let dataPath = getStringFlag(flags, "data") ?? positionalData;
  const outPath = getStringFlag(flags, "out") ?? "model-spec.json";
  let url = getStringFlag(flags, "url") ?? "";
  let uniqueList = parseListFlag(getStringFlag(flags, "unique"));
  let monotonicList = parseListFlag(getStringFlag(flags, "monotonic"));
  let invariantList = parseListFlag(getStringFlag(flags, "invariant"));

  if (!dataPath) {
    const found = await discoverCsvFiles();
    if (!process.stdin.isTTY) {
      throw new Error("init requires --data <file.csv|json> in non-interactive mode.");
    }

    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (found.length > 0) {
        console.log("\nDetected CSV datasets:");
        found.forEach((f, idx) => console.log(`  ${idx + 1}) ${f}`));
        const pick = (await rl.question(`Select dataset [1-${found.length}] or enter path (default 1): `)).trim();
        const num = Number(pick || "1");
        dataPath = Number.isInteger(num) && num >= 1 && num <= found.length ? found[num - 1] : pick;
      } else {
        dataPath = (await rl.question("Enter dataset path (.csv or .json): ")).trim();
      }
      if (!dataPath) throw new Error("Dataset path is required.");

      const previewRows = await loadDatasetFile(dataPath);
      const previewProfile = profileDataset(previewRows);
      console.log(`Found ${previewProfile.totalRows} rows, ${previewProfile.totalColumns} columns.`);
      if (previewProfile.likelyIdColumns.length > 0) {
        console.log(`Suggested ID columns: ${previewProfile.likelyIdColumns.join(", ")}`);
      }

      const uniqueInput = (await rl.question("Unique ID columns (comma-separated, Enter to skip): ")).trim();
      if (uniqueInput) uniqueList = parseListFlag(uniqueInput);

      url = (await rl.question("Optional HTTP /predict model URL (Enter for dataset-only): ")).trim();
      if (url) {
        const monoInput = (await rl.question('Monotonic rules (e.g. "+debt,-income", Enter to skip): ')).trim();
        if (monoInput) monotonicList = parseListFlag(monoInput);
        const invInput = (await rl.question('Invariant columns (e.g. "user_id", Enter to skip): ')).trim();
        if (invInput) invariantList = parseListFlag(invInput);
      }
    } finally {
      rl.close();
    }
  }

  const rows = await loadDatasetFile(dataPath);
  const features = inferSchema(rows);

  const spec: PortableSpecFile = {
    schemaVersion: "1.0",
    dataFile: dataPath,
    features,
    data: {
      unique: uniqueList,
      maxMissingRate: {},
      trends: [],
    },
    model: {
      url: url || "http://localhost:8000/predict",
      outputKey: "predictions",
      seed: 42,
      maxSamples: 200,
      tolerance: 0.01,
      monotonic: monotonicList,
      invariant: invariantList,
      boundary: [],
    },
  };

  await writeFile(outPath, JSON.stringify(spec, null, 2), "utf-8");
  console.log(`Generated portable spec at ${outPath} (${Object.keys(features).length} features inferred).`);
  return 0;
}

async function handleCheck(
  positionalData: string | undefined,
  flags: Record<string, string | boolean>
): Promise<number> {
  const explicitSpecPath = getStringFlag(flags, "spec");
  const autoSpecPath = !explicitSpecPath && existsSync("model-spec.json") ? "model-spec.json" : undefined;
  const specPath = explicitSpecPath ?? autoSpecPath;

  const specFile = specPath
    ? (JSON.parse(await readFile(specPath, "utf-8")) as PortableSpecFile)
    : undefined;

  const projectScan = await scanProject(process.cwd());

  let dataPath = getStringFlag(flags, "data") ?? positionalData ?? specFile?.dataFile;
  if (!dataPath && projectScan.datasets.length > 0) {
    dataPath = projectScan.datasets[0]!.path;
  }

  let profile: DatasetProfile | undefined;
  let dataReport: ReturnType<DataContract["validate"]> | undefined;
  let modelReport: ModelContractReport | undefined;
  let replayReport: ReplayReport | undefined;
  let pythonInspection: PythonInspectionResult | undefined;

  const purityFailed = projectScan.purityChecks.some((c) => c.status === "fail");
  let allPassed = !purityFailed;

  const explicitPython = getStringFlag(flags, "python");
  const pickleModels = projectScan.modelFiles
    .map((m) => m.path)
    .filter((p) => p.toLowerCase().endsWith(".pkl") || p.toLowerCase().endsWith(".joblib"));

  const url =
    getStringFlag(flags, "url") ??
    (explicitSpecPath ? specFile?.model?.url : undefined);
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
  const hasExplicitModelRules =
    monotonicTokens.length > 0 || invariantCols.length > 0 || boundaryCols.length > 0;

  if (dataPath) {
    const rows = await loadDatasetFile(dataPath);
    const features = specFile?.features ?? inferSchema(rows);
    profile = profileDataset(rows, features);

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

    dataReport = dataContract.validate(rows);
    allPassed = allPassed && dataReport.passed;

    if (!url && pickleModels.length > 0) {
      pythonInspection = await inspectPythonModels({
        rootDir: process.cwd(),
        modelPaths: pickleModels,
        rows,
        ...(explicitPython ? { pythonExecutable: explicitPython } : {}),
      });
    }

    // One-command smart mode: run ModelContract via HTTP --url OR automatically via local Python .pkl/.joblib!
    const hasLocalPythonModel = Boolean(pythonInspection?.primaryModelPath);
    const shouldRunModel = Boolean(url) || hasLocalPythonModel || hasExplicitModelRules;

    if (shouldRunModel) {
      let model: ModelAdapter;
      let usePredictProba = false;
      const targetColumn = pythonInspection?.metrics?.targetColumn;

      if (url) {
        const outputKey = getStringFlag(flags, "output-key") ?? specFile?.model?.outputKey;
        model = httpAdapter({
          url,
          ...(outputKey ? { outputKey } : {}),
        });
      } else if (hasLocalPythonModel && pythonInspection?.primaryModelPath) {
        const primaryArt = pythonInspection.artifacts.find((a) => a.role === "estimator");
        usePredictProba = Boolean(primaryArt?.hasPredictProba);
        model = pythonModelAdapter({
          modelPath: pythonInspection.primaryModelPath,
          ...(pythonInspection.scalerPath ? { scalerPath: pythonInspection.scalerPath } : {}),
          ...(pythonInspection.columnsPath ? { columnsPath: pythonInspection.columnsPath } : {}),
          ...(targetColumn ? { targetColumn } : {}),
          pythonExecutable: pythonInspection.pythonExecutable,
        });
      } else {
        throw new Error(
          "Model rules were specified, but no local .pkl/.joblib model or --url was found."
        );
      }

      const modelFeatures: FeatureSchema = {};
      for (const [col, spec] of Object.entries(features)) {
        if (col !== targetColumn) modelFeatures[col] = spec;
      }
      const modelRows = targetColumn
        ? rows.map((r) => {
            const copy = { ...r };
            delete copy[targetColumn];
            return copy;
          })
        : rows;

      const tolerance = resolveTolerance(flags, specFile?.model?.tolerance);

      const modelContract = new ModelContract({
        model,
        features: Object.keys(modelFeatures).length > 0 ? modelFeatures : features,
        seed: specFile?.model?.seed ?? 42,
        maxSamples: specFile?.model?.maxSamples ?? (hasLocalPythonModel ? 40 : 200),
        usePredictProba,
      });

      if (hasExplicitModelRules) {
        applyExplicitModelRules(modelContract, {
          monotonicTokens,
          invariantCols,
          boundaryCols,
          tolerance,
        });
      } else {
        const numericBoundaries = profile.columns
          .filter(
            (c) =>
              c.column !== targetColumn &&
              c.type === "number" &&
              c.min !== undefined &&
              c.max !== undefined
          )
          .slice(0, 4);
        for (const col of numericBoundaries) {
          modelContract.addBoundary({ feature: col.column });
        }
        for (const idCol of profile.likelyIdColumns.filter((c) => c !== targetColumn).slice(0, 2)) {
          modelContract.addInvariance({ feature: idCol, tolerance });
        }
      }

      const hasAnyRule =
        hasExplicitModelRules ||
        profile.columns.some((c) => c.column !== targetColumn && c.type === "number") ||
        profile.likelyIdColumns.some((c) => c !== targetColumn);

      if (hasAnyRule) {
        const isAutoPythonOnly = !url && !hasExplicitModelRules;
        try {
          modelReport = await modelContract.test(modelRows);
          allPassed = allPassed && modelReport.passed;

          const existingFailures =
            getStringFlag(flags, "failures-out") ?? "mbs-artifacts/failed_cases.json";
          if (flags["replay"] && existsSync(existingFailures)) {
            replayReport = await replayFailures(model, existingFailures);
            allPassed = allPassed && replayReport.passed;
          }
        } catch (err) {
          if (!isAutoPythonOnly) throw err;
          pythonInspection?.diagnostics.push(
            `ModelContract auto-run notice: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      } else {
        pythonInspection?.diagnostics.push(
          "No numeric or ID columns detected for automatic rules; pass --monotonic or --invariant."
        );
      }
    }
  } else {
    if (pickleModels.length > 0) {
      pythonInspection = await inspectPythonModels({
        rootDir: process.cwd(),
        modelPaths: pickleModels,
        ...(explicitPython ? { pythonExecutable: explicitPython } : {}),
      });

      if (
        pythonInspection.primaryModelPath &&
        pythonInspection.syntheticFeatures &&
        pythonInspection.syntheticRows &&
        pythonInspection.syntheticRows.length > 0
      ) {
        const primaryArt = pythonInspection.artifacts.find((a) => a.role === "estimator");
        const model = pythonModelAdapter({
          modelPath: pythonInspection.primaryModelPath,
          ...(pythonInspection.scalerPath ? { scalerPath: pythonInspection.scalerPath } : {}),
          ...(pythonInspection.columnsPath ? { columnsPath: pythonInspection.columnsPath } : {}),
          pythonExecutable: pythonInspection.pythonExecutable,
        });

        const tolerance = resolveTolerance(flags, specFile?.model?.tolerance);
        const probeContract = new ModelContract({
          model,
          features: pythonInspection.syntheticFeatures,
          seed: specFile?.model?.seed ?? 42,
          usePredictProba: Boolean(primaryArt?.hasPredictProba),
        });

        if (hasExplicitModelRules) {
          applyExplicitModelRules(probeContract, {
            monotonicTokens,
            invariantCols,
            boundaryCols,
            tolerance,
          });
        } else {
          for (const feat of Object.keys(pythonInspection.syntheticFeatures).slice(0, 4)) {
            probeContract.addBoundary({ feature: feat });
          }
        }

        try {
          modelReport = await probeContract.test(pythonInspection.syntheticRows);
          allPassed = allPassed && modelReport.passed;
        } catch (err) {
          if (hasExplicitModelRules) throw err;
          pythonInspection.diagnostics.push(
            `Synthetic probe skipped: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }
    if ((hasExplicitModelRules && !modelReport) || url) {
      throw new Error("No dataset found to run ModelContract tests against.");
    }
  }

  const savedArtifacts: string[] = [];

  // Save unified artifacts automatically unless disabled with --no-artifacts
  if (!flags["no-artifacts"]) {
    const defaultDir = "mbs-artifacts";
    const explicitFail = getStringFlag(flags, "failures-out");
    const explicitHtml = getStringFlag(flags, "html-out");
    const explicitJson = getStringFlag(flags, "json-out");

    const htmlOut = explicitHtml ?? join(defaultDir, "report.html");
    const jsonOut = explicitJson ?? join(defaultDir, "report.json");
    const failOut = explicitFail ?? join(defaultDir, "failed_cases.json");

    if (modelReport && (explicitFail || !modelReport.passed)) {
      await modelReport.saveFailures(failOut);
      savedArtifacts.push(failOut);
    }

    await mkdir(dirname(jsonOut), { recursive: true });
    await writeFile(
      jsonOut,
      JSON.stringify(
        {
          ...(dataPath ? { dataFile: dataPath } : {}),
          projectScan,
          ...(pythonInspection ? { pythonInspection } : {}),
          ...(profile ? { profile } : {}),
          ...(dataReport ? { dataReport: dataReport.data } : {}),
          ...(modelReport ? { modelReport: modelReport.data } : {}),
          ...(replayReport ? { replayReport: replayReport.data } : {}),
        },
        null,
        2
      ),
      "utf-8"
    );
    savedArtifacts.push(jsonOut);

    const html = renderUnifiedReportHTML({
      ...(dataPath ? { dataFile: dataPath } : {}),
      projectScan,
      ...(pythonInspection ? { pythonInspection } : {}),
      ...(profile ? { profile } : {}),
      ...(dataReport ? { dataReport: dataReport.data } : {}),
      ...(modelReport ? { modelReport: modelReport.data } : {}),
      ...(replayReport ? { replayReport: replayReport.data } : {}),
    });
    await writeHTMLReport(htmlOut, html);
    savedArtifacts.push(htmlOut);

    if (flags["open"]) {
      openInBrowser(htmlOut);
    }
  }

  console.log(
    renderTerminalDashboard({
      ...(dataPath ? { dataFile: dataPath } : {}),
      projectScan,
      ...(pythonInspection ? { pythonInspection } : {}),
      ...(profile ? { profile } : {}),
      ...(dataReport ? { dataReport: dataReport.data } : {}),
      ...(modelReport ? { modelReport: modelReport.data } : {}),
      ...(replayReport ? { replayReport: replayReport.data } : {}),
      savedArtifacts,
    })
  );

  if (flags["no-exit-code"]) return 0;
  return allPassed ? 0 : 1;
}

async function handleReplay(flags: Record<string, string | boolean>): Promise<number> {
  const failuresPath = getStringFlag(flags, "failures") ?? "mbs-artifacts/failed_cases.json";
  const url = getStringFlag(flags, "url");
  if (!url) {
    throw new Error("replay requires --url <http://...>");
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
