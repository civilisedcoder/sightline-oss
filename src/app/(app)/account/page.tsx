"use client";

import { Suspense } from "react";
import { AccountView } from "@/app/_components/account/AccountView";

export default function Page() {
  return (
    <Suspense fallback={<div className="empty-state">Loading…</div>}>
      <AccountView />
    </Suspense>
  );
}
