import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DataContract,
  ModelContract,
  functionAdapter,
  loadFailures,
  quickCheck,
  replayFailures,
} from "../src/index.js";

describe("Phase 4: Failure Store, Regression Replay, HTML Export & quickCheck", () => {
  const schema = {
    debt: { type: "number" as const, min: 0, max: 100000 },
    income: { type: "number" as const, min: 10000, max: 500000 },
    user_id: { type: "string" as const },
  };

  const rows = [
    { debt: 10000, income: 60000, user_id: "U-1" },
    { debt: 35000, income: 90000, user_id: "U-2" },
    { debt: 70000, income: 140000, user_id: "U-3" },
  ];

  const brokenModelV1 = functionAdapter({
    name: "loan-risk-v1-broken",
    predictOne: (row) => {
      const debt = Number(row["debt"]);
      const leak = String(row["user_id"]).includes("alt") ? 0.25 : 0;
      return 0.85 - debt / 120000 + leak;
    },
  });

  const fixedModelV2 = functionAdapter({
    name: "loan-risk-v2-fixed",
    predictOne: (row) => {
      const debt = Number(row["debt"]);
      const income = Number(row["income"]);
      return Math.min(1, Math.max(0, 0.2 + debt / 150000 - income / 1000000));
    },
  });

  it("saves failed_cases.json and replays failures against v1 (fail) and v2 (resolved)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mbs-p4-"));
    try {
      const failPath = join(dir, "failed_cases.json");
      const htmlPath = join(dir, "behavior_report.html");

      const contract = new ModelContract({ model: brokenModelV1, features: schema, seed: 42 })
        .addMonotonicity({ feature: "debt", direction: "increasing", tolerance: 0.01 })
        .addInvariance({ feature: "user_id", tolerance: 0.001 });

      const report = await contract.test(rows);
      expect(report.passed).toBe(false);

      await report.saveFailures(failPath);
      await report.exportHTML(htmlPath);

      const loaded = await loadFailures(failPath);
      expect(loaded.schemaVersion).toBe("1.0");
      expect(loaded.failureCount).toBe(report.failedCount);

      const replayOnBroken = await replayFailures(brokenModelV1, failPath);
      expect(replayOnBroken.passed).toBe(false);
      expect(replayOnBroken.stillFailing).toBe(loaded.failureCount);

      const replayOnFixed = await replayFailures(fixedModelV2, failPath);
      expect(replayOnFixed.passed).toBe(true);
      expect(replayOnFixed.stillFailing).toBe(0);
      expect(replayOnFixed.resolved).toBe(loaded.failureCount);

      const html = await readFile(htmlPath, "utf-8");
      expect(html).toContain("ModelBehaviorSpec Report");
      expect(html).toContain("loan-risk-v1-broken");
      expect(html).toContain("Failure Examples");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("escapes HTML safely in DataContract HTML export", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mbs-p4-data-"));
    try {
      const htmlPath = join(dir, "data_report.html");
      const dataContract = new DataContract({
        features: {
          tag: { type: "string", allowed: ["safe"] },
        },
      });
      const dataReport = dataContract.validate([{ tag: "<script>alert(1)</script>" }]);
      expect(dataReport.passed).toBe(false);

      await dataReport.exportHTML(htmlPath);
      const html = await readFile(htmlPath, "utf-8");
      expect(html).not.toContain("<script>alert(1)</script>");
      expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("supports 3-line quickCheck shorthand for notebooks and scripts", async () => {
    const report = await quickCheck(
      (batch) =>
        batch.map(
          (r) => 0.2 + Number(r["debt"]) / 150000 - Number(r["income"]) / 1000000
        ),
      rows,
      {
        monotonic: ["+debt", "-income"],
        invariant: ["user_id"],
        boundary: ["debt"],
        seed: 42,
      }
    );

    expect(report.passed).toBe(true);
    expect(report.data.summary.totalRules).toBe(4);

    await expect(
      quickCheck(fixedModelV2, rows, { monotonic: ["invalid_token"] })
    ).rejects.toThrow(/Invalid monotonic shorthand/i);
  });
});
