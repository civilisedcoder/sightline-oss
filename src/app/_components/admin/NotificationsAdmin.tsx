"use client";

import { useEffect, useState } from "react";
import { api } from "./api";

type Kind = "slack" | "teams" | "email" | "webhook";
interface ChannelView {
  id?: string;
  name: string;
  kind: Kind;
  enabled: boolean;
  urlMasked?: string;
  signingSecretSet?: boolean;
  email?: { transport: "smtp" | "ses"; from: string; to: string[]; smtp?: { host: string; port: number; secure: boolean; user?: string; passwordSet?: boolean }; sesRegion?: string };
  // write-only inputs
  url?: string;
  signingSecret?: string;
  smtpPassword?: string;
}
interface Rule {
  id?: string;
  event: string;
  channelIds: string[];
  minAmount?: number;
  severities?: string[];
}
interface Config {
  channels: ChannelView[];
  rules: Rule[];
  digest: { enabled: boolean; weekday: number; channelIds: string[] };
  rateLimitPerHour: number;
  dedupeHours: number;
}

const EVENTS: [string, string][] = [
  ["anomaly", "Cost anomaly"],
  ["budget.threshold", "Budget alert threshold reached"],
  ["budget.forecast-over", "Budget forecast over"],
  ["budget.over", "Budget exceeded"],
  ["opportunity.high-value", "New high-value opportunity"],
  ["iac.pr-opened", "IaC pull request opened"],
  ["iac.pr-merged", "IaC pull request merged"],
  ["iac.pr-closed", "IaC pull request closed without merging"],
  ["iac.saving-verified", "IaC saving verified (or not) after merge"],
];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function toBody(c: Config) {
  return {
    ...c,
    channels: c.channels.map((ch) => ({
      id: ch.id,
      name: ch.name,
      kind: ch.kind,
      enabled: ch.enabled,
      url: ch.url || undefined,
      signingSecret: ch.signingSecret || undefined,
      email: ch.email ? { ...ch.email, smtp: ch.email.smtp ? { ...ch.email.smtp, password: ch.smtpPassword || undefined } : undefined } : undefined,
    })),
  };
}

