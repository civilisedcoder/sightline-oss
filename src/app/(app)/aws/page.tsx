"use client";

import Link from "next/link";
import { PricesAsOf } from "@/app/_components/product/PricesAsOf";
import { useMemo } from "react";
import { useRouter } from "next/navigation";
import { scopeResultToModule } from "@/lib/modules/scope";
import { ExplainButton } from "@/app/_components/explain-panel";
import { DashboardView } from "@/app/_components/product/DashboardView";
import { lastScannedLabel, useAiEnabled, useScan } from "@/app/_components/product/useLive";

export default function AwsOverviewPage() {
  const router = useRouter();
  const { result: fullResult, initialised, loading, running, error, run } = useScan("aws");
  const aiEnabled = useAiEnabled();
  const result = useMemo(() => (fullResult ? scopeResultToModule(fullResult, "aws") : null), [fullResult]);

  return (
    <div className="page">
      <header className="page-head row">
        <div>
          <h1>AWS overview</h1>
          <p className="muted">
            {result
              ? `${result.mode === "fixture" ? "Sample data (no AWS credentials found)" : "Live scan"} · ${
                  result.accounts?.length ?? 1
                } account(s) · ${result.regions.join(", ")}`
              : "Savings ranked by monthly value, from your billing data."}
          </p>
          {result && (
            <p className="muted small last-scanned" data-testid="last-scanned">
              Last scanned <time dateTime={result.scannedAt}>{lastScannedLabel(result.scannedAt)}</time>
              <PricesAsOf pricing={result.pricing} />
            </p>
          )}
        </div>
        <button type="button" className="button primary" onClick={() => void run()} disabled={loading}>
          {loading ? "Scanning…" : "Run scan"}
        </button>
      </header>
      {running && !loading && (
        <div className="notice" role="status">
          A scan started at {new Date(running.startedAt).toLocaleTimeString("en-GB")} is still running.
        </div>
      )}
      {result?.mode === "fixture" && (
        <div className="demo-banner" role="status">
          No AWS credentials were available, so this scan shows sample data. Deploy the stack or <Link href="/aws/connect">connect a role</Link>.
        </div>
      )}
      {result?.billingWarning && <div className="notice" role="status">{result.billingWarning}</div>}
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {!initialised && <div className="empty-state">Loading the last scan…</div>}
      {initialised && !result && (
        <div className="empty-state" data-testid="no-scan">
          {loading ? (
            <p>Scanning accounts and regions…</p>
          ) : (
            <>
              <h2>No scans yet</h2>
              <p className="muted">
                Sightline stores each scan, so pages load instantly and AWS is only called when you ask. Run your first
                read-only scan to see savings ranked by value.
              </p>
              <button type="button" className="button primary" onClick={() => void run()}>
                Run scan
              </button>
            </>
          )}
        </div>
      )}
      {result && (
        <DashboardView
          ticketable
          result={result}
          onViewAll={() => router.push("/aws/opportunities")}
          explainFor={(o) =>
            aiEnabled ? (
              <ExplainButton opportunity={o} />
            ) : (
              <p className="muted small">
                Add an LLM provider (Bedrock, OpenAI or OpenRouter) in <Link href="/llm/settings">Settings</Link> to get explanations.
              </p>
            )
          }
        />
      )}
    </div>
  );
}
