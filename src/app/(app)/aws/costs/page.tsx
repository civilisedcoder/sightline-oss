"use client";

import { Suspense } from "react";
import { CostExplorerView } from "@/app/_components/product/CostExplorerView";

export default function AwsCostsPage() {
  return (
    <Suspense fallback={<div className="empty-state">Loading…</div>}>
      <CostExplorerView />
    </Suspense>
  );
}
