import {
  DataContract,
  ModelContract,
  functionAdapter,
  replayFailures,
} from "../dist/index.js";

const rows = [
  { applicant_id: "A-01", debt: 10000, income: 60000, experience: 2, salary: 42000 },
  { applicant_id: "A-02", debt: 25000, income: 85000, experience: 4, salary: 65000 },
  { applicant_id: "A-03", debt: 50000, income: 120000, experience: 7, salary: 98000 },
  { applicant_id: "A-04", debt: 75000, income: 160000, experience: 10, salary: 140000 },
];

const schema = {
  applicant_id: { type: "string" },
  debt: { type: "number", min: 0, max: 150000 },
  income: { type: "number", min: 10000, max: 500000 },
  experience: { type: "number", min: 0, max: 50 },
  salary: { type: "number", min: 0 },
};

// 1. Validate dataset quality & empirical trend
const dataReport = new DataContract({ features: schema })
  .expectUnique("applicant_id")
  .expectTrend({ x: "experience", y: "salary", direction: "increasing", minCorrelation: 0.5 })
  .validate(rows);

dataReport.printSummary();

// 2. Test broken model v1 (contains inverted debt behavior & applicant_id leakage)
const brokenModelV1 = functionAdapter({
  name: "loan-risk-v1-broken",
  predictOne: (r) => {
    const leak = String(r.applicant_id).includes("alt") ? 0.3 : 0;
    return 0.9 - Number(r.debt) / 120000 + leak;
  },
});

const contract = new ModelContract({ model: brokenModelV1, features: schema, seed: 42 })
  .addMonotonicity({
    feature: "debt",
    direction: "increasing",
    tolerance: 0.01,
    rationale: "Higher debt must not lower predicted default risk.",
  })
  .addInvariance({ feature: "applicant_id", tolerance: 0.001 });

const reportV1 = await contract.test(rows);
reportV1.printSummary();
await reportV1.saveFailures("./artifacts/demo_failed_cases.json");
await reportV1.exportHTML("./artifacts/demo_behavior_report.html");

// 3. Replay saved failures on fixed model v2
const fixedModelV2 = functionAdapter({
  name: "loan-risk-v2-fixed",
  predictOne: (r) =>
    Math.min(1, Math.max(0, 0.15 + Number(r.debt) / 160000 - Number(r.income) / 1000000)),
});

const replay = await replayFailures(fixedModelV2, "./artifacts/demo_failed_cases.json");
replay.printSummary();
