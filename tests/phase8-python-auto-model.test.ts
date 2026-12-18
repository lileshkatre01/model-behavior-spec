import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findPythonExecutable,
  inspectPythonModels,
  pythonModelAdapter,
  runCli,
} from "../src/index.js";

describe("Phase 8: Zero-URL Python .pkl Auto-Inspector & ModelAdapter", () => {
  it("inspects a pickled Python model, evaluates accuracy, and runs ModelContract with CSV", async () => {
    const pythonExe = await findPythonExecutable();
    const dir = await mkdtemp(join(tmpdir(), "mbs-p8-csv-"));

    try {
      const hasSklearn =
        spawnSync(pythonExe, ["-c", "import sklearn; print('ok')"], {
          encoding: "utf-8",
        }).stdout.trim() === "ok";

      await writeFile(
        join(dir, "heart.csv"),
        [
          "age,chol,target",
          "30,180,0",
          "35,190,0",
          "55,260,1",
          "62,290,1",
          "40,200,0",
          "60,280,1",
        ].join("\n"),
        "utf-8"
      );

      if (hasSklearn) {
        const trainCode = `
import pickle
from sklearn.neighbors import KNeighborsClassifier
X = [[30, 180], [35, 190], [55, 260], [62, 290], [40, 200], [60, 280]]
y = [0, 0, 1, 1, 0, 1]
clf = KNeighborsClassifier(n_neighbors=3)
clf.fit(X, y)
with open("knn_test.pkl", "wb") as f:
    pickle.dump(clf, f)
`;
        const res = spawnSync(pythonExe, ["-c", trainCode], {
          cwd: dir,
          encoding: "utf-8",
        });
        expect(res.status).toBe(0);

        const inspection = await inspectPythonModels({
          rootDir: dir,
          modelPaths: ["knn_test.pkl"],
          rows: [
            { age: 30, chol: 180, target: 0 },
            { age: 35, chol: 190, target: 0 },
            { age: 55, chol: 260, target: 1 },
            { age: 62, chol: 290, target: 1 },
          ],
          pythonExecutable: pythonExe,
        });

        expect(inspection.primaryModelPath).toContain("knn_test.pkl");
        expect(inspection.artifacts[0]?.className).toBe("KNeighborsClassifier");
        expect(inspection.metrics?.accuracy).toBe(1);

        const adapter = pythonModelAdapter({
          modelPath: inspection.primaryModelPath!,
          targetColumn: "target",
          pythonExecutable: pythonExe,
        });
        const probs = await adapter.predictProba!([
          { age: 30, chol: 180, target: 0 },
          { age: 62, chol: 290, target: 1 },
        ]);
        expect(probs).toHaveLength(2);
        expect(probs[1]! > probs[0]!).toBe(true);

        const origCwd = process.cwd();
        try {
          process.chdir(dir);
          const code = await runCli(["--no-artifacts", "--python", pythonExe]);
          expect(code).toBe(0);
        } finally {
          process.chdir(origCwd);
        }
      } else {
        await writeFile(join(dir, "bad.pkl"), "not-a-valid-pickle", "utf-8");
        const inspection = await inspectPythonModels({
          rootDir: dir,
          modelPaths: ["bad.pkl"],
          pythonExecutable: pythonExe,
        });
        expect(inspection.artifacts).toHaveLength(1);
        expect(inspection.artifacts[0]?.loadError).toBeDefined();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("runs zero-CSV synthetic probe automatically when only a .pkl model exists", async () => {
    const pythonExe = await findPythonExecutable();
    const hasSklearn =
      spawnSync(pythonExe, ["-c", "import sklearn; print('ok')"], {
        encoding: "utf-8",
      }).stdout.trim() === "ok";
    if (!hasSklearn) return;

    const dir = await mkdtemp(join(tmpdir(), "mbs-p8-nocsv-"));
    try {
      const trainCode = `
import pickle
from sklearn.neighbors import KNeighborsClassifier
X = [[30, 180], [35, 190], [55, 260], [62, 290]]
y = [0, 0, 1, 1]
clf = KNeighborsClassifier(n_neighbors=3)
clf.fit(X, y)
with open("knn_only.pkl", "wb") as f:
    pickle.dump(clf, f)
`;
      const res = spawnSync(pythonExe, ["-c", trainCode], { cwd: dir, encoding: "utf-8" });
      expect(res.status).toBe(0);

      const origCwd = process.cwd();
      try {
        process.chdir(dir);
        const probeCode = await runCli(["--no-artifacts", "--python", pythonExe]);
        expect(probeCode).toBe(0);
      } finally {
        process.chdir(origCwd);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
