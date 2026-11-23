"use client";

import Link from "next/link";
import { IS_ENTERPRISE_BUILD } from "@/app/_components/plugins/EeSlot";
import { useCallback, useState } from "react";
import { ExplainButton } from "@/app/_components/explain-panel";
import { AiSpendView, type AiSpendData, type ScenarioBodyInput } from "@/app/_components/product/AiSpendView";
import { lastScannedLabel, postScan, useAiEnabled } from "@/app/_components/product/useLive";
import { useLoadEffect } from "@/app/_components/product/hooks";

interface AiSpendResponse {
  aiSpend: AiSpendData | null;
  plannedSources: { id: string; provider: string; via: string }[];
  scannedAt?: string;
  mode?: string;
}

async function runScenario(body: ScenarioBodyInput) {
  const res = await fetch("/api/ai-spend/scenarios", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  return data;
}

export default function AiSpendPage() {
  const [data, setData] = useState<AiSpendResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const aiEnabled = useAiEnabled();
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/ai-spend", { cache: "no-store" });
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      setData((await res.json()) as AiSpendResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useLoadEffect(() => load(), [load]);
  const scan = async () => {
    setLoading(true);
    setError(null);
    try {
      await postScan({ module: "llm" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };
  const ai = data?.aiSpend;
  return (
    <div className="page">
      <header className="page-head row">
        <div>
          <h1>AI spend</h1>
          <p className="muted">Amazon Bedrock spend by model and owner, reconciled to your bill, with what-if savings.</p>
          {data?.scannedAt && (
            <p className="muted small last-scanned">
              Last scanned <time dateTime={data.scannedAt}>{lastScannedLabel(data.scannedAt)}</time>
            </p>
          )}
        </div>
        <button type="button" className="button primary" onClick={() => void scan()} disabled={loading}>
          {loading ? "Scanning…" : "Run scan"}
        </button>
      </header>
      {error && <div className="notice error" role="alert">{error}</div>}
      {!data && !error && <div className="empty-state">Loading…</div>}
      {data && !ai && (
        <div className="empty-state">
          <h2>No AI spend yet</h2>
          <p className="muted">Run a scan to collect Bedrock spend (Cost Explorer), token metrics (CloudWatch) and inference profiles.</p>
        </div>
      )}
      {ai && (
        <AiSpendView
          ai={ai}
          sample={ai.mode === "fixture"}
          runScenario={runScenario}
          explainFor={(o) =>
            aiEnabled ? (
              <ExplainButton opportunity={o} />
            ) : (
              <p className="muted small">
                Add an LLM provider in <Link href="/llm/settings">Settings</Link> to get explanations.
              </p>
            )
          }
        />
      )}
      {data && (
        <section className="panel">
          <h2 className="panel-title">Sources</h2>
          <ul className="small">
            <li>Amazon Bedrock — Cost Explorer, CloudWatch AWS/Bedrock, inference profiles {ai ? `(${ai.sources.map((s) => `${s.kind}: ${s.status}`).join(", ")})` : ""}</li>
            {IS_ENTERPRISE_BUILD && <li>OpenTelemetry — Claude Code, Codex, GenAI and custom-app usage on <Link href="/llm/providers">Providers</Link>. Separate from this Bedrock bill; not reconciled to it.</li>}
            {data.plannedSources.map((p) => (
              <li key={p.id} className="muted">
                {p.provider} — planned ({p.via})
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
