import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { httpAdapter, runCli } from "../src/index.js";

describe("Phase 5: HTTP Adapter & Zero-Code CLI", () => {
  let server: Server;
  let baseUrl: string;
  let serverMode: "broken" | "fixed" = "broken";

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      if (req.method !== "POST" || req.url !== "/predict") {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }

      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf-8")) as {
        rows: Array<Record<string, unknown>>;
      };

      const predictions = body.rows.map((r) => {
        const debt = Number(r["debt"]);
        if (serverMode === "broken") {
          const leak = String(r["user_id"]).includes("alt") ? 0.3 : 0;
          return 0.9 - debt / 100000 + leak;
        }
        return Math.min(1, Math.max(0, 0.1 + debt / 150000));
      });

      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ predictions }));
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind mock HTTP server.");
    }
    baseUrl = `http://127.0.0.1:${addr.port}/predict`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("connects to an HTTP /predict endpoint and extracts predictions", async () => {
    serverMode = "fixed";
    const adapter = httpAdapter({
      url: baseUrl,
      outputKey: "predictions",
    });

    const preds = await adapter.predict([
      { debt: 15000, user_id: "U1" },
      { debt: 45000, user_id: "U2" },
    ]);

    expect(preds).toHaveLength(2);
    expect(preds[1]! > preds[0]!).toBe(true);
  });

  it("supports CLI init, check (fail on broken + save artifacts), and replay (pass on fixed)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mbs-p5-cli-"));
    try {
      const csvPath = join(dir, "eval.csv");
      const specPath = join(dir, "model-spec.json");
      const failuresPath = join(dir, "failed_cases.json");
      const htmlPath = join(dir, "report.html");

      await writeFile(
        csvPath,
        [
          "user_id,debt,income,experience,salary",
          "U-1,10000,50000,1,35000",
          "U-2,30000,70000,3,55000",
          "U-3,60000,110000,6,95000",
        ].join("\n"),
        "utf-8"
      );

      // 1. CLI init
      const initCode = await runCli(["init", "--data", csvPath, "--out", specPath]);
      expect(initCode).toBe(0);
      const specJson = JSON.parse(await readFile(specPath, "utf-8"));
      expect(specJson.features.debt.type).toBe("number");

      // 2. CLI check against broken model -> exits 1 and writes failures + HTML
      serverMode = "broken";
      const failCode = await runCli([
        "check",
        "--data",
        csvPath,
        "--spec",
        specPath,
        "--url",
        baseUrl,
        "--output-key",
        "predictions",
        "--monotonic",
        "+debt",
        "--invariant",
        "user_id",
        "--unique",
        "user_id",
        "--trend",
        "experience:salary:+",
        "--failures-out",
        failuresPath,
        "--html-out",
        htmlPath,
        "--json-out",
        join(dir, "report.json"),
      ]);
      expect(failCode).toBe(1);

      const html = await readFile(htmlPath, "utf-8");
      expect(html).toContain("Unified Data &amp; Model Behavior Report");
      expect(html).toContain("ModelContract Rules");

      // 3. CLI replay against broken model -> still fails (1)
      const replayBrokenCode = await runCli([
        "replay",
        "--failures",
        failuresPath,
        "--url",
        baseUrl,
        "--output-key",
        "predictions",
      ]);
      expect(replayBrokenCode).toBe(1);

      // 4. CLI replay against fixed model -> passes (0)!
      serverMode = "fixed";
      const replayFixedCode = await runCli([
        "replay",
        "--failures",
        failuresPath,
        "--url",
        baseUrl,
        "--output-key",
        "predictions",
      ]);
      expect(replayFixedCode).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
