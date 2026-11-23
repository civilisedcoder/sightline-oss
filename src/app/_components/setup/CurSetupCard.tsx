"use client";

import { useState } from "react";
import { useLoadEffect } from "@/app/_components/product/hooks";

interface CurFields {
  database: string;
  table: string;
  workgroup: string;
  region: string;
}
interface CurState {
  cur?: CurFields;
  curTestedAt?: string;
  curTestOk?: boolean;
  curTestMessage?: string;
}

const EMPTY: CurFields = { database: "sightline_cur", table: "cur_data", workgroup: "sightline-cur", region: "us-east-1" };

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json" } });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

/**
 * Optional CUR 2.0 step: deploy the in-account CUR stack, paste its outputs,
 * test a read-only Athena query. Used by the AWS setup guide, settings and the
 * cost explorer page.
 */
export function CurSetupCard({ compact = false, onSaved }: { compact?: boolean; onSaved?: () => void }) {
  const [state, setState] = useState<CurState | null>(null);
  const [fields, setFields] = useState<CurFields>(EMPTY);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    const s = await json<{ state: CurState }>("/api/setup/aws");
    setState(s.state);
    if (s.state.cur) setFields(s.state.cur);
  };
  useLoadEffect(() => load().catch((e: Error) => setError(e.message)), []);

  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    setError(null);
    try {
      await fn();
      await load();
      onSaved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const set = (k: keyof CurFields) => (e: React.ChangeEvent<HTMLInputElement>) => setFields({ ...fields, [k]: e.target.value });
  const status = state?.curTestedAt ? (state.curTestOk ? "ok" : "fail") : state?.cur ? "untested" : "none";

  return (
    <section className="panel" aria-labelledby="cur-setup-title" data-testid="cur-setup">
      <h2 className="panel-title" id="cur-setup-title">
        CUR 2.0 billing data <span className="muted small">(optional, recommended)</span>
      </h2>
      {!compact && (
        <ol className="small wizard-steps-list">
          <li>
            Deploy <span className="mono">deploy/in-account/cur</span> (CloudFormation or Terraform) in your <strong>billing (management) account, us-east-1</strong>. It creates a Data Exports CUR 2.0
            export to an S3 bucket you own, a Glue crawler and an Athena workgroup, and attaches a read-only query policy to the Sightline role.
          </li>
          <li>Wait for the first export (up to 24 hours) and the crawler run, or start the crawler once by hand.</li>
          <li>Paste the stack outputs below and test. Sightline only runs SELECT queries in that workgroup; your data stays in your account.</li>
        </ol>
      )}
      <div className="wizard-grid">
        {(["database", "table", "workgroup", "region"] as const).map((k) => (
          <label key={k} className="field">
            <span className="field-label">{{ database: "Glue database", table: "Glue table", workgroup: "Athena workgroup", region: "Region" }[k]}</span>
            <input value={fields[k]} onChange={set(k)} spellCheck={false} autoComplete="off" className="mono" />
          </label>
        ))}
      </div>
      <div className="wizard-row">
        <button type="button" className="button" disabled={Boolean(busy)} onClick={() => void act("save", () => json("/api/setup/aws", { method: "PUT", body: JSON.stringify({ cur: fields }) }))}>
          {busy === "save" ? "Saving…" : "Save"}
        </button>
        <button type="button" className="button primary" disabled={Boolean(busy) || !state?.cur} onClick={() => void act("test", () => json("/api/aws/cur/test", { method: "POST" }))}>
          {busy === "test" ? "Querying Athena…" : "Test CUR query"}
        </button>
        {state?.cur && (
          <button type="button" className="link-button small" disabled={Boolean(busy)} onClick={() => void act("clear", () => json("/api/setup/aws", { method: "PUT", body: JSON.stringify({ cur: null }) }))}>
            Disconnect CUR
          </button>
        )}
      </div>
      {error && <p className="small field-error" role="alert">{error}</p>}
      <p className={`small ${status === "fail" ? "field-error" : status === "ok" ? "ok-text" : "muted"}`} role="status">
        {status === "none" && "Not configured: the cost explorer uses Cost Explorer (no resource-level detail)."}
        {status === "untested" && "Saved. Run a test to confirm Sightline can read the table."}
        {(status === "ok" || status === "fail") && state?.curTestMessage}
      </p>
    </section>
  );
}
