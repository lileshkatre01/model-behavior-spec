import type { DataRow, ModelAdapter } from "../types.js";

export interface HttpAdapterOptions {
  readonly url: string;
  readonly name?: string;
  readonly headers?: Record<string, string>;
  /** Request timeout in milliseconds (default: 10000). */
  readonly timeoutMs?: number;
  /** Property key if response JSON is an object like { predictions: [...] } or array of objects. */
  readonly outputKey?: string;
  /** How rows are sent: { rows } (default) or raw array or single-row requests. */
  readonly payloadMode?: "rows-object" | "rows-array" | "single";
  /** Optional custom response parser. */
  readonly extractOutputs?: (json: unknown, expectedCount: number) => number[];
}

const COMMON_OUTPUT_KEYS = [
  "predictions",
  "prediction",
  "preds",
  "outputs",
  "output",
  "y_pred",
  "scores",
  "probabilities",
  "failure_probability",
];

function defaultExtractOutputs(
  json: unknown,
  expectedCount: number,
  outputKey: string | undefined
): number[] {
  let rawList: unknown = json;

  if (!Array.isArray(json) && json !== null && typeof json === "object") {
    const obj = json as Record<string, unknown>;
    const key =
      outputKey ?? COMMON_OUTPUT_KEYS.find((k) => k in obj && (Array.isArray(obj[k]) || (expectedCount === 1 && typeof obj[k] === "number")));
    if (key && key in obj) {
      rawList = obj[key];
    }
    if (expectedCount === 1 && !Array.isArray(rawList) && typeof rawList === "number") {
      rawList = [rawList];
    }
  }

  if (!Array.isArray(rawList)) {
    throw new Error(
      `HTTP adapter expected an array of predictions${outputKey ? ` under "${outputKey}"` : ""}, got ${typeof rawList}.`
    );
  }

  const values = rawList.map((item, idx) => {
    if (typeof item === "number") return item;
    if (outputKey && item !== null && typeof item === "object") {
      const val = (item as Record<string, unknown>)[outputKey];
      if (typeof val === "number") return val;
    }
    throw new Error(`Invalid prediction element at index ${idx}: ${String(item)}`);
  });

  if (values.length !== expectedCount) {
    throw new Error(
      `HTTP adapter received ${values.length} predictions, expected ${expectedCount}.`
    );
  }

  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) {
      throw new Error(`HTTP adapter received non-finite prediction at index ${i}.`);
    }
  }

  return values;
}

/**
 * Connects ModelContract or replayFailures() to any HTTP/REST ML inference endpoint
 * (such as a Python FastAPI, Flask, BentoML, or Node.js /predict microservice).
 */
export function httpAdapter(options: HttpAdapterOptions): ModelAdapter {
  const {
    url,
    name = `http(${url})`,
    headers = {},
    timeoutMs = 10_000,
    outputKey,
    payloadMode = "rows-object",
    extractOutputs,
  } = options;

  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error(`httpAdapter requires a valid http(s) URL, received: "${String(url)}".`);
  }

  const postJson = async (body: unknown): Promise<unknown> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} from ${url}: ${text.slice(0, 200)}`);
      }

      return await res.json();
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error(`HTTP request to ${url} timed out after ${timeoutMs}ms.`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  const predict = async (rows: readonly DataRow[]): Promise<number[]> => {
    if (rows.length === 0) return [];

    if (payloadMode === "single") {
      const out: number[] = [];
      for (const row of rows) {
        const json = await postJson(row);
        const vals = extractOutputs
          ? extractOutputs(json, 1)
          : defaultExtractOutputs(json, 1, outputKey);
        out.push(vals[0] as number);
      }
      return out;
    }

    const payload = payloadMode === "rows-array" ? rows : { rows };
    const json = await postJson(payload);
    return extractOutputs
      ? extractOutputs(json, rows.length)
      : defaultExtractOutputs(json, rows.length, outputKey);
  };

  return { name, predict };
}
