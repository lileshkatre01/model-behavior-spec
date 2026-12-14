import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderBoxTable, renderTerminalDashboard, runCli, scanProject } from "../src/index.js";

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
});
