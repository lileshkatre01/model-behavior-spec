import { describe, expect, it } from "vitest";
import { ModelContract, functionAdapter } from "../src/index.js";

describe("Phase 3: ModelContract Behavioral Rules", () => {
  const schema = {
    debt: { type: "number" as const, min: 0, max: 100000 },
    income: { type: "number" as const, min: 10000, max: 500000 },
    user_id: { type: "string" as const },
  };

  const sampleRows = [
    { debt: 10000, income: 60000, user_id: "U-101" },
    { debt: 30000, income: 80000, user_id: "U-102" },
    { debt: 50000, income: 120000, user_id: "U-103" },
  ];

  // Good synthetic model: higher debt -> higher risk, higher income -> lower risk, ignores user_id
  const goodModel = functionAdapter({
    name: "good-loan-risk",
    predictOne: (row) => {
      const debt = Number(row["debt"]);
      const income = Number(row["income"]);
      return Math.min(1, Math.max(0, 0.2 + debt / 150000 - income / 1000000));
    },
  });

  it("passes a synthetic model obeying monotonicity, invariance, boundary, and counterfactual rules", async () => {
    const contract = new ModelContract({ model: goodModel, features: schema, seed: 42 })
      .addMonotonicity({ feature: "debt", direction: "increasing", tolerance: 0.001 })
      .addMonotonicity({ feature: "income", direction: "decreasing", tolerance: 0.001 })
      .addInvariance({ feature: "user_id", tolerance: 0.0001 })
      .addBoundary({ feature: "debt", values: [0, 100000], outputMin: 0, outputMax: 1 })
      .addCounterfactual({ feature: "debt", delta: 15000, minChange: 0.05 });

    const report = await contract.test(sampleRows);
    expect(report.passed).toBe(true);
    expect(report.failedCount).toBe(0);
    expect(report.data.summary.passedRules).toBe(5);
  });

  it("catches deliberately violating monotonicity and user_id leakage", async () => {
    const flawedModel = functionAdapter({
      name: "flawed-loan-risk",
      predictOne: (row) => {
        const debt = Number(row["debt"]);
        const idLeak = String(row["user_id"]).includes("alt") ? 0.35 : 0;
        // Bug: risk decreases as debt increases!
        return 0.9 - debt / 120000 + idLeak;
      },
    });

    const contract = new ModelContract({ model: flawedModel, features: schema, seed: 42 })
      .addMonotonicity({ feature: "debt", direction: "increasing", tolerance: 0.01 })
      .addInvariance({ feature: "user_id", tolerance: 0.001 });

    const report = await contract.test(sampleRows);
    expect(report.passed).toBe(false);
    expect(report.data.summary.failedRules).toBe(2);
    expect(report.failedCount).toBeGreaterThanOrEqual(6);
    expect(report.data.failures[0]?.originalInput).toBeDefined();
    expect(report.data.failures[0]?.modifiedInput).toBeDefined();
  });

  it("respects conditional applicability filters and tolerances/warnings", async () => {
    const noisyModel = functionAdapter({
      name: "noisy-sensor",
      predictOne: (row) => {
        const temp = Number(row["debt"]);
        const vib = Number(row["income"]);
        // Violates monotonicity ONLY when income (acting as vibration proxy) > 90000
        return vib > 90000 ? 0.8 - temp * 0.00001 : 0.1 + temp * 0.00001 - 0.005;
      },
    });

    const contract = new ModelContract({ model: noisyModel, features: schema, seed: 7 })
      .addMonotonicity({
        feature: "debt",
        direction: "increasing",
        tolerance: 0.02,
        conditions: { income: { max: 85000 } },
      });

    const report = await contract.test(sampleRows);
    expect(report.passed).toBe(true);
    // Only 2 of 3 rows meet income <= 85000
    expect(report.data.rules[0]?.evaluatedCount).toBe(2);
  });

  it("catches boundary crashes/NaNs and ensures deterministic seed reproducibility", async () => {
    const edgeCrashModel = functionAdapter({
      name: "edge-crash",
      predictOne: (row) => {
        if (Number(row["debt"]) === 0) {
          throw new Error("Division by zero!");
        }
        return Number(row["debt"]) * 0.00001;
      },
    });

    const contract = new ModelContract({
      model: edgeCrashModel,
      features: schema,
      seed: 123,
      maxSamples: 2,
    }).addBoundary({ feature: "debt", values: [0, 100000] });

    const reportA = await contract.test(sampleRows);
    const reportB = await contract.test(sampleRows);

    expect(reportA.passed).toBe(false);
    expect(reportA.data.sampledRows).toBe(2);
    expect(reportA.data.failures).toEqual(reportB.data.failures);
  });
});
