import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DataRow, FeatureSchema, ModelAdapter } from "../types.js";

export interface PythonModelArtifactInfo {
  readonly path: string;
  readonly role: "estimator" | "preprocessor" | "columns" | "unknown";
  readonly className: string;
  readonly module: string;
  readonly hasPredict: boolean;
  readonly hasPredictProba: boolean;
  readonly params: Record<string, unknown>;
  readonly expectedFeatures: string[];
  readonly loadError?: string;
}

export interface ModelMetricsSummary {
  readonly taskType: "classification" | "regression";
  readonly targetColumn: string;
  readonly evaluatedRows: number;
  readonly accuracy?: number;
  readonly f1?: number;
  readonly precision?: number;
  readonly recall?: number;
  readonly r2?: number;
  readonly rmse?: number;
  readonly mae?: number;
}

export interface PythonInspectionResult {
  readonly pythonExecutable: string;
  readonly primaryModelPath?: string;
  readonly scalerPath?: string;
  readonly columnsPath?: string;
  readonly artifacts: PythonModelArtifactInfo[];
  readonly metrics?: ModelMetricsSummary;
  readonly syntheticFeatures?: FeatureSchema;
  readonly syntheticRows?: DataRow[];
  readonly diagnostics: string[];
}

function listPythonCandidates(
  rootDir: string,
  explicitPython?: string
): string[] {
  if (explicitPython) return [explicitPython];

  const candidates: string[] = [];

  // 1. Project-local virtual environments
  for (const envDir of [".venv", "venv", "env"]) {
    candidates.push(join(rootDir, envDir, "Scripts", "python.exe"));
    candidates.push(join(rootDir, envDir, "bin", "python"));
  }

  // 2. Active virtual / conda environment
  if (process.env["VIRTUAL_ENV"]) {
    candidates.push(join(process.env["VIRTUAL_ENV"], "Scripts", "python.exe"));
    candidates.push(join(process.env["VIRTUAL_ENV"], "bin", "python"));
  }
  if (process.env["CONDA_PREFIX"]) {
    candidates.push(join(process.env["CONDA_PREFIX"], "python.exe"));
    candidates.push(join(process.env["CONDA_PREFIX"], "bin", "python"));
  }

  // 3. Common Conda / Python user installations (avoids MSYS2/shim PATH traps on Windows)
  const home = homedir();
  if (process.platform === "win32") {
    candidates.push(
      join(home, "anaconda3", "python.exe"),
      join(home, "miniconda3", "python.exe"),
      "C:\\ProgramData\\anaconda3\\python.exe",
      "C:\\ProgramData\\miniconda3\\python.exe"
    );
    const localPyRoot = join(home, "AppData", "Local", "Programs", "Python");
    if (existsSync(localPyRoot)) {
      try {
        for (const entry of readdirSync(localPyRoot)) {
          candidates.push(join(localPyRoot, entry, "python.exe"));
        }
      } catch {
        // ignore unreadable directories
      }
    }
  } else {
    candidates.push(
      join(home, "anaconda3", "bin", "python"),
      join(home, "miniconda3", "bin", "python")
    );
  }

  const existing = candidates.filter((p) => existsSync(p));
  existing.push(process.platform === "win32" ? "python" : "python3");
  if (process.platform === "win32") existing.push("py");
  return [...new Set(existing)];
}

const pythonCache = new Map<string, string>();

/**
 * Resolves the best Python interpreter for the target project.
 * Prefers environments that have ML libraries (sklearn/joblib) installed.
 */
export async function findPythonExecutable(
  rootDir: string = process.cwd(),
  explicitPython?: string
): Promise<string> {
  if (explicitPython) return explicitPython;
  const cached = pythonCache.get(rootDir);
  if (cached) return cached;

  const candidates = listPythonCandidates(rootDir);
  if (candidates.length === 1) {
    const resolved = candidates[0] ?? "python";
    pythonCache.set(rootDir, resolved);
    return resolved;
  }

  let firstWorking: string | undefined;
  for (const exe of candidates) {
    try {
      const res = await runPythonScript(
        exe,
        "import importlib.util as u; print('ML' if (u.find_spec('sklearn') or u.find_spec('joblib')) else 'STD')",
        "",
        4000
      );
      if (res === "ML") {
        pythonCache.set(rootDir, exe);
        return exe;
      }
      if (!firstWorking && res === "STD") firstWorking = exe;
    } catch {
      // candidate unavailable
    }
  }

  const finalExe = firstWorking ?? candidates[0] ?? "python";
  pythonCache.set(rootDir, finalExe);
  return finalExe;
}

