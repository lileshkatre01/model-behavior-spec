import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DataContract,
  inferSchema,
  parseCSV,
  quickDataCheck,
} from "../src/index.js";

describe("Phase 2: CSV Loader", () => {
  it("parses quoted strings, numbers, booleans, and null tokens", () => {
    const csv = [
      'id,name,age,active,city',
      '1,"Katre, Lilesh",25,true,Mumbai',
      '2,"Asha",null,false,Delhi',
    ].join("\n");

    const rows = parseCSV(csv);
    expect(rows).toEqual([
      { id: 1, name: "Katre, Lilesh", age: 25, active: true, city: "Mumbai" },
      { id: 2, name: "Asha", age: null, active: false, city: "Delhi" },
    ]);
  });

  it("throws on malformed or header-only CSV", () => {
    expect(() => parseCSV("id,name")).toThrow(/at least one data row/i);
    expect(() => parseCSV('id,name\n1,"unclosed')).toThrow(/unclosed quote/i);
  });
});

describe("Phase 2: DataContract Validation & Empirical Trends", () => {
  const cleanRows = [
    { id: 1, experience: 1, salary: 30000, city: "Mumbai" },
    { id: 2, experience: 3, salary: 50000, city: "Delhi" },
    { id: 3, experience: 5, salary: 75000, city: "Mumbai" },
    { id: 4, experience: 8, salary: 110000, city: "Pune" },
  ];

  it("passes clean datasets with valid bounds, unique IDs, and increasing trend", () => {
    const contract = new DataContract({
      features: {
        id: { type: "number", min: 1 },
        experience: { type: "number", min: 0, max: 50 },
        salary: { type: "number", min: 0 },
        city: { type: "string", allowed: ["Mumbai", "Delhi", "Pune"] },
      },
    })
      .expectMaxMissingRate("salary", 0.05)
      .expectUnique("id")
      .expectTrend({ x: "experience", y: "salary", direction: "increasing", minCorrelation: 0.5 });

    const report = contract.validate(cleanRows);
    expect(report.passed).toBe(true);
    expect(report.data.summary.failCount).toBe(0);
    expect(report.data.summary.passCount).toBe(4);
  });

  it("catches duplicate IDs, missing-rate breaches, and reversed empirical trends", () => {
    const dirtyRows = [
      { id: 1, experience: 1, salary: 100000 },
      { id: 1, experience: 3, salary: 80000 },
      { id: 3, experience: 5, salary: null },
      { id: 4, experience: 8, salary: 20000 },
    ];

    const contract = new DataContract({
      features: {
        id: { type: "number", min: 1 },
        experience: { type: "number", min: 0 },
        salary: { type: "number", min: 0, nullable: true },
      },
    })
      .expectMaxMissingRate("salary", 0.1)
      .expectUnique("id")
      .expectTrend({ x: "experience", y: "salary", direction: "increasing", minCorrelation: 0.3 });

    const report = contract.validate(dirtyRows);
    expect(report.passed).toBe(false);
    expect(report.data.summary.failCount).toBe(3);
  });

  it("supports inferSchema, quickDataCheck, and JSON report export", async () => {
    const schema = inferSchema(cleanRows);
    expect(schema["experience"]).toEqual({ type: "number", min: 1, max: 8 });

    const quick = quickDataCheck(cleanRows, {
      unique: ["id"],
      trends: [{ x: "experience", y: "salary", direction: "increasing" }],
    });
    expect(quick.passed).toBe(true);

    const dir = await mkdtemp(join(tmpdir(), "mbs-p2-"));
    try {
      const outPath = join(dir, "data_report.json");
      await quick.exportJSON(outPath);
      const saved = JSON.parse(await readFile(outPath, "utf-8"));
      expect(saved.passed).toBe(true);
      expect(saved.checkedRows).toBe(4);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
