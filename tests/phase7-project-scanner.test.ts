import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseMonotonicShorthand,
  profileDataset,
  renderBoxTable,
  renderTerminalDashboard,
  renderUnifiedReportHTML,
  runCli,
  scanProject,
} from "../src/index.js";

describe("Phase 7: Zero-Config Project X-Ray & Codebase Purity", () => {
  it("detects no-model codebase and reports purity checks cleanly", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mbs-p7-nomodel-"));
    try {
      await writeFile(join(dir, "app.py"), "print('hello world')\n", "utf-8");

      const scan = await scanProject(dir);
      expect(scan.projectKind).toBe("general-codebase");
      expect(scan.hasPredictiveModel).toBe(false);
      expect(scan.modelSummary).toMatch(/No ML model found/i);
      expect(scan.purityScore).toBeLessThan(100);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("detects RAG/LLM chatbot stack, routes, models, and flags hardcoded secrets", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mbs-p7-rag-"));
    try {
      await writeFile(join(dir, ".gitignore"), ".env\nnode_modules/\n", "utf-8");
      await writeFile(join(dir, "README.md"), "# Bot\n", "utf-8");
      await writeFile(join(dir, "requirements.txt"), "fastapi\nfaiss-cpu\n", "utf-8");
      await mkdir(join(dir, "tests"), { recursive: true });
      await writeFile(join(dir, "tests", "test_bot.py"), "def test_ok(): assert True\n", "utf-8");
      await writeFile(
        join(dir, "main.py"),
        [
          "from fastapi import FastAPI",
          'GEMINI_MODEL = "gemini-2.5-flash"',
          'API_KEY = "AIzaSyDummyTestSecretKeyForUnitCheck1234567"',
          '@app.post("/chat")',
          "def chat(): pass",
        ].join("\n"),
        "utf-8"
      );

      const scan = await scanProject(dir);
      expect(scan.projectKind).toBe("rag-llm-chatbot");
      expect(scan.detectedFrameworks).toContain("FastAPI");
      expect(scan.detectedFrameworks).toContain("Google Gemini / GenAI");
      expect(scan.detectedModelNames).toContain("gemini-2.5-flash");
      expect(scan.detectedRoutes).toContain("/chat");
      expect(scan.purityChecks.find((c) => c.id === "hardcoded_secrets")?.status).toBe("fail");

      // Zero-arg CLI run should exit 1 when hardcoded secret fails purity
      const orig = process.cwd();
      try {
        process.chdir(dir);
        const code = await runCli([]);
        expect(code).toBe(1);
        expect(existsSync(join(dir, "mbs-artifacts", "report.html"))).toBe(true);
      } finally {
        process.chdir(orig);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("renders structured Unicode boxed tables for terminal display", () => {
    const table = renderBoxTable({
      title: "Sample Box",
      headers: ["Col", "Status"],
      rows: [["debt", "PASS"]],
    });
    expect(table).toContain("┌");
    expect(table).toContain("│ debt");
    expect(table).toContain("└");

    const dashboard = renderTerminalDashboard({
      dataFile: "eval.csv",
    });
    expect(dashboard).toContain("MODEL-BEHAVIOR-SPEC (mbs) • TERMINAL REPORT");
    expect(dashboard).toContain("eval.csv");
  });

  it("handles ID column detection, test-file detection, monotonic shorthands, and HTML metrics consistently", async () => {
    const profile = profileDataset([
      { userId: "U1", review_id: 1, humid: 60, paid: 100, valid: 1 },
      { userId: "U2", review_id: 2, humid: 60, paid: 100, valid: 1 },
    ]);
    expect(profile.likelyIdColumns).toEqual(["userId", "review_id"]);
    expect(profile.duplicateIdColumns).toEqual([]);

    expect(() => parseMonotonicShorthand("+")).toThrow(/Invalid monotonic/i);
    expect(() => parseMonotonicShorthand("-")).toThrow(/Invalid monotonic/i);
    expect(parseMonotonicShorthand("+debt")).toEqual({
      feature: "debt",
      direction: "increasing",
    });

    const dir = await mkdtemp(join(tmpdir(), "mbs-p7-refine-"));
    try {
      await writeFile(join(dir, "contest.py"), "x = 1\n", "utf-8");
      const scan = await scanProject(dir);
      expect(scan.purityChecks.find((c) => c.id === "automated_tests")?.status).toBe("warn");

      const html = renderUnifiedReportHTML({
        projectScan: scan,
        pythonInspection: {
          pythonExecutable: "python",
          primaryModelPath: "knn.pkl",
          artifacts: [
            {
              path: "knn.pkl",
              role: "estimator",
              className: "KNeighborsClassifier",
              module: "sklearn.neighbors",
              hasPredict: true,
              hasPredictProba: true,
              params: { n_neighbors: 5 },
              expectedFeatures: ["age"],
            },
          ],
          metrics: {
            taskType: "classification",
            targetColumn: "target",
            evaluatedRows: 50,
            accuracy: 0.92,
            f1: 0.91,
          },
          diagnostics: [],
        },
      });
      expect(html).toContain("Model Intelligence &amp; Metrics");
      expect(html).toContain("Accuracy=92.00%");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
