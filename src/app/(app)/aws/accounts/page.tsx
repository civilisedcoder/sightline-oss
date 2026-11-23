"use client";

import Link from "next/link";
import { AccountsView } from "@/app/_components/product/AccountsView";
import { useScanRuns } from "@/app/_components/product/useLive";

export default function AccountsPage() {
  const { runs, error } = useScanRuns(1);
  return (
    <>
      <header className="page-head row">
        <div>
          <h1>Accounts</h1>
          <p className="muted">Accounts covered by the most recent scan.</p>
        </div>
        <Link href="/aws/connect" className="button">
          Connect an account
        </Link>
      </header>
      {error && <div className="notice error" role="alert">{error}</div>}
      {!runs && !error && <div className="empty-state">Loading…</div>}
      {runs && <AccountsView run={runs[0]} />}
    </>
  );
}
