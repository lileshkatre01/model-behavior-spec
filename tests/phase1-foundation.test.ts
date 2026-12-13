import { describe, expect, it } from "vitest";
import {
  createSeededRng,
  functionAdapter,
  validateFeatureSchema,
  validateRows,
} from "../src/index.js";

describe("Phase 1: Seeded RNG", () => {
  it("produces identical sequences for the same seed", () => {
    const rngA = createSeededRng(42);
    const rngB = createSeededRng(42);

    const seqA = Array.from({ length: 5 }, () => rngA.next());
    const seqB = Array.from({ length: 5 }, () => rngB.next());

    expect(seqA).toEqual(seqB);
  });

  it("produces different sequences for different seeds", () => {
    const rngA = createSeededRng(42);
    const rngB = createSeededRng(99);

    expect(rngA.next()).not.toEqual(rngB.next());
  });
});

describe("Phase 1: Feature Schema & Row Validation", () => {
  const schema = {
    age: { type: "number" as const, min: 18, max: 100 },
    city: { type: "string" as const, allowed: ["Mumbai", "Delhi"] },
    active: { type: "boolean" as const, nullable: true },
  };

  it("rejects invalid schema definitions", () => {
    expect(() => validateFeatureSchema({})).toThrow(/at least one feature/i);
    expect(() =>
      validateFeatureSchema({ age: { type: "number", min: 50, max: 10 } })
    ).toThrow(/greater than max/i);
  });

  it("accepts valid rows", () => {
    const result = validateRows(
      [
        { age: 25, city: "Mumbai", active: true },
        { age: 40, city: "Delhi", active: null },
      ],
      schema
    );

    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
  });

  it("reports out-of-range, disallowed category, and missing non-nullable values", () => {
    const result = validateRows(
      [
        { age: 15, city: "Pune", active: false },
        { age: Number.NaN, city: "Delhi" },
      ],
      schema
    );

    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(3);
  });
});

describe("Phase 1: Function Adapter", () => {
  it("wraps sync and async predictors and validates numeric output", async () => {
    const model = functionAdapter({
      name: "linear-risk",
      predictOne: async (row) => Number(row["debt"]) * 0.001,
    });

    const preds = await model.predict([{ debt: 100 }, { debt: 500 }]);
    expect(preds).toEqual([0.1, 0.5]);
  });

  it("rejects non-finite model outputs clearly", async () => {
    const brokenModel = functionAdapter({
      predict: () => [0.5, Number.NaN],
    });

    await expect(brokenModel.predict([{ x: 1 }, { x: 2 }])).rejects.toThrow(
      /invalid prediction/i
    );
  });
});
