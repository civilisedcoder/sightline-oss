"use client";

import Link from "next/link";
import { CurSetupCard } from "@/app/_components/setup/CurSetupCard";
import { LiveSetupChecklist } from "@/app/_components/setup/LiveSetupChecklist";
import { useScan } from "@/app/_components/product/useLive";
import { getModule } from "@/lib/modules/registry";

/** AWS module configuration (read-only view of the effective settings). */
export default function AwsSettingsPage() {
  const { result, initialised } = useScan("aws");
  const schema = getModule("aws")?.configSchema ?? [];
  const current: Record<string, string> = result
    ? {
        connection: `${result.credentialMode}${result.accountLabel ? ` · ${result.accountLabel}` : ""}`,
        regions: result.regions.join(", "),
        scope: result.scope ?? "account",
        currency: result.costSummary?.currency ?? "USD",
      }
    : {};
  return (
    <div className="page">
      <header className="page-head">
        <h1>AWS settings</h1>
        <p className="muted">How the AWS module connects and what it scans. Scans use a read-only role; Sightline never writes to your account.</p>
      </header>
      <LiveSetupChecklist module="aws" />
      <section className="panel">
        <h2 className="panel-title">Configuration</h2>
        <dl className="config-list">
          {schema.map((f) => (
            <div key={f.key} className="config-row">
              <dt>{f.label}</dt>
              <dd>
                {initialised ? current[f.key] ?? <span className="muted">Not scanned yet</span> : "…"}
                {f.envVar && <span className="muted small mono"> · set with {f.envVar}</span>}
                {f.help && <span className="muted small"> · {f.help}</span>}
              </dd>
            </div>
          ))}
        </dl>
        <p className="small">
          <Link href="/aws/connect" className="button small">Manage connection</Link>
        </p>
      </section>
      <CurSetupCard />
    </div>
  );
}