function runPythonScript(
  pythonExe: string,
  script: string,
  stdinJson: string,
  timeoutMs: number = 25_000
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonExe, ["-c", script], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Python execution timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf-8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || `Python exited with code ${String(code)}`));
        return;
      }
      resolve(stdout.trim());
    });

    child.stdin.write(stdinJson);
    child.stdin.end();
  });
}

const PYTHON_INSPECT_SCRIPT = String.raw`
import json, math, os, pickle, sys

def load_artifact(path):
    try:
        import joblib
        return joblib.load(path)
    except Exception:
        with open(path, "rb") as f:
            return pickle.load(f)

def safe_params(obj):
    out = {}
    if hasattr(obj, "get_params"):
        try:
            raw = obj.get_params(deep=False)
            for k, v in raw.items():
                if isinstance(v, (str, int, float, bool)) or v is None:
                    out[str(k)] = v
                else:
                    out[str(k)] = type(v).__name__
                if len(out) >= 8:
                    break
        except Exception:
            pass
    return out

def detect_role(obj, path):
    low = os.path.basename(path).lower()
    if isinstance(obj, (list, tuple)) and all(isinstance(x, str) for x in obj):
        return "columns"
    if hasattr(obj, "predict"):
        return "estimator"
    if hasattr(obj, "transform") or "scaler" in low or "encoder" in low:
        return "preprocessor"
    if "col" in low or "feature" in low:
        return "columns"
    return "unknown"

def prepare_features(rows, expected_cols, scaler):
    try:
        import pandas as pd
        df = pd.DataFrame(rows)
        if expected_cols:
            # Align raw columns to one-hot / expected feature list if needed
            missing = [c for c in expected_cols if c not in df.columns]
            if missing:
                df = pd.get_dummies(df)
            df = df.reindex(columns=expected_cols, fill_value=0)
        X = df.values if scaler is not None else df
        if scaler is not None:
            X = scaler.transform(df.values if hasattr(scaler, "n_features_in_") else df)
        return X
    except Exception:
        if not rows:
            return []
        cols = expected_cols or [k for k in rows[0].keys() if isinstance(rows[0][k], (int, float))]
        mat = [[float(r.get(c, 0) or 0) for c in cols] for r in rows]
        if scaler is not None:
            mat = scaler.transform(mat)
        return mat

def compute_metrics(y_true, y_pred):
    n = len(y_true)
    if n == 0:
        return None
    # Detect classification vs regression cleanly
    is_int_labels = all(isinstance(v, (int, bool)) or (isinstance(v, float) and v.is_integer()) for v in y_true)
    unique_true = set(y_true)
    is_classification = is_int_labels and len(unique_true) <= 20

    if is_classification:
        correct = sum(1 for a, b in zip(y_true, y_pred) if a == b)
        acc = correct / n
        res = {"taskType": "classification", "evaluatedRows": n, "accuracy": round(acc, 4)}
        try:
            from sklearn.metrics import f1_score, precision_score, recall_score
            avg = "binary" if len(unique_true) <= 2 and set(unique_true).issubset({0, 1}) else "weighted"
            res["precision"] = round(float(precision_score(y_true, y_pred, average=avg, zero_division=0)), 4)
            res["recall"] = round(float(recall_score(y_true, y_pred, average=avg, zero_division=0)), 4)
            res["f1"] = round(float(f1_score(y_true, y_pred, average=avg, zero_division=0)), 4)
        except Exception:
            pass
        return res
    else:
        mean_y = sum(y_true) / n
        ss_tot = sum((y - mean_y) ** 2 for y in y_true)
        ss_res = sum((a - b) ** 2 for a, b in zip(y_true, y_pred))
        r2 = 1.0 - (ss_res / ss_tot) if ss_tot > 0 else 0.0
        rmse = math.sqrt(ss_res / n)
        mae = sum(abs(a - b) for a, b in zip(y_true, y_pred)) / n
        return {
            "taskType": "regression",
            "evaluatedRows": n,
            "r2": round(r2, 4),
            "rmse": round(rmse, 4),
            "mae": round(mae, 4),
        }

payload = json.loads(sys.stdin.read())
model_paths = payload.get("modelPaths", [])
rows = payload.get("rows", [])

artifacts = []
loaded_objs = {}
primary_model = None
primary_path = None
scaler_obj = None
scaler_path = None
columns_list = None
columns_path = None
diagnostics = []

for p in model_paths:
    try:
        obj = load_artifact(p)
        loaded_objs[p] = obj
        role = detect_role(obj, p)
        exp_feats = []
        if role == "columns":
            exp_feats = [str(x) for x in obj]
            if columns_list is None:
                columns_list = exp_feats
                columns_path = p
        elif hasattr(obj, "feature_names_in_"):
            exp_feats = [str(x) for x in list(obj.feature_names_in_)]

        if role == "estimator" and primary_model is None:
            primary_model = obj
            primary_path = p
        elif role == "preprocessor" and scaler_obj is None:
            scaler_obj = obj
            scaler_path = p

        artifacts.append({
            "path": p,
            "role": role,
            "className": type(obj).__name__,
            "module": type(obj).__module__,
            "hasPredict": hasattr(obj, "predict"),
            "hasPredictProba": hasattr(obj, "predict_proba"),
            "params": safe_params(obj),
            "expectedFeatures": exp_feats[:50],
        })
    except Exception as e:
        artifacts.append({
            "path": p,
            "role": "unknown",
            "className": "LoadError",
            "module": "",
            "hasPredict": False,
            "hasPredictProba": False,
            "params": {},
            "expectedFeatures": [],
            "loadError": f"{type(e).__name__}: {str(e)}",
        })

metrics = None
if primary_model is not None and rows:
    # Guess target column from dataset (skip columns already in expected features)
    all_cols = list(rows[0].keys())
    exp_set = set(columns_list or [])
    if hasattr(primary_model, "feature_names_in_"):
        exp_set.update([str(x) for x in list(primary_model.feature_names_in_)])

    target_candidates = [
        "target", "label", "y", "outcome", "class", "heartdisease", "heart_disease",
        "default", "churn", "fraud", "diagnosis", "risk", "price", "salary", "output"
    ]
    target_col = None
    for c in all_cols:
        if c.lower() in target_candidates and c not in exp_set:
            target_col = c
            break
    if target_col is None:
        non_feature_cols = [c for c in all_cols if c not in exp_set and isinstance(rows[0].get(c), (int, float))]
        if len(non_feature_cols) == 1:
            target_col = non_feature_cols[0]

    if target_col:
        try:
            feature_rows = [{k: v for k, v in r.items() if k != target_col} for r in rows]
            y_true = [r[target_col] for r in rows]
            # Avoid applying external scaler if model is already an sklearn Pipeline
            use_scaler = None if "Pipeline" in type(primary_model).__name__ else scaler_obj
            expected = list(primary_model.feature_names_in_) if hasattr(primary_model, "feature_names_in_") else columns_list
            X = prepare_features(feature_rows, expected, use_scaler)
            preds = [v.item() if hasattr(v, "item") else v for v in primary_model.predict(X)]
            metrics = compute_metrics(y_true, preds)
            if metrics is not None:
                metrics["targetColumn"] = target_col
        except Exception as e:
            diagnostics.append(f"Auto-metric check skipped for target '{target_col}': {type(e).__name__}: {str(e)}")

synthetic_features = None
synthetic_rows = None
if primary_model is not None and not rows:
    try:
        feat_names = (
            [str(x) for x in list(primary_model.feature_names_in_)]
            if hasattr(primary_model, "feature_names_in_")
            else (list(columns_list) if columns_list else None)
        )
        if not feat_names and hasattr(primary_model, "n_features_in_"):
            feat_names = [f"f{i}" for i in range(int(primary_model.n_features_in_))]

        if feat_names:
            sc = scaler_obj
            if sc is None and hasattr(primary_model, "named_steps"):
                for step in primary_model.named_steps.values():
                    if hasattr(step, "mean_") or hasattr(step, "data_min_"):
                        sc = step
                        break

            bounds = {}
            for idx, fname in enumerate(feat_names):
                lo, hi = 0.0, 1.0
                if sc is not None and hasattr(sc, "data_min_") and hasattr(sc, "data_max_") and idx < len(sc.data_min_):
                    lo = float(sc.data_min_[idx])
                    hi = float(sc.data_max_[idx])
                elif sc is not None and hasattr(sc, "mean_") and hasattr(sc, "scale_") and idx < len(sc.mean_):
                    m = float(sc.mean_[idx])
                    s = max(float(sc.scale_[idx]), 1e-3)
                    lo = round(m - 1.5 * s, 4)
                    hi = round(m + 1.5 * s, 4)
                if lo >= hi:
                    hi = lo + 1.0
                bounds[fname] = {"type": "number", "min": lo, "max": hi}

            synthetic_features = bounds
            synthetic_rows = []
            for r_i in range(6):
                frac = r_i / 5.0
                row_obj = {}
                for fname, b in bounds.items():
                    row_obj[fname] = round(b["min"] + frac * (b["max"] - b["min"]), 4)
                synthetic_rows.append(row_obj)
    except Exception as e:
        diagnostics.append(f"Synthetic probe generation skipped: {type(e).__name__}: {str(e)}")

print(json.dumps({
    "primaryModelPath": primary_path,
    "scalerPath": scaler_path,
    "columnsPath": columns_path,
    "artifacts": artifacts,
    "metrics": metrics,
    "syntheticFeatures": synthetic_features,
    "syntheticRows": synthetic_rows,
    "diagnostics": diagnostics,
}))
`;

