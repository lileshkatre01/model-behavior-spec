import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { httpAdapter, profileDataset, runCli } from "../src/index.js";

describe("Phase 6: Dataset Profiler & One-Command mbs UX", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf-8")) as {
        rows: Array<Record<string, unknown>>;
      };

      // Return under `y_pred` (not `predictions`) to verify auto-detection without --output-key
      const y_pred = body.rows.map((r) => {
        const leak = String(r["review_id"]).includes("alt") ? 0.5 : 0;
        return 0.1 + Number(r["rating"]) * 0.15 + leak;
      });

      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ y_pred }));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind server");
    baseUrl = `http://127.0.0.1:${addr.port}/predict`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("profiles dataset health, duplicate IDs, and top correlations", () => {
    const profile = profileDataset([
      { review_id: "R1", rating: 1, helpful_votes: 2, comment: "bad" },
      { review_id: "R2", rating: 3, helpful_votes: 10, comment: "ok" },
      { review_id: "R2", rating: 5, helpful_votes: 25, comment: null },
    ]);

    expect(profile.totalRows).toBe(3);
    expect(profile.totalColumns).toBe(4);
    expect(profile.likelyIdColumns).toContain("review_id");
    expect(profile.duplicateIdColumns).toEqual([{ column: "review_id", duplicateCount: 1 }]);
    expect(profile.topCorrelations[0]?.x).toBe("rating");
    expect(profile.topCorrelations[0]?.y).toBe("helpful_votes");
    expect(profile.topCorrelations[0]?.spearmanCorrelation).toBe(1);
  });

  it("auto-detects HTTP output key without --output-key", async () => {
    const model = httpAdapter({ url: baseUrl });
    const preds = await model.predict([
      { review_id: "R1", rating: 2 },
      { review_id: "R2", rating: 4 },
    ]);
    expect(preds).toEqual([0.4, 0.7]);
  });

  it("runs full summary in one positional command and auto-saves mbs-artifacts", async () => {
    const origCwd = process.cwd();
    const dir = await mkdtemp(join(tmpdir(), "mbs-p6-"));

    try {
      process.chdir(dir);
      await writeFile(
        "reviews.csv",
        [
          "review_id,rating,helpful_votes,text",
          "R1,1,2,poor",
          "R2,3,10,average",
          "R3,5,25,great",
        ].join("\n"),
        "utf-8"
      );

      // One-command dataset check: `mbs ./reviews.csv`
      const dataOnlyCode = await runCli(["./reviews.csv"]);
      expect(dataOnlyCode).toBe(0);
      expect(existsSync(join(dir, "mbs-artifacts", "report.html"))).toBe(true);
      expect(existsSync(join(dir, "mbs-artifacts", "report.json"))).toBe(true);

      const html = await readFile(join(dir, "mbs-artifacts", "report.html"), "utf-8");
      expect(html).toContain("Dataset Column Health Profile");
      expect(html).toContain("helpful_votes");

      // One-command model + dataset check with zero rule flags: `mbs ./reviews.csv --url ...`
      const modelCode = await runCli(["./reviews.csv", "--url", baseUrl]);
      expect(modelCode).toBe(1); // auto-detected review_id invariance leakage!
      expect(existsSync(join(dir, "mbs-artifacts", "failed_cases.json"))).toBe(true);

      // Zero-arg run after `init`: `mbs init --data ./reviews.csv` then `mbs`
      await runCli(["init", "--data", "./reviews.csv"]);
      const zeroArgCode = await runCli([]);
      expect(zeroArgCode).toBe(0);
    } finally {
      process.chdir(origCwd);
      await rm(dir, { recursive: true, force: true });
    }
  });
});
