"use client";

import { Suspense } from "react";
import { DashboardsView } from "@/app/_components/reports/DashboardsView";

export default function Page() {
  return (
    <Suspense fallback={<div className="empty-state">Loading…</div>}>
      <DashboardsView />
    </Suspense>
  );
}
