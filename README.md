# model-behavior-spec

[![npm version](https://img.shields.io/npm/v/model-behavior-spec.svg)](https://www.npmjs.com/package/model-behavior-spec)
[![CI](https://github.com/lileshkatre01/model-behavior-spec/actions/workflows/ci.yml/badge.svg)](https://github.com/lileshkatre01/model-behavior-spec/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

> **Test your data and ML models beyond accuracy.**

`model-behavior-spec` is a lightweight, zero-bloat TypeScript/npm library for validating **analytics datasets (`DataContract`)** and **trained AI/ML models (`ModelContract`)** against explicit domain expectations—with versioned failure replay and CI/CD gating.

---

## Why Use `model-behavior-spec`?

Standard metrics like accuracy, F1, or R² only measure aggregate performance on a static test split. They do **not** catch:
- **Inverted business logic** (e.g., predicted loan default risk *drops* when debt increases)
- **Feature leakage** (e.g., changing an irrelevant `user_id` flips the prediction)
- **Post-export or train-serve skew** (a Python-trained model behaves differently after ONNX/TF.js export or JS preprocessing)
- **Silent regressions** (a previously fixed behaviour bug returns in Model v2)
- **Dirty analytics data** (out-of-bounds values, missing-rate spikes, duplicate IDs, or broken empirical trends)

---

## Installation

```bash
npm install -D model-behavior-spec
```

Or install globally for zero-code CLI usage:

```bash
npm install -g model-behavior-spec
```

---

## 3 Ways to Use It

### 1. One-Command CLI (`mbs` / `model-behavior-spec`)

After installing (`npm i -D model-behavior-spec` or `npm i -g model-behavior-spec`), you get the short **`mbs`** command:

**Instant One-Command Full X-Ray & Summary (Zero Flags Required):**

```bash
# Run in ANY AI/ML/Data project folder:
# Auto-discovers datasets, detects ML models & frameworks (or reports "No ML model found"),
# audits codebase purity, profiles columns, and saves unified HTML/JSON reports!
npx mbs

# Open the unified browser dashboard automatically
npx mbs --open

# Or target a specific CSV / live HTTP model endpoint
npx mbs ./data/eval.csv --url http://localhost:8000/predict --open
```

**Manual / Specific Control (CI/CD & Custom Rules):**

```bash
npx mbs check \
  --data ./data/eval.csv \
  --url http://localhost:8000/predict \
  --monotonic "+debt,-income" \
  --invariant "user_id"

# Replay saved failures after deploying Model v2:
npx mbs replay --url http://localhost:8000/predict
```

*(Outputs are automatically saved to `./mbs-artifacts/` — `report.html`, `report.json`, and `failed_cases.json` — and exits with code `1` on failures for CI gating.)*

### 2. Quick 3-Line Helper (`quickCheck` & `quickDataCheck`)

```ts
import { quickCheck, quickDataCheck } from "model-behavior-spec";

// Dataset analytics check (no model required)
const dataReport = quickDataCheck(rows, {
  unique: ["applicant_id"],
  trends: [{ x: "experience", y: "salary", direction: "increasing" }],
});
dataReport.printSummary();

// ML model behavioral check (auto-infers schema bounds from rows)
const modelReport = await quickCheck(myPredictFn, rows, {
  monotonic: ["+debt", "-income"],
  invariant: ["applicant_id"],
  boundary: ["debt"],
});
modelReport.printSummary();
```

### 3. Full Production Contracts (`DataContract` + `ModelContract` + `httpAdapter`)

```ts
import {
  DataContract,
  ModelContract,
  httpAdapter,
  replayFailures,
} from "model-behavior-spec";

const model = httpAdapter({
  url: "http://localhost:8000/predict",
  outputKey: "failure_probability",
});

const contract = new ModelContract({
  model,
  features: {
    temperature: { type: "number", min: 0, max: 150 },
    vibration: { type: "number", min: 0, max: 10 },
    device_id: { type: "string" },
  },
  seed: 42,
  maxSamples: 200,
})
  .addMonotonicity({
    feature: "temperature",
    direction: "increasing",
    tolerance: 0.02,
    warnThreshold: 0.005,
    conditions: { vibration: { max: 5 } },
    rationale: "Higher temperature must not reduce predicted failure probability.",
  })
  .addInvariance({ feature: "device_id", tolerance: 0.0001 })
  .addBoundary({ feature: "temperature", values: [0, 150] });

const report = await contract.test(testRows);
report.printSummary();
await report.saveFailures("./artifacts/failed_cases.json");
await report.exportHTML("./artifacts/behavior_report.html");

// Regression check on Model v2
const replay = await replayFailures(modelV2, "./artifacts/failed_cases.json");
if (!replay.passed) process.exit(1);
```

---

## Run the Included Demo

```bash
npm run build
npm run demo
```

---

## Output Interface & Sample Reports

### 1. Console Output (`printSummary()` & `replayFailures()`)

```text
[DataContract] PASS — 4 rows checked | pass=3, warn=0, fail=0
  - [PASS] schema_and_bounds: All 4 rows match schema and bounds.
  - [PASS] unique:applicant_id: All non-null values in "applicant_id" are unique.
  - [PASS] trend:experience->salary: Observed increasing trend (experience -> salary) with Spearman rho = 1.0000.

[ModelContract:loan-risk-v1-broken] FAIL — 4 rows sampled | rules=2 (pass=0, warn=0, fail=2) | failures=8
  - [FAIL] monotonicity:debt:increasing (4 pairs: pass=0, warn=0, fail=4)
  - [FAIL] invariance:applicant_id (4 pairs: pass=0, warn=0, fail=4)
  Showing first 5 failure(s):
    * [monotonicity:debt:increasing] row 0: Monotonicity (increasing) violated on "debt": input 10000 -> 57661.81010752916, prediction 0.8166666666666667 -> 0.4194849157705903 (violation 0.3972 > tol 0.01).
    * [invariance:applicant_id] row 0: Invariance violated on "applicant_id": prediction changed by 0.3000 (> tol 0.001).

[Replay:loan-risk-v2-fixed] PASS — replayed=8 | resolved=8, stillFailing=0
```

### 2. Versioned Failure Store (`failed_cases.json`)

```json
{
  "schemaVersion": "1.0",
  "packageVersion": "0.1.0",
  "modelName": "loan-risk-v1-broken",
  "seed": 42,
  "failureCount": 8,
  "failures": [
    {
      "ruleId": "monotonicity:debt:increasing",
      "ruleType": "monotonicity",
      "rowIndex": 0,
      "feature": "debt",
      "originalInput": { "applicant_id": "A-01", "debt": 10000, "income": 60000 },
      "modifiedInput": { "applicant_id": "A-01", "debt": 57661.81, "income": 60000 },
      "originalOutput": 0.8167,
      "modifiedOutput": 0.4195,
      "observedDelta": -0.3972,
      "effectiveTolerance": 0.01,
      "reason": "Monotonicity (increasing) violated on \"debt\"...",
      "rationale": "Higher debt must not lower predicted default risk."
    }
  ]
}
```

### 3. Programmatic TypeScript Report Interfaces & HTML Export

- `DataContractReport.data` returns `{ schemaVersion, passed, checkedRows, summary: { passCount, warnCount, failCount }, checks, rowIssues }`.
- `ModelContractReport.data` returns `{ schemaVersion, modelName, seed, sampledRows, passed, summary: { totalRules, passedRules, warnedRules, failedRules, totalFailures }, rules, failures }`.
- `ReplayReport.data` returns `{ modelName, totalReplayed, resolvedCount, stillFailingCount, passed, results }`.
- `exportHTML(path)` writes a standalone browser report with **Overall Status / Sampled Rows / Rules Passed / Total Failures** cards, a **Rule Summary** table, and an escaped **Original vs Modified Input/Output** failure diff table.

---

## Important Limitations & Design Guardrail

- `model-behavior-spec` verifies **explicit rules supplied by the developer or domain owner**. It never invents universal business truth (e.g., higher income does not universally imply lower credit risk).
- Counterfactual checks inspect **controlled input perturbations**, not causal proof.
- Passing behavioural contracts does **not** certify legal fairness, bias-freedom, or deployment safety.

---

## License

MIT © Lilesh Katre
