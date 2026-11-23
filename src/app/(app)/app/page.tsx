"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { ExplainButton } from "@/app/_components/explain-panel";
import { OpportunityDrawer } from "@/app/_components/product/OpportunityDrawer";
import { PlatformHomeView } from "@/app/_components/product/PlatformHomeView";
import { fetchLatestScan, lastScannedLabel, postScan, useAiEnabled } from "@/app/_components/product/useLive";
import { liveSetupOverviewApi } from "@/app/_components/setup/liveApi";
import type { SetupOverview } from "@/app/_components/setup/types";
import { getModule, type ModuleId } from "@/lib/modules/registry";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import type { ScanResult } from "@/lib/scan-engine/types";
import { useLoadEffect } from "@/app/_components/product/hooks";

type SetupModule = "aws" | "llm";

/**
 * Platform home: savings across the enabled modules, ranked by money saved.
 * Each module's latest scan is read separately (AWS and LLM scans are
 * independent) and merged here; modules not enabled get a "Set up" card.
 */
export default function PlatformHomePage() {
  const router = useRouter();
  const aiEnabled = useAiEnabled();
  const [overview, setOverview] = useState<SetupOverview | null>(null);
  const [scans, setScans] = useState<Partial<Record<SetupModule, ScanResult | null>>>({});
  const [initialised, setInitialised] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<CostOpportunity | null>(null);

  const enabled = useMemo(() => (overview?.modules.filter((m) => m.enabled).map((m) => m.id) ?? []) as SetupModule[], [overview]);

  const load = useCallback(async () => {
    try {
      const o = await liveSetupOverviewApi.overview();
      if (o.autoShow) {
        router.replace("/setup");
        return;
      }
      setOverview(o);
      const on = o.modules.filter((m) => m.enabled).map((m) => m.id);
      const entries = await Promise.all(on.map(async (m) => [m, (await fetchLatestScan(`module=${m}`)).result] as const));
      setScans(Object.fromEntries(entries));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInitialised(true);
    }
  }, [router]);
  useLoadEffect(() => load(), [load]);

  /** Runs each enabled module's own scoped scan. */
  const run = async () => {
    setLoading(true);
    setError(null);
    try {
      for (const m of enabled) {
        const r = await postScan({ module: m });
        setScans((prev) => ({ ...prev, [m]: r }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const merged = useMemo(() => {
    const seen = new Set<string>();
    const out: CostOpportunity[] = [];
    for (const m of enabled) for (const o of scans[m]?.opportunities ?? []) if (!seen.has(o.id) && seen.add(o.id)) out.push(o);
    return out;
  }, [enabled, scans]);
  const latest = enabled
    .map((m) => scans[m])
    .filter((r): r is ScanResult => Boolean(r))
    .sort((a, b) => b.scannedAt.localeCompare(a.scannedAt))[0];
  const currency = latest?.costSummary?.currency ?? "USD";

  return (
    <div className="page">
      <header className="page-head row">
        <div>
          <h1>Overview</h1>
          <p className="muted">FinOps savings across your enabled Sightline modules, ranked by monthly value.</p>
          {latest && (
            <p className="muted small last-scanned" data-testid="last-scanned">
              Last scanned <time dateTime={latest.scannedAt}>{lastScannedLabel(latest.scannedAt)}</time>
              {latest.mode === "fixture" ? " · sample data" : ""}
            </p>
          )}
        </div>
        {enabled.length > 0 && (
          <button type="button" className="button primary" onClick={() => void run()} disabled={loading}>
            {loading ? "Scanning…" : enabled.length > 1 ? "Scan all modules" : `Run ${enabled[0]!.toUpperCase()} scan`}
          </button>
        )}
      </header>
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {!initialised && <div className="empty-state">Loading…</div>}
      {initialised && (
        <PlatformHomeView
          opportunities={merged}
          currency={currency}
          enabled={enabled as ModuleId[]}
          onOpen={setOpen}
          onModule={(id) => router.push(getModule(id)?.overviewPath ?? "/app")}
          onSetup={(id) => router.push(`/${id}/setup`)}
        />
      )}
      <OpportunityDrawer
        ticketable
        opportunity={open}
        onClose={() => setOpen(null)}
        explain={
          open ? (
            aiEnabled ? (
              <ExplainButton opportunity={open} />
            ) : (
              <p className="muted small">
                Add an LLM provider in <Link href="/llm/settings">LLM settings</Link> to get explanations.
              </p>
            )
          ) : undefined
        }
      />
    </div>
  );
}
