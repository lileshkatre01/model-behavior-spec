import type {
  DataRow,
  FeatureSchema,
  FeatureSpec,
  RowValidationResult,
  ValidationIssue,
} from "../types.js";

/**
 * Validates that a FeatureSchema is non-empty and internally consistent
 * (e.g., min <= max and allowed lists are non-empty).
 */
export function validateFeatureSchema(schema: FeatureSchema): void {
  const entries = Object.entries(schema);
  if (entries.length === 0) {
    throw new Error("FeatureSchema must define at least one feature.");
  }

  for (const [name, spec] of entries) {
    validateSingleFeatureSpec(name, spec);
  }
}

function validateSingleFeatureSpec(name: string, spec: FeatureSpec): void {
  if (spec.min !== undefined && !Number.isFinite(spec.min)) {
    throw new Error(`Feature "${name}" has non-finite min: ${String(spec.min)}`);
  }
  if (spec.max !== undefined && !Number.isFinite(spec.max)) {
    throw new Error(`Feature "${name}" has non-finite max: ${String(spec.max)}`);
  }
  if (spec.min !== undefined && spec.max !== undefined && spec.min > spec.max) {
    throw new Error(
      `Feature "${name}" has min (${spec.min}) greater than max (${spec.max}).`
    );
  }
  if (spec.type !== "number" && (spec.min !== undefined || spec.max !== undefined)) {
    throw new Error(
      `Feature "${name}" of type "${spec.type}" cannot define numeric min/max bounds.`
    );
  }
  if (spec.allowed !== undefined && spec.allowed.length === 0) {
    throw new Error(`Feature "${name}" has an empty "allowed" array.`);
  }
}

function isMissing(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "number" && Number.isNaN(value));
}

function validateCell(
  rowIndex: number,
  feature: string,
  value: unknown,
  spec: FeatureSpec
): ValidationIssue | null {
  if (isMissing(value)) {
    if (spec.nullable === true) {
      return null;
    }
    return {
      rowIndex,
      feature,
      value,
      reason: `Missing or null value for non-nullable feature "${feature}".`,
    };
  }

  if (spec.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return {
        rowIndex,
        feature,
        value,
        reason: `Expected finite number for "${feature}", got ${typeof value} (${String(value)}).`,
      };
    }
    if (spec.min !== undefined && value < spec.min) {
      return {
        rowIndex,
        feature,
        value,
        reason: `Value ${value} is below minimum ${spec.min} for "${feature}".`,
      };
    }
    if (spec.max !== undefined && value > spec.max) {
      return {
        rowIndex,
        feature,
        value,
        reason: `Value ${value} exceeds maximum ${spec.max} for "${feature}".`,
      };
    }
  } else if (typeof value !== spec.type) {
    return {
      rowIndex,
      feature,
      value,
      reason: `Expected ${spec.type} for "${feature}", got ${typeof value}.`,
    };
  }

  if (spec.allowed !== undefined && !spec.allowed.includes(value as string | number | boolean)) {
    return {
      rowIndex,
      feature,
      value,
      reason: `Value "${String(value)}" is not in allowed set [${spec.allowed.join(", ")}].`,
    };
  }

  return null;
}

/**
 * Validates all rows against a declared FeatureSchema and returns structured issues.
 */
export function validateRows(
  rows: readonly DataRow[],
  schema: FeatureSchema
): RowValidationResult {
  validateFeatureSchema(schema);

  if (rows.length === 0) {
    throw new Error("Input dataset must contain at least one row.");
  }

  const issues: ValidationIssue[] = [];
  const features = Object.entries(schema);

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex] as DataRow;
    for (const [feature, spec] of features) {
      const issue = validateCell(rowIndex, feature, row[feature], spec);
      if (issue !== null) {
        issues.push(issue);
      }
    }
  }

  return {
    valid: issues.length === 0,
    checkedRows: rows.length,
    issues,
  };
}