export function NotificationsAdmin() {
  const [c, setC] = useState<Config | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => api<Config>("/api/admin/notifications").then(setC);
  useEffect(() => {
    load().catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, []);
  if (!c) return msg ? <div className="notice error">{msg.text}</div> : <div className="empty-state">Loading…</div>;
  const setCh = (i: number, patch: Partial<ChannelView>) => setC({ ...c, channels: c.channels.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const save = async () => {
    setMsg(null);
    try {
      setC(await api<Config>("/api/admin/notifications", { method: "PUT", body: toBody(c) }));
      setMsg({ ok: true, text: "Saved. Secrets are encrypted at rest and shown masked." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const test = async (id?: string) => {
    if (!id) return setMsg({ ok: false, text: "Save the channel before sending a test." });
    setMsg(null);
    try {
      await api("/api/admin/notifications/test", { method: "POST", body: { channelId: id } });
      setMsg({ ok: true, text: "Test message sent." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const saved = c.channels.filter((x) => x.id);
  const pick = (ids: string[], onChange: (ids: string[]) => void) => (
    <span className="chips">
      {saved.map((ch) => (
        <label key={ch.id} className="small chip">
          <input type="checkbox" checked={ids.includes(ch.id!)} onChange={(e) => onChange(e.target.checked ? [...ids, ch.id!] : ids.filter((x) => x !== ch.id))} /> {ch.name}
        </label>
      ))}
    </span>
  );

  return (
    <div className="admin-grid">
      <section className="panel">
        <h2 className="panel-title">Channels</h2>
        <p className="muted small">Slack incoming webhooks, Teams (Workflows) webhooks, email (SMTP or Amazon SES) and signed generic webhooks. Webhook URLs and passwords are write-only.</p>
        {c.channels.map((ch, i) => (
          <article key={ch.id ?? `new-${i}`} className="budget-card cost-controls">
            <label className="field">
              <span className="field-label">Name</span>
              <input value={ch.name} onChange={(e) => setCh(i, { name: e.target.value })} />
            </label>
            <label className="field">
              <span className="field-label">Type</span>
              <select value={ch.kind} disabled={Boolean(ch.id)} onChange={(e) => setCh(i, { kind: e.target.value as Kind, email: e.target.value === "email" ? { transport: "smtp", from: "", to: [], smtp: { host: "", port: 587, secure: false } } : undefined })}>
                <option value="slack">Slack</option>
                <option value="teams">Microsoft Teams</option>
                <option value="email">Email</option>
                <option value="webhook">Generic webhook (signed)</option>
              </select>
            </label>
            {ch.kind !== "email" ? (
              <>
                <label className="field wide">
                  <span className="field-label">Webhook URL {ch.urlMasked ? `(${ch.urlMasked}; blank keeps it)` : ""}</span>
                  <input type="password" autoComplete="off" value={ch.url ?? ""} onChange={(e) => setCh(i, { url: e.target.value })} />
                </label>
                {ch.kind === "webhook" && (
                  <label className="field">
                    <span className="field-label">Signing secret {ch.signingSecretSet ? "(set)" : "(16+ chars)"}</span>
                    <input type="password" autoComplete="off" value={ch.signingSecret ?? ""} onChange={(e) => setCh(i, { signingSecret: e.target.value })} />
                  </label>
                )}
              </>
            ) : (
              <>
                <label className="field">
                  <span className="field-label">Transport</span>
                  <select value={ch.email?.transport} onChange={(e) => setCh(i, { email: { ...ch.email!, transport: e.target.value as "smtp" | "ses" } })}>
                    <option value="smtp">SMTP</option>
                    <option value="ses">Amazon SES</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">From</span>
                  <input value={ch.email?.from ?? ""} onChange={(e) => setCh(i, { email: { ...ch.email!, from: e.target.value } })} />
                </label>
                <label className="field wide">
                  <span className="field-label">To (comma-separated)</span>
                  <input value={ch.email?.to.join(", ") ?? ""} onChange={(e) => setCh(i, { email: { ...ch.email!, to: e.target.value.split(",").map((x) => x.trim()) } })} />
                </label>
                {ch.email?.transport === "ses" ? (
                  <label className="field">
                    <span className="field-label">SES region</span>
                    <input value={ch.email.sesRegion ?? "us-east-1"} onChange={(e) => setCh(i, { email: { ...ch.email!, sesRegion: e.target.value } })} />
                  </label>
                ) : (
                  <>
                    <label className="field">
                      <span className="field-label">SMTP host</span>
                      <input value={ch.email?.smtp?.host ?? ""} onChange={(e) => setCh(i, { email: { ...ch.email!, smtp: { ...ch.email!.smtp!, host: e.target.value } } })} />
                    </label>
                    <label className="field">
                      <span className="field-label">Port</span>
                      <input type="number" value={ch.email?.smtp?.port ?? 587} onChange={(e) => setCh(i, { email: { ...ch.email!, smtp: { ...ch.email!.smtp!, port: Number(e.target.value) } } })} />
                    </label>
                    <label className="field">
                      <span className="field-label">User</span>
                      <input value={ch.email?.smtp?.user ?? ""} onChange={(e) => setCh(i, { email: { ...ch.email!, smtp: { ...ch.email!.smtp!, user: e.target.value } } })} />
                    </label>
                    <label className="field">
                      <span className="field-label">Password {ch.email?.smtp?.passwordSet ? "(set)" : ""}</span>
                      <input type="password" autoComplete="new-password" value={ch.smtpPassword ?? ""} onChange={(e) => setCh(i, { smtpPassword: e.target.value })} />
                    </label>
                  </>
                )}
              </>
            )}
            <label className="small">
              <input type="checkbox" checked={ch.enabled} onChange={(e) => setCh(i, { enabled: e.target.checked })} /> Enabled
            </label>
            <button type="button" className="button small" onClick={() => void test(ch.id)}>
              Send test
            </button>
            <button type="button" className="link-button small" onClick={() => setC({ ...c, channels: c.channels.filter((_, j) => j !== i), rules: c.rules.map((r) => ({ ...r, channelIds: r.channelIds.filter((x) => x !== ch.id) })) })}>
              Remove
            </button>
          </article>
        ))}
        <button type="button" className="button small" onClick={() => setC({ ...c, channels: [...c.channels, { name: "", kind: "slack", enabled: true }] })}>
          Add channel
        </button>
      </section>

      <section className="panel">
        <h2 className="panel-title">Routing rules</h2>
        {c.rules.map((r, i) => (
          <div key={r.id ?? `r-${i}`} className="budget-card cost-controls">
            <label className="field">
              <span className="field-label">When</span>
              <select value={r.event} onChange={(e) => setC({ ...c, rules: c.rules.map((x, j) => (j === i ? { ...x, event: e.target.value } : x)) })}>
                {EVENTS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            {(r.event === "anomaly" || r.event === "opportunity.high-value") && (
              <label className="field">
                <span className="field-label">{r.event === "anomaly" ? "Min excess per day" : "Min saving per month"}</span>
                <input type="number" min="0" value={r.minAmount ?? ""} onChange={(e) => setC({ ...c, rules: c.rules.map((x, j) => (j === i ? { ...x, minAmount: e.target.value === "" ? undefined : Number(e.target.value) } : x)) })} />
              </label>
            )}
            <div className="field wide">
              <span className="field-label">Send to</span>
              {pick(r.channelIds, (ids) => setC({ ...c, rules: c.rules.map((x, j) => (j === i ? { ...x, channelIds: ids } : x)) }))}
            </div>
            <button type="button" className="link-button small" onClick={() => setC({ ...c, rules: c.rules.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" className="button small" disabled={!saved.length} onClick={() => setC({ ...c, rules: [...c.rules, { event: "anomaly", channelIds: [] }] })}>
          Add rule
        </button>
      </section>

      <section className="panel cost-controls">
        <h2 className="panel-title">Weekly digest and limits</h2>
        <label className="small">
          <input type="checkbox" checked={c.digest.enabled} onChange={(e) => setC({ ...c, digest: { ...c.digest, enabled: e.target.checked } })} /> Send a weekly digest
        </label>
        <label className="field">
          <span className="field-label">On (UTC)</span>
          <select value={c.digest.weekday} onChange={(e) => setC({ ...c, digest: { ...c.digest, weekday: Number(e.target.value) } })}>
            {DAYS.map((d, i) => (
              <option key={d} value={i + 1}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <div className="field wide">
          <span className="field-label">Digest channels</span>
          {pick(c.digest.channelIds, (ids) => setC({ ...c, digest: { ...c.digest, channelIds: ids } }))}
        </div>
        <label className="field">
          <span className="field-label">Max messages per channel per hour</span>
          <input type="number" min="1" value={c.rateLimitPerHour} onChange={(e) => setC({ ...c, rateLimitPerHour: Number(e.target.value) })} />
        </label>
        <label className="field">
          <span className="field-label">Don&apos;t repeat the same alert within (hours)</span>
          <input type="number" min="1" value={c.dedupeHours} onChange={(e) => setC({ ...c, dedupeHours: Number(e.target.value) })} />
        </label>
      </section>
      <div className="wizard-row">
        <button type="button" className="button primary" onClick={() => void save()}>
          Save
        </button>
        {msg && (
          <span className={msg.ok ? "small" : "small notice-inline"} role={msg.ok ? "status" : "alert"}>
            {msg.text}
          </span>
        )}
      </div>
    </div>
  );
}
