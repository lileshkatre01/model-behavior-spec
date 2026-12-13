import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";

export type PurityStatus = "pass" | "warn" | "fail";

export interface PurityCheck {
  readonly id: string;
  readonly status: PurityStatus;
  readonly message: string;
}

export interface DiscoveredFile {
  readonly path: string;
  readonly sizeBytes: number;
}

export interface ProjectScanResult {
  readonly rootDir: string;
  readonly projectKind:
    | "tabular-ml"
    | "rag-llm-chatbot"
    | "data-analytics"
    | "general-codebase";
  readonly datasets: DiscoveredFile[];
  readonly modelFiles: DiscoveredFile[];
  readonly detectedFrameworks: string[];
  readonly detectedModelNames: string[];
  readonly detectedRoutes: string[];
  readonly hasPredictiveModel: boolean;
  readonly modelSummary: string;
  readonly purityScore: number;
  readonly purityChecks: PurityCheck[];
}

const IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  ".venv",
  "venv",
  "env",
  "__pycache__",
  "dist",
  "build",
  ".next",
  "mbs-artifacts",
  "artifacts",
  "coverage",
]);

const MODEL_EXTENSIONS = new Set([
  ".pkl",
  ".joblib",
  ".onnx",
  ".pt",
  ".pth",
  ".h5",
  ".keras",
  ".tflite",
  ".safetensors",
  ".index",
]);

const CODE_EXTENSIONS = new Set([".py", ".ipynb", ".ts", ".tsx", ".js", ".mjs", ".cjs"]);

const FRAMEWORK_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  { name: "Scikit-learn", regex: /\b(sklearn|scikit-learn)\b/i },
  { name: "XGBoost", regex: /\bxgboost\b/i },
  { name: "LightGBM", regex: /\blightgbm\b/i },
  { name: "PyTorch", regex: /\b(torch|pytorch)\b/i },
  { name: "TensorFlow/Keras", regex: /\b(tensorflow|keras|tfjs)\b/i },
  { name: "ONNX Runtime", regex: /\bonnxruntime\b/i },
  { name: "FAISS / Vector Search", regex: /\bfaiss\b|Cosine Similarity/i },
  { name: "Google Gemini / GenAI", regex: /google[.-]genai|GEMINI_MODEL|generativeai/i },
  { name: "OpenAI", regex: /\bopenai\b/i },
  { name: "LangChain", regex: /\blangchain\b/i },
  { name: "HuggingFace Transformers", regex: /\btransformers\b/i },
  { name: "FastAPI", regex: /\bfastapi\b/i },
  { name: "Flask", regex: /\bflask\b/i },
  { name: "Streamlit", regex: /\bstreamlit\b/i },
  { name: "Pandas", regex: /\bpandas\b/i },
  { name: "NumPy", regex: /\bnumpy\b/i },
];

const SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "Google/Gemini API key", regex: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: "OpenAI/sk key", regex: /\bsk-[A-Za-z0-9]{24,}\b/ },
  { label: "GitHub PAT", regex: /\bghp_[A-Za-z0-9]{30,}\b/ },
];

async function walkProject(
  dir: string,
  rootDir: string,
  depth: number,
  collected: Array<{ relPath: string; fullPath: string; sizeBytes: number }>
): Promise<void> {
  if (depth > 4 || collected.length >= 400) return;

  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (collected.length >= 400) break;
    if (entry.isDirectory()) {
      if (IGNORE_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      await walkProject(join(dir, entry.name), rootDir, depth + 1, collected);
    } else if (entry.isFile()) {
      const fullPath = join(dir, entry.name);
      const info = await stat(fullPath);
      const relPath = relative(rootDir, fullPath).replace(/\\/g, "/");
      collected.push({ relPath, fullPath, sizeBytes: info.size });
    }
  }
}

function extractMatches(text: string, regex: RegExp): string[] {
  const out = new Set<string>();
  const globalRegex = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : `${regex.flags}g`);
  for (const match of text.matchAll(globalRegex)) {
    const captured = match[1]?.trim();
    if (captured && captured.length <= 64) {
      out.add(captured);
    }
  }
  return [...out];
}

/**
 * Automatically scans a project directory for datasets, ML models, frameworks,
 * API routes, and codebase hygiene/purity checks with zero configuration.
 */
