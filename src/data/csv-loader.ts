import { readFile } from "node:fs/promises";
import type { DataRow } from "../types.js";

export interface CsvParseOptions {
  /** Field delimiter character (default: ","). */
  readonly delimiter?: string;
  /** Automatically cast numeric, boolean, and null-like tokens (default: true). */
  readonly autoType?: boolean;
}

function splitCsvLines(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = "";
    } else if (ch === "\r" && next === "\n") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (inQuotes) {
    throw new Error("Malformed CSV: unclosed quote at end of input.");
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows.filter((r) => !(r.length === 1 && r[0]?.trim() === ""));
}

function castCell(raw: string, autoType: boolean): unknown {
  const trimmed = raw.trim();
  if (!autoType) return trimmed;
  if (trimmed === "" || trimmed.toLowerCase() === "null" || trimmed.toLowerCase() === "na") {
    return null;
  }
  if (trimmed.toLowerCase() === "nan") {
    return Number.NaN;
  }
  if (trimmed.toLowerCase() === "true") return true;
  if (trimmed.toLowerCase() === "false") return false;

  const num = Number(trimmed);
  if (Number.isFinite(num) && trimmed !== "") {
    return num;
  }
  return trimmed;
}

/**
 * Parses CSV text into typed tabular DataRow objects.
 */
export function parseCSV(text: string, options: CsvParseOptions = {}): DataRow[] {
  const delimiter = options.delimiter ?? ",";
  const autoType = options.autoType ?? true;

  const matrix = splitCsvLines(text.replace(/^\uFEFF/, ""), delimiter);
  if (matrix.length < 2) {
    throw new Error("CSV must contain a header row and at least one data row.");
  }

  const headers = (matrix[0] as string[]).map((h) => h.trim());
  if (headers.some((h) => h.length === 0)) {
    throw new Error("CSV header contains an empty column name.");
  }

  const records: DataRow[] = [];
  for (let i = 1; i < matrix.length; i++) {
    const cells = matrix[i] as string[];
    if (cells.length !== headers.length) {
      throw new Error(
        `CSV row ${i + 1} has ${cells.length} columns, expected ${headers.length}.`
      );
    }
    const row: DataRow = {};
    for (let c = 0; c < headers.length; c++) {
      row[headers[c] as string] = castCell(cells[c] as string, autoType);
    }
    records.push(row);
  }

  return records;
}

/**
 * Loads and parses a CSV file from disk into DataRow objects.
 */
export async function loadCSV(
  filePath: string,
  options: CsvParseOptions = {}
): Promise<DataRow[]> {
  const content = await readFile(filePath, "utf-8");
  return parseCSV(content, options);
}
