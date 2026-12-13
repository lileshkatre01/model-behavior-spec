# model-behavior-spec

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

### 1. Zero-Code CLI (Terminal / CI/CD / Notebooks)

Infer a portable `model-spec.json` directly from a CSV/JSON dataset:

```bash
npx model-behavior-spec init --data ./data/eval.csv --out ./model-spec.json
```

Run dataset + live HTTP inference checks in one command:

```bash
npx model-behavior-spec check \
  --data ./data/eval.csv \
  --url http://localhost:8000/predict \
  --output-key predictions \
  --monotonic "+debt,-income" \
  --invariant "user_id" \
  --failures-out ./artifacts/failed_cases.json \
  --html-out ./artifacts/report.html
```

Replay saved failures after deploying Model v2:

```bash
npx model-behavior-spec replay \
  --failures ./artifacts/failed_cases.json \
  --url http://localhost:8000/predict \
  --output-key predictions
```

*(Exits with code `1` on failures by default—ready for GitHub Actions / GitLab CI gating.)*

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

## Important Limitations & Design Guardrail

- `model-behavior-spec` verifies **explicit rules supplied by the developer or domain owner**. It never invents universal business truth (e.g., higher income does not universally imply lower credit risk).
- Counterfactual checks inspect **controlled input perturbations**, not causal proof.
- Passing behavioural contracts does **not** certify legal fairness, bias-freedom, or deployment safety.

---

## License

MIT © Lilesh Katre
