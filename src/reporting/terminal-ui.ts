import type { PythonInspectionResult } from "../adapters/python-adapter.js";
import type { ModelContractReportData } from "../core/model-contract.js";
import type { DataContractReportData } from "../data/data-contract.js";
import type { DatasetProfile } from "../data/profiler.js";
import type { ReplayReportData } from "../failures/store.js";
import type { ProjectScanResult } from "../scanner/project-scanner.js";

export interface TerminalDashboardInput {
  readonly dataFile?: string;
  readonly projectScan?: ProjectScanResult;
  readonly pythonInspection?: PythonInspectionResult;
  readonly profile?: DatasetProfile;
  readonly dataReport?: DataContractReportData;
  readonly modelReport?: ModelContractReportData;
  readonly replayReport?: ReplayReportData;
  readonly savedArtifacts?: readonly string[];
}

const ANSI_REGEX = /\x1B\[[0-9;]*m/g;

function useColor(): boolean {
  if (process.env["NO_COLOR"] !== undefined) return false;
  return Boolean(process.stdout.isTTY);
}

function paint(text: string, code: string): string {
  return useColor() ? `\x1b[${code}m${text}\x1b[0m` : text;
}

function visibleLength(text: string): number {
  return text.replace(ANSI_REGEX, "").length;
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (visibleLength(clean) <= maxLen) return clean;
  if (maxLen <= 3) return clean.slice(0, Math.max(0, maxLen));
  return `${clean.slice(0, maxLen - 3)}...`;
}

function padRight(text: string, width: number): string {
  const len = visibleLength(text);
  return len >= width ? text : `${text}${" ".repeat(width - len)}`;
}

function formatStatusBadge(status: "pass" | "warn" | "fail" | "skip"): string {
  switch (status) {
    case "pass":
      return paint("PASS", "32;1");
    case "warn":
      return paint("WARN", "33;1");
    case "fail":
      return paint("FAIL", "31;1");
    case "skip":
      return paint("SKIP", "36;1");
  }
}

function getTerminalMaxWidth(): number {
  const cols = process.stdout.columns ?? 100;
  return Math.max(72, Math.min(cols - 2, 112));
}

function distributeWidths(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  maxTotalWidth: number
): number[] {
  const colCount = headers.length;
  // Overhead per table row: "│ " + (colCount - 1) * " │ " + " │" = 3*colCount + 1
  const overhead = 3 * colCount + 1;
  const available = Math.max(colCount * 8, maxTotalWidth - overhead);

  const natural = headers.map((h, i) => {
    let maxW = visibleLength(h);
    for (const row of rows) {
      const len = visibleLength(row[i] ?? "");
      if (len > maxW) maxW = len;
    }
    return Math.max(maxW, 4);
  });

  const sum = natural.reduce((a, b) => a + b, 0);
  if (sum <= available) return natural;

  // Shrink widest columns proportionally while preserving narrow status/number columns
  const widths = [...natural];
  let excess = sum - available;
  while (excess > 0) {
    let widestIdx = 0;
    for (let i = 1; i < widths.length; i++) {
      if ((widths[i] ?? 0) > (widths[widestIdx] ?? 0)) widestIdx = i;
    }
    if ((widths[widestIdx] ?? 0) <= 10) break;
    widths[widestIdx] = (widths[widestIdx] ?? 0) - 1;
    excess--;
  }
  return widths;
}

/** Renders a clean Unicode box table with auto-fitted column widths. */
export function renderBoxTable(options: {
  title?: string;
  headers: readonly string[];
  rows: readonly (readonly string[])[];
}): string {
  const { title, headers, rows } = options;
  const widths = distributeWidths(headers, rows, getTerminalMaxWidth());

  const makeRule = (left: string, mid: string, right: string): string =>
    `${left}${widths.map((w) => "─".repeat(w + 2)).join(mid)}${right}`;

  const formatRow = (cells: readonly string[]): string =>
    `│ ${cells
      .map((cell, i) => {
        const w = widths[i] ?? 10;
        const hasAnsi = ANSI_REGEX.test(cell);
        const fitted = hasAnsi ? cell : truncateText(cell, w);
        return padRight(fitted, w);
      })
      .join(" │ ")} │`;

  const lines: string[] = [];
  if (title) {
    lines.push(paint(title, "1;36"));
  }
  lines.push(makeRule("┌", "┬", "┐"));
  lines.push(formatRow(headers));
  lines.push(makeRule("├", "┼", "┤"));
  for (const row of rows) {
    lines.push(formatRow(row));
  }
  lines.push(makeRule("└", "┴", "┘"));
  return lines.join("\n");
}

/** Renders a key-value summary box. */
export function renderKeyValueBox(
  title: string,
  entries: ReadonlyArray<readonly [string, string]>
): string {
  const maxWidth = getTerminalMaxWidth();
  const keyWidth = Math.max(...entries.map(([k]) => visibleLength(k)), 10);
  const valWidth = Math.max(24, maxWidth - keyWidth - 7);
  const innerWidth = keyWidth + valWidth + 3;

  const top = `┌─ ${paint(title, "1;36")} ${"─".repeat(Math.max(1, innerWidth - visibleLength(title) - 1))}┐`;
  const bottom = `└${"─".repeat(innerWidth + 2)}┘`;

  const body = entries.map(([k, v]) => {
    const fittedVal = ANSI_REGEX.test(v) ? v : truncateText(v, valWidth);
    return `│ ${padRight(paint(k, "1"), keyWidth)} : ${padRight(fittedVal, valWidth)} │`;
  });

  return [top, ...body, bottom].join("\n");
}

/** Renders the complete unified terminal report in clean Unicode boxes. */
export function renderTerminalDashboard(input: TerminalDashboardInput): string {
  const {
    dataFile,
    projectScan,
    pythonInspection,
    profile,
    dataReport,
    modelReport,
    replayReport,
    savedArtifacts = [],
  } = input;

  const sections: string[] = [];
  const purityFailed = projectScan?.purityChecks.some((c) => c.status === "fail") ?? false;
  const overallPass =
    !purityFailed &&
    (dataReport?.passed ?? true) &&
    (modelReport?.passed ?? true) &&
    (replayReport?.passed ?? true);

  // 1. Executive Header + Project X-Ray Box
  const summaryRows: Array<[string, string]> = [
    ["Overall", formatStatusBadge(overallPass ? "pass" : "fail")],
  ];
  if (projectScan) {
    summaryRows.push(
      ["Project Type", projectScan.projectKind],
      [
        "Frameworks",
        projectScan.detectedFrameworks.length > 0
          ? projectScan.detectedFrameworks.join(", ")
          : "None detected",
      ],
      ["Model Status", projectScan.modelSummary],
      [
        "Datasets",
        projectScan.datasets.length > 0
          ? projectScan.datasets.map((d) => d.path).join(", ")
          : "None found",
      ],
      ["Code Purity", `${projectScan.purityScore}/100`]
    );
    if (projectScan.detectedRoutes.length > 0) {
      summaryRows.push(["API Routes", projectScan.detectedRoutes.slice(0, 8).join(", ")]);
    }
  }
  if (dataFile) {
    summaryRows.push(["Active Data", dataFile]);
  }
  sections.push(renderKeyValueBox("MODEL-BEHAVIOR-SPEC (mbs) • TERMINAL REPORT", summaryRows));

  // 2. Codebase Purity Table
  if (projectScan && projectScan.purityChecks.length > 0) {
    sections.push(
      renderBoxTable({
        title: "Codebase Purity Audit",
        headers: ["Check", "Status", "Details"],
        rows: projectScan.purityChecks.map((c) => [
          c.id,
          formatStatusBadge(c.status),
          c.message,
        ]),
      })
    );
  }

  // 2b. Python Model Intelligence & Evaluation Metrics Box
  if (pythonInspection && pythonInspection.artifacts.length > 0) {
    const primary = pythonInspection.artifacts.find((a) => a.role === "estimator");
    const modelInfoRows: Array<[string, string]> = [];

    if (primary) {
      const paramStr = Object.entries(primary.params)
        .slice(0, 6)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(", ");
      modelInfoRows.push(
        ["Model File", pythonInspection.primaryModelPath?.split(/[\\/]/).pop() ?? primary.path],
        ["Algorithm", `${primary.className} (${primary.module})`],
        ["Hyperparams", paramStr || "Default parameters"],
        [
          "Preprocessors",
          [
            pythonInspection.scalerPath?.split(/[\\/]/).pop(),
            pythonInspection.columnsPath?.split(/[\\/]/).pop(),
          ]
            .filter(Boolean)
            .join(", ") || "None (direct input)",
        ]
      );
      if (primary.expectedFeatures.length > 0) {
        modelInfoRows.push([
          "Model Features",
          `${primary.expectedFeatures.length} cols (${primary.expectedFeatures.slice(0, 6).join(", ")}${primary.expectedFeatures.length > 6 ? ", ..." : ""})`,
        ]);
      }
    }

    if (pythonInspection.metrics) {
      const m = pythonInspection.metrics;
      if (m.taskType === "classification") {
        const parts = [`Accuracy=${((m.accuracy ?? 0) * 100).toFixed(2)}%`];
        if (m.f1 !== undefined) parts.push(`F1=${m.f1}`);
        if (m.precision !== undefined) parts.push(`Precision=${m.precision}`);
        if (m.recall !== undefined) parts.push(`Recall=${m.recall}`);
        modelInfoRows.push(
          ["Task / Target", `Classification -> "${m.targetColumn}" (${m.evaluatedRows} rows)`],
          ["Metrics", parts.join(" | ")]
        );
      } else {
        modelInfoRows.push(
          ["Task / Target", `Regression -> "${m.targetColumn}" (${m.evaluatedRows} rows)`],
          ["Metrics", `R2=${m.r2} | RMSE=${m.rmse} | MAE=${m.mae}`]
        );
      }
    }

    for (const art of pythonInspection.artifacts.filter((a) => a.loadError)) {
      modelInfoRows.push(["Load Warning", `${art.path.split(/[\\/]/).pop()}: ${art.loadError}`]);
    }
    for (const diag of pythonInspection.diagnostics) {
      modelInfoRows.push(["Diagnostic", diag]);
    }

    if (modelInfoRows.length > 0) {
      sections.push(renderKeyValueBox("Model Intelligence & Metrics", modelInfoRows));
    }
  }

  // 3. Dataset Column Health Table
  if (profile) {
    sections.push(
      renderBoxTable({
        title: `Dataset Profile (${profile.totalRows} rows × ${profile.totalColumns} cols)`,
        headers: ["Column", "Type", "Unique", "Missing", "Range / Samples"],
        rows: profile.columns.map((c) => {
          const range =
            c.min !== undefined && c.max !== undefined
              ? `${c.min}..${c.max} (mean ${c.mean})`
              : c.sampleValues.join(", ");
          return [
            c.column,
            c.type,
            String(c.uniqueCount),
            `${c.missingCount} (${(c.missingRate * 100).toFixed(1)}%)`,
            range,
          ];
        }),
      })
    );

    if (profile.duplicateIdColumns.length > 0 || profile.topCorrelations.length > 0) {
      const insightRows: Array<[string, string]> = [];
      for (const dup of profile.duplicateIdColumns) {
        insightRows.push([
          `Duplicate ${dup.column}`,
          `${dup.duplicateCount} repeated value(s)`,
        ]);
      }
      for (const t of profile.topCorrelations) {
        insightRows.push([
          `Trend ${t.x} -> ${t.y}`,
          `Spearman rho=${t.spearmanCorrelation} (${t.direction})`,
        ]);
      }
      sections.push(renderKeyValueBox("Dataset Insights", insightRows));
    }
  }

  // 4. DataContract Validation Table
  if (dataReport) {
    sections.push(
      renderBoxTable({
        title: `DataContract Checks (pass=${dataReport.summary.passCount}, warn=${dataReport.summary.warnCount}, fail=${dataReport.summary.failCount})`,
        headers: ["Check ID", "Kind", "Status", "Message"],
        rows: dataReport.checks.map((c) => [
          c.id,
          c.kind,
          formatStatusBadge(c.status),
          c.message,
        ]),
      })
    );

    if (dataReport.rowIssues.length > 0) {
      sections.push(
        renderBoxTable({
          title: `Sample Row Issues (${dataReport.rowIssues.length} total)`,
          headers: ["Row", "Feature", "Reason"],
          rows: dataReport.rowIssues
            .slice(0, 8)
            .map((i) => [String(i.rowIndex), i.feature, i.reason]),
        })
      );
    }
  }

  // 5. ModelContract Table (or crisp SKIPPED box)
  if (modelReport) {
    sections.push(
      renderBoxTable({
        title: `ModelContract (${modelReport.modelName} • ${modelReport.sampledRows} sampled)`,
        headers: ["Rule ID", "Type", "Feature", "Status", "Pass/Warn/Fail"],
        rows: modelReport.rules.map((r) => [
          r.ruleId,
          r.ruleType,
          r.feature,
          formatStatusBadge(r.status),
          `${r.passCount} / ${r.warnCount} / ${r.failCount}`,
        ]),
      })
    );

    if (modelReport.failures.length > 0) {
      sections.push(
        renderBoxTable({
          title: `Model Failure Examples (${modelReport.failures.length} total)`,
          headers: ["Rule ID", "Row", "Output Change", "Reason"],
          rows: modelReport.failures.slice(0, 8).map((f) => [
            f.ruleId,
            String(f.rowIndex),
            `${Number(f.originalOutput.toFixed(4))} -> ${Number(f.modifiedOutput.toFixed(4))}`,
            f.reason,
          ]),
        })
      );
    }
  } else if (projectScan) {
    const reason =
      pythonInspection?.diagnostics[0] ??
      projectScan.modelSummary;
    sections.push(
      renderKeyValueBox("ModelContract", [
        ["Status", formatStatusBadge("skip")],
        ["Reason", reason],
      ])
    );
  }

  // 6. Replay Summary Box
  if (replayReport) {
    sections.push(
      renderKeyValueBox(`Regression Replay (${replayReport.modelName})`, [
        ["Status", formatStatusBadge(replayReport.passed ? "pass" : "fail")],
        ["Replayed", String(replayReport.totalReplayed)],
        ["Resolved", String(replayReport.resolvedCount)],
        ["Still Failing", String(replayReport.stillFailingCount)],
      ])
    );
  }

  if (savedArtifacts.length > 0) {
    sections.push(paint(`Saved artifacts: ${savedArtifacts.join(" | ")}`, "2"));
  }

  return `\n${sections.join("\n\n")}\n`;
}
