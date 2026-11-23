"use client";

import { Suspense } from "react";
import { ShowbackView } from "@/app/_components/allocation/ShowbackView";

export default function Page() {
  return (
    <Suspense fallback={<div className="empty-state">Loading…</div>}>
      <ShowbackView />
    </Suspense>
  );
}
