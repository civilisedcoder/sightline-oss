"use client";

import { Suspense } from "react";
import { VirtualTagsView } from "@/app/_components/allocation/VirtualTagsView";

export default function Page() {
  return (
    <Suspense fallback={<div className="empty-state">Loading…</div>}>
      <VirtualTagsView />
    </Suspense>
  );
}
