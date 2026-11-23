"use client";

import { ScanHistoryView } from "@/app/_components/product/ScanHistoryView";
import { useScanRuns } from "@/app/_components/product/useLive";

export default function ScansPage() {
  const { runs, error, reload } = useScanRuns(50);
  return (
    <>
      <header className="page-head row">
        <div>
          <h1>Scan history</h1>
          <p className="muted">Recent scans with per-account and per-region status.</p>
        </div>
        <button type="button" className="button" onClick={() => void reload()}>
          Refresh
        </button>
      </header>
      {error && <div className="notice error" role="alert">{error}</div>}
      {!runs && !error && <div className="empty-state">Loading…</div>}
      {runs && <ScanHistoryView runs={runs} />}
    </>
  );
}
