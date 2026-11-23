"use client";

import { Suspense } from "react";
import { ReportsView } from "@/app/_components/reports/ReportsView";

export default function Page() {
  return (
    <Suspense fallback={<div className="empty-state">Loading…</div>}>
      <ReportsView />
    </Suspense>
  );
}