const PYTHON_PREDICT_SCRIPT = String.raw`
import json, pickle, sys

def load_artifact(path):
    try:
        import joblib
        return joblib.load(path)
    except Exception:
        with open(path, "rb") as f:
            return pickle.load(f)

init_line = sys.stdin.readline()
if not init_line:
    sys.exit(0)
cfg = json.loads(init_line)
model = load_artifact(cfg["modelPath"])
scaler = load_artifact(cfg["scalerPath"]) if cfg.get("scalerPath") else None
cols = load_artifact(cfg["columnsPath"]) if cfg.get("columnsPath") else None
drop_col = cfg.get("targetColumn")

expected = list(model.feature_names_in_) if hasattr(model, "feature_names_in_") else (list(cols) if cols else None)
use_scaler = None if "Pipeline" in type(model).__name__ else scaler

try:
    import pandas as pd
    HAS_PD = True
except Exception:
    HAS_PD = False

while True:
    line = sys.stdin.readline()
    if not line:
        break
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
        rows = req["rows"]
        use_proba = bool(req.get("useProba", False))
        if drop_col:
            rows = [{k: v for k, v in r.items() if k != drop_col} for r in rows]

        if HAS_PD:
            df = pd.DataFrame(rows)
            if expected:
                missing = [c for c in expected if c not in df.columns]
                if missing:
                    df = pd.get_dummies(df)
                df = df.reindex(columns=expected, fill_value=0)
            X = use_scaler.transform(df.values if hasattr(use_scaler, "n_features_in_") else df) if use_scaler is not None else df
        else:
            feat_cols = expected or [k for k in rows[0].keys() if isinstance(rows[0][k], (int, float))]
            X = [[float(r.get(c, 0) or 0) for c in feat_cols] for r in rows]
            if use_scaler is not None:
                X = use_scaler.transform(X)

        if use_proba and hasattr(model, "predict_proba"):
            probs = model.predict_proba(X)
            out = [float(p[-1]) if hasattr(p, "__len__") else float(p) for p in probs]
        else:
            preds = model.predict(X)
            out = [float(v.item() if hasattr(v, "item") else v) for v in preds]

        sys.stdout.write(json.dumps({"predictions": out}) + "\n")
        sys.stdout.flush()
    except Exception as e:
        sys.stdout.write(json.dumps({"error": f"{type(e).__name__}: {str(e)}"}) + "\n")
        sys.stdout.flush()
`;

