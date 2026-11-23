/**
 * Build the minimal, scrubbed data sent to an LLM for one CostOpportunity.
 *
 * SENT: resource type + short resource id, region, category, confidence, risk,
 * effort, lookback days, the deterministic economics (cost / saving / percent /
 * currency), the recommendation text and evidence *summaries*.
 * NEVER SENT: account ids or names, ARNs (role or resource), tags, owners,
 * raw evidence payloads, evidence links, ExternalIds, credentials or API keys.
 */

import { createHash } from "crypto";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";

export interface ExplainPayload {
  resource: { type: string; id: string; region: string };
  analysis: {
    category: string;
    confidencePercent: number;
    risk: string;
    effort: string;
    lookbackDays: number;
  };
  economics: {
    currency: string;
    currentMonthlyCost: number;
    estimatedMonthlySaving: number;
    estimatedAnnualSaving: number;
    savingPercent: number;
  };
  recommendation: { summary: string; reasoning: string; implementation?: string };
  evidence: string[];
  checkId: string;
}

const MAX_TEXT = 600;
const MAX_EVIDENCE = 5;

/** Redact identifiers / secrets that must never leave the account in a prompt. */
export function scrubText(input: string): string {
  return String(input ?? "")
    .replace(/arn:aws[a-z-]*:[^\s"',;)]+/gi, "[arn]")
    .replace(/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, "[aws-key]")
    .replace(/\b(sk|rk|pk)-[A-Za-z0-9_-]{8,}/g, "[key]")
    .replace(/\bexternal[\s_-]?id\b\s*[:=]?\s*\S+/gi, "[external-id]")
    .replace(/\b\d{12}\b/g, "[account]")
    .replace(/[A-Za-z0-9+/_-]{40,}={0,2}/g, "[redacted]")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .slice(0, MAX_TEXT);
}

function evidenceSummary(e: CostOpportunity["evidence"][number]): string {
  return typeof e === "string" ? e : (e?.summary ?? "");
}

/** Short resource id (never an ARN; ARN-like ids reduced to their last segment). */
export function safeResourceId(id: string): string {
  const raw = String(id ?? "");
  const tail = raw.startsWith("arn:") ? raw.slice(raw.lastIndexOf(":") + 1) : raw;
  return scrubText(tail).slice(0, 120);
}

export function buildExplainPayload(o: CostOpportunity): ExplainPayload {
  return {
    resource: {
      type: scrubText(o.resource.type).slice(0, 80),
      id: safeResourceId(o.resource.id),
      region: o.resource.region,
    },
    analysis: {
      category: o.analysis.category,
      confidencePercent: Math.round(o.analysis.confidence * 100),
      risk: o.analysis.risk,
      effort: o.analysis.effort,
      lookbackDays: o.analysis.lookbackDays,
    },
    economics: {
      currency: o.economics.currency,
      currentMonthlyCost: o.economics.currentMonthlyCost,
      estimatedMonthlySaving: o.economics.estimatedMonthlySaving,
      estimatedAnnualSaving: o.economics.estimatedAnnualSaving,
      savingPercent: o.economics.savingPercent,
    },
    recommendation: {
      summary: scrubText(o.recommendation.summary),
      reasoning: scrubText(o.recommendation.reasoning),
      ...(o.recommendation.implementation
        ? { implementation: scrubText(o.recommendation.implementation) }
        : {}),
    },
    evidence: (o.evidence ?? []).slice(0, MAX_EVIDENCE).map((e) => scrubText(evidenceSummary(e))).filter(Boolean),
    checkId: o.checkId,
  };
}

/** Stable hash of the payload: cache entries invalidate when the facts change. */
export function payloadFingerprint(p: ExplainPayload): string {
  return createHash("sha256").update(JSON.stringify(p)).digest("hex").slice(0, 16);
}

export const EXPLAIN_SYSTEM_PROMPT = [
  "You are Sightline, an AWS FinOps assistant. You EXPLAIN cost opportunities; you never calculate.",
  "All money figures were computed deterministically from billing data and are given to you in `economics`.",
  "Rules:",
  "- Do not invent, change, re-derive, round differently, or convert any monetary figure or currency.",
  "- Prefer explaining without numbers. If you mention money, copy a value from `economics` exactly, with its currency.",
  "- Do not invent resource names, accounts or metrics not present in the input.",
  "- Sightline is read-only: suggest actions for a human to take, never claim you performed them.",
  "Return ONE JSON object with exactly these keys:",
  '{"summary": string (<= 2 sentences), "whyWaste": string, "risks": string[] (1-4 items),',
  ' "verificationSteps": string[] (1-5 concrete checks a human should do before acting),',
  ' "nextAction": string (one suggested next step)}',
].join("\n");

export function buildExplainUserMessage(p: ExplainPayload): string {
  return `Explain this cost opportunity. Input (JSON):\n${JSON.stringify(p, null, 2)}`;
}
