"use client";

import { useState } from "react";
import Link from "next/link";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import type { ScanResult, ScanRun } from "@/lib/scan-engine/types";
import { DashboardView } from "./DashboardView";
import { DemoExplainNote } from "./DemoApp";
import { OpportunityDrawer } from "./OpportunityDrawer";
import { OpportunityList } from "./OpportunityList";
import { ScanHistoryView } from "./ScanHistoryView";

type View = "dashboard" | "report" | "history";

/** Embedded, framed demo on the landing page (sample data only). */
export function LandingDemo({ result, runs }: { result: ScanResult; runs: ScanRun[] }) {
  const [view, setView] = useState<View>("dashboard");
  const [open, setOpen] = useState<CostOpportunity | null>(null);
  const views: { id: View; label: string }[] = [
    { id: "dashboard", label: "Dashboard" },
    { id: "report", label: "Sample report" },
    { id: "history", label: "Scan history" },
  ];
  return (
    <div className="window">
      <div className="window-bar">
        <span className="dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <div className="window-tabs" role="tablist" aria-label="Demo views">
          {views.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={view === v.id}
              className={view === v.id ? "tab active" : "tab"}
              onClick={() => setView(v.id)}
            >
              {v.label}
            </button>
          ))}
        </div>
        <span className="chip sample-chip">sample data</span>
      </div>
      <div className="window-body">
        {view === "dashboard" && <DashboardView result={result} compact explainFor={() => <DemoExplainNote />} onViewAll={() => setView("report")} />}
        {view === "report" && <OpportunityList items={result.opportunities} onOpen={setOpen} />}
        {view === "history" && <ScanHistoryView runs={runs} currency={result.costSummary?.currency} />}
        <OpportunityDrawer opportunity={open} onClose={() => setOpen(null)} explain={open ? <DemoExplainNote /> : undefined} />
        <div className="window-foot">
          <Link href="/demo">Open the full demo →</Link>
        </div>
      </div>
    </div>
  );
}
