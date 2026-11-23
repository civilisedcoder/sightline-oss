"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useState } from "react";
import { liveSetupOverviewApi } from "@/app/_components/setup/liveApi";
import { SetupPicker } from "@/app/_components/setup/SetupPicker";
import type { SetupOverview } from "@/app/_components/setup/types";
import { useLoadEffect } from "@/app/_components/product/hooks";

/**
 * /setup: module picker. With exactly one module enabled it goes straight to
 * that module's guide (unless ?pick=1, used by "Set up another module").
 */
function SetupPickerPage() {
  const router = useRouter();
  const pick = useSearchParams().get("pick") === "1";
  const [overview, setOverview] = useState<SetupOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const o = await liveSetupOverviewApi.overview();
      if (o.redirectTo && !pick) router.replace(o.redirectTo);
      else setOverview(o);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [pick, router]);
  useLoadEffect(() => load(), [load]);
  return (
    <div className="page">
      <header className="page-head">
        <h1>Set up a module</h1>
        <p className="muted">Each module has its own guide and works on its own. Set up AWS, LLM spend, or both, in any order.</p>
      </header>
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {!overview && !error && <div className="empty-state">Loading…</div>}
      {overview && (
        <SetupPicker
          overview={overview}
          busy={busy}
          onToggle={async (id, enabled) => {
            setBusy(true);
            try {
              await liveSetupOverviewApi.setEnabled(id, enabled);
              setOverview(await liveSetupOverviewApi.overview());
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<div className="page" />}>
      <SetupPickerPage />
    </Suspense>
  );
}
