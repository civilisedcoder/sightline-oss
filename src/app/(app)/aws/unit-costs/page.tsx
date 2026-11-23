"use client";

import { Suspense } from "react";
import { UnitCostsView } from "@/app/_components/allocation/UnitCostsView";

export default function Page() {
  return (
    <Suspense fallback={<div className="empty-state">Loading…</div>}>
      <UnitCostsView />
    </Suspense>
  );
}