/**
 * Inspects local `.pkl` / `.joblib` model artifacts and optionally evaluates
 * accuracy/F1/R² against a loaded dataset—without requiring a running HTTP server.
 */
export async function inspectPythonModels(options: {
  rootDir?: string;
  modelPaths: readonly string[];
  rows?: readonly DataRow[];
  pythonExecutable?: string;
}): Promise<PythonInspectionResult> {
  const rootDir = options.rootDir ?? process.cwd();
  const pythonExe = await findPythonExecutable(rootDir, options.pythonExecutable);

  if (options.modelPaths.length === 0) {
    return { pythonExecutable: pythonExe, artifacts: [], diagnostics: [] };
  }

  try {
    const rawOut = await runPythonScript(
      pythonExe,
      PYTHON_INSPECT_SCRIPT,
      JSON.stringify({
        modelPaths: options.modelPaths.map((p) => join(rootDir, p)),
        rows: (options.rows ?? []).slice(0, 2000),
      })
    );
    const parsed = JSON.parse(rawOut) as Omit<PythonInspectionResult, "pythonExecutable">;
    return {
      pythonExecutable: pythonExe,
      ...parsed,
    };
  } catch (err) {
    return {
      pythonExecutable: pythonExe,
      artifacts: [],
      diagnostics: [
        `Python inspection error (${pythonExe}): ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }
}

export interface PythonAdapterOptions {
  readonly modelPath: string;
  readonly scalerPath?: string;
  readonly columnsPath?: string;
  readonly targetColumn?: string;
  readonly name?: string;
  readonly pythonExecutable?: string;
}

/**
 * Wraps a local `.pkl` / `.joblib` Python ML model as a standard ModelAdapter
 * so ModelContract can test it directly without starting any HTTP server.
 */
export function pythonModelAdapter(options: PythonAdapterOptions): ModelAdapter {
  const {
    modelPath,
    scalerPath,
    columnsPath,
    targetColumn,
    name = modelPath.split(/[\\/]/).pop() ?? "python-model",
    pythonExecutable,
  } = options;

  let resolvedPython: Promise<string> | undefined;
  const getPython = (): Promise<string> => {
    if (!resolvedPython) {
      resolvedPython = findPythonExecutable(process.cwd(), pythonExecutable);
    }
    return resolvedPython;
  };

  let worker: ChildProcessWithoutNullStreams | undefined;
  let buffer = "";
  let stderrBuf = "";
  let idleTimer: NodeJS.Timeout | undefined;
  let queue: Promise<void> = Promise.resolve();
  const waiters: Array<{
    resolve: (line: string) => void;
    reject: (err: Error) => void;
  }> = [];

  const resetIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (worker && waiters.length === 0) {
        worker.stdin.end();
        worker = undefined;
      }
    }, 1500);
    idleTimer.unref();
  };

  const ensureWorker = async (): Promise<ChildProcessWithoutNullStreams> => {
    if (worker && !worker.killed && worker.exitCode === null) {
      return worker;
    }
    const exe = await getPython();
    const child = spawn(exe, ["-u", "-c", PYTHON_PREDICT_SCRIPT], {
      cwd: tmpdir(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child.unref();
    buffer = "";
    stderrBuf = "";

    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf-8");
      let nlIdx = buffer.indexOf("\n");
      while (nlIdx !== -1) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        const w = waiters.shift();
        if (w) w.resolve(line);
        nlIdx = buffer.indexOf("\n");
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf-8");
    });

    child.on("close", (code) => {
      worker = undefined;
      while (waiters.length > 0) {
        const w = waiters.shift()!;
        w.reject(new Error(stderrBuf.trim() || `Python worker exited (${String(code)})`));
      }
    });

    child.stdin.write(
      `${JSON.stringify({
        modelPath: resolve(modelPath),
        ...(scalerPath ? { scalerPath: resolve(scalerPath) } : {}),
        ...(columnsPath ? { columnsPath: resolve(columnsPath) } : {}),
        targetColumn,
      })}\n`
    );
    worker = child;
    return child;
  };

  const invoke = (rows: readonly DataRow[], useProba: boolean): Promise<number[]> => {
    if (rows.length === 0) return Promise.resolve([]);

    const task = queue.then(async () => {
      const child = await ensureWorker();
      if (idleTimer) clearTimeout(idleTimer);

      const line = await new Promise<string>((resolve, reject) => {
        waiters.push({ resolve, reject });
        child.stdin.write(`${JSON.stringify({ rows, useProba })}\n`);
      });

      resetIdle();
      const parsed = JSON.parse(line) as { predictions?: number[]; error?: string };
      if (parsed.error) {
        throw new Error(parsed.error);
      }
      return parsed.predictions ?? [];
    });

    queue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };

  return {
    name,
    predict: (rows) => invoke(rows, false),
    predictProba: (rows) => invoke(rows, true),
  };
}