export async function scanProject(rootDir: string = process.cwd()): Promise<ProjectScanResult> {
  const files: Array<{ relPath: string; fullPath: string; sizeBytes: number }> = [];
  await walkProject(rootDir, rootDir, 0, files);

  const datasets: DiscoveredFile[] = [];
  const modelFiles: DiscoveredFile[] = [];
  const frameworkSet = new Set<string>();
  const modelNamesSet = new Set<string>();
  const routeSet = new Set<string>();
  const secretHits: string[] = [];
  const largeFiles: string[] = [];
  let hasTests = false;

  for (const f of files) {
    const ext = extname(f.relPath).toLowerCase();
    const baseLower = f.relPath.toLowerCase();

    if (ext === ".csv") {
      datasets.push({ path: f.relPath, sizeBytes: f.sizeBytes });
    }

    if (MODEL_EXTENSIONS.has(ext)) {
      modelFiles.push({ path: f.relPath, sizeBytes: f.sizeBytes });
    }

    if (
      baseLower.includes("test") ||
      baseLower.endsWith(".test.ts") ||
      baseLower.endsWith(".spec.ts")
    ) {
      hasTests = true;
    }

    if (f.sizeBytes > 10 * 1024 * 1024) {
      largeFiles.push(`${f.relPath} (${(f.sizeBytes / (1024 * 1024)).toFixed(1)} MB)`);
    }

    const isInspectableText =
      CODE_EXTENSIONS.has(ext) ||
      baseLower.endsWith("requirements.txt") ||
      baseLower.endsWith("package.json") ||
      baseLower.endsWith("pyproject.toml");

    if (!isInspectableText || f.sizeBytes > 512 * 1024) continue;

    const content = await readFile(f.fullPath, "utf-8").catch(() => "");
    if (!content) continue;

    for (const fw of FRAMEWORK_PATTERNS) {
      if (fw.regex.test(content)) {
        frameworkSet.add(fw.name);
      }
    }

    for (const m of extractMatches(
      content,
      /(?:GEMINI_MODEL|EMBEDDING_MODEL_NAME|MODEL_NAME|model_name)\s*[:=]\s*["']([^"']+)["']/
    )) {
      modelNamesSet.add(m);
    }

    for (const r of extractMatches(
      content,
      /@(?:app|router)\.(?:get|post|put)\(\s*["']([^"']+)["']/
    )) {
      routeSet.add(r);
    }

    if (CODE_EXTENSIONS.has(ext) && !baseLower.includes("test")) {
      for (const sec of SECRET_PATTERNS) {
        if (sec.regex.test(content)) {
          secretHits.push(`${sec.label} in ${f.relPath}`);
        }
      }
    }
  }

  const detectedFrameworks = [...frameworkSet];
  const detectedModelNames = [...modelNamesSet];
  const detectedRoutes = [...routeSet];

  const hasTabularLibs =
    frameworkSet.has("Scikit-learn") ||
    frameworkSet.has("XGBoost") ||
    frameworkSet.has("LightGBM") ||
    frameworkSet.has("ONNX Runtime");
  const hasRagOrLlm =
    frameworkSet.has("Google Gemini / GenAI") ||
    frameworkSet.has("OpenAI") ||
    frameworkSet.has("LangChain") ||
    frameworkSet.has("FAISS / Vector Search");

  const hasPredictRoute = detectedRoutes.some((r) => r.includes("predict"));
  const hasPredictiveModel = modelFiles.length > 0 || hasTabularLibs || hasPredictRoute;

  let projectKind: ProjectScanResult["projectKind"] = "general-codebase";
  if (hasRagOrLlm && !hasTabularLibs) {
    projectKind = "rag-llm-chatbot";
  } else if (hasPredictiveModel) {
    projectKind = "tabular-ml";
  } else if (datasets.length > 0) {
    projectKind = "data-analytics";
  }

  let modelSummary = "No ML model found in codebase.";
  if (modelFiles.length > 0 || detectedModelNames.length > 0 || hasTabularLibs) {
    const parts: string[] = [];
    if (detectedModelNames.length > 0) parts.push(`models=[${detectedModelNames.join(", ")}]`);
    if (modelFiles.length > 0) {
      parts.push(`artifacts=[${modelFiles.slice(0, 4).map((m) => m.path).join(", ")}]`);
    }
    if (projectKind === "rag-llm-chatbot" && !hasPredictRoute) {
      parts.push("(RAG/LLM chatbot detected; no tabular /predict endpoint)");
    }
    modelSummary = parts.join(" | ") || `ML stack detected (${detectedFrameworks.join(", ")})`;
  }

  // Codebase Purity / Hygiene Checks
  const purityChecks: PurityCheck[] = [];
  let score = 100;

  const hasGitignore = existsSync(join(rootDir, ".gitignore"));
  if (hasGitignore) {
    const gi = await readFile(join(rootDir, ".gitignore"), "utf-8").catch(() => "");
    const ignoresEnv = /\.env\b/.test(gi);
    purityChecks.push({
      id: "gitignore",
      status: ignoresEnv ? "pass" : "warn",
      message: ignoresEnv
        ? ".gitignore present and protects .env secrets."
        : ".gitignore exists, but consider adding `.env` to protect API keys.",
    });
    if (!ignoresEnv) score -= 10;
  } else {
    purityChecks.push({
      id: "gitignore",
      status: "warn",
      message: "Missing .gitignore file.",
    });
    score -= 15;
  }

  if (secretHits.length === 0) {
    purityChecks.push({
      id: "hardcoded_secrets",
      status: "pass",
      message: "No hardcoded API keys/tokens detected in source code.",
    });
  } else {
    purityChecks.push({
      id: "hardcoded_secrets",
      status: "fail",
      message: `Potential hardcoded secret(s): ${secretHits.slice(0, 3).join("; ")}`,
    });
    score -= 35;
  }

  const hasDeps =
    existsSync(join(rootDir, "requirements.txt")) ||
    existsSync(join(rootDir, "pyproject.toml")) ||
    existsSync(join(rootDir, "package.json"));
  purityChecks.push({
    id: "dependencies_manifest",
    status: hasDeps ? "pass" : "warn",
    message: hasDeps
      ? "Dependency manifest found (requirements.txt / pyproject.toml / package.json)."
      : "No dependency manifest (requirements.txt / package.json) found.",
  });
  if (!hasDeps) score -= 10;

  const hasReadme =
    existsSync(join(rootDir, "README.md")) || existsSync(join(rootDir, "readme.md"));
  purityChecks.push({
    id: "documentation",
    status: hasReadme ? "pass" : "warn",
    message: hasReadme ? "README.md documentation found." : "Missing README.md.",
  });
  if (!hasReadme) score -= 10;

  purityChecks.push({
    id: "automated_tests",
    status: hasTests ? "pass" : "warn",
    message: hasTests
      ? "Automated test files detected."
      : "No automated test files detected (recommended for ML/AI reliability).",
  });
  if (!hasTests) score -= 15;

  if (largeFiles.length > 0) {
    purityChecks.push({
      id: "large_files",
      status: "warn",
      message: `Large binary/data files (>10MB): ${largeFiles.slice(0, 3).join(", ")}`,
    });
    score -= 10;
  }

  return {
    rootDir,
    projectKind,
    datasets,
    modelFiles,
    detectedFrameworks,
    detectedModelNames,
    detectedRoutes,
    hasPredictiveModel,
    modelSummary,
    purityScore: Math.max(0, score),
    purityChecks,
  };
}

/** Prints a concise terminal X-Ray summary of the scanned codebase. */
export function printProjectScan(scan: ProjectScanResult): void {
  console.log("\n=== MBS Project X-Ray ===");
  console.log(`  Project Type : ${scan.projectKind}`);
  console.log(
    `  Frameworks   : ${scan.detectedFrameworks.length > 0 ? scan.detectedFrameworks.join(", ") : "None detected"}`
  );
  console.log(`  Model Status : ${scan.modelSummary}`);
  if (scan.detectedRoutes.length > 0) {
    console.log(`  API Routes   : ${scan.detectedRoutes.slice(0, 8).join(", ")}`);
  }
  console.log(
    `  Datasets     : ${scan.datasets.length > 0 ? scan.datasets.map((d) => d.path).join(", ") : "None found"}`
  );
  console.log(`  Code Purity  : ${scan.purityScore}/100`);
  for (const check of scan.purityChecks) {
    console.log(`    - [${check.status.toUpperCase()}] ${check.id}: ${check.message}`);
  }
}
