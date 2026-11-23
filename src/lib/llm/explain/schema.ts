/** Structured explanation returned by the LLM, validated before use. */

import { LlmError } from "../errors";

export interface Explanation {
  summary: string;
  whyWaste: string;
  risks: string[];
  verificationSteps: string[];
  nextAction: string;
}

const MAX_FIELD = 1200;
const MAX_ITEMS = 6;

export function extractJsonObject(text: string): unknown {
  let t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1];
  try {
    return JSON.parse(t);
  } catch {
    const start = t.indexOf("{");
    const end = t.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(t.slice(start, end + 1));
    throw new Error("no JSON object");
  }
}

function str(v: unknown, field: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(`missing ${field}`);
  return v.trim().slice(0, MAX_FIELD);
}

function strList(v: unknown, field: string): string[] {
  const arr = typeof v === "string" ? [v] : v;
  if (!Array.isArray(arr)) throw new Error(`missing ${field}`);
  const out = arr
    .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    .map((x) => x.trim().slice(0, MAX_FIELD))
    .slice(0, MAX_ITEMS);
  if (out.length === 0) throw new Error(`empty ${field}`);
  return out;
}

/** Parse + validate model output. Throws LlmError(invalid_response). */
export function parseExplanation(text: string): Explanation {
  try {
    const o = extractJsonObject(text) as Record<string, unknown>;
    if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("not an object");
    return {
      summary: str(o.summary, "summary"),
      whyWaste: str(o.whyWaste ?? o.why_waste ?? o.whyItsWaste, "whyWaste"),
      risks: strList(o.risks, "risks"),
      verificationSteps: strList(o.verificationSteps ?? o.verification_steps, "verificationSteps"),
      nextAction: str(o.nextAction ?? o.next_action ?? o.suggestedNextAction, "nextAction"),
    };
  } catch (err) {
    throw new LlmError(
      "invalid_response",
      `Model output was not a valid explanation (${err instanceof Error ? err.message : "parse error"})`
    );
  }
}
