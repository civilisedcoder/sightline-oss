"use client";

import { useEffect, useState } from "react";
import { api } from "./api";

interface JiraView {
  siteUrl: string;
  email: string;
  projectKey: string;
  issueType: string;
  labels: string[];
  apiTokenSet: boolean;
}

export function IntegrationsAdmin() {
  const [f, setF] = useState({ siteUrl: "", email: "", apiToken: "", projectKey: "", issueType: "Task", labels: "finops" });
  const [tokenSet, setTokenSet] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    api<{ config: JiraView | null }>("/api/admin/jira")
      .then(({ config }) => {
        if (!config) return;
        setTokenSet(config.apiTokenSet);
        setF({ siteUrl: config.siteUrl, email: config.email, apiToken: "", projectKey: config.projectKey, issueType: config.issueType, labels: config.labels.join(", ") });
      })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, []);
  const run = async (fn: () => Promise<string>) => {
    setMsg(null);
    try {
      setMsg({ ok: true, text: await fn() });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <section className="panel">
      <h2 className="panel-title">Jira Cloud</h2>
      <p className="muted small">
        Tickets are created only when a signed-in person clicks <strong>Create Jira ticket</strong> on a finding or opportunity and confirms. Each item gets at most one ticket (Sightline checks its link list and searches Jira for the item&apos;s label), and the ticket links back to Sightline. Use an{" "}
        <a href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noreferrer">
          Atlassian API token
        </a>{" "}
        for a service account that can only create issues in the project.
      </p>
      <div className="cost-controls">
        <label className="field wide">
          <span className="field-label">Site URL</span>
          <input value={f.siteUrl} placeholder="https://your-site.atlassian.net" onChange={(e) => setF({ ...f, siteUrl: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">Account email</span>
          <input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">API token {tokenSet ? "(set; blank keeps it)" : ""}</span>
          <input type="password" autoComplete="new-password" value={f.apiToken} onChange={(e) => setF({ ...f, apiToken: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">Project key</span>
          <input value={f.projectKey} placeholder="FINOPS" onChange={(e) => setF({ ...f, projectKey: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">Issue type</span>
          <input value={f.issueType} onChange={(e) => setF({ ...f, issueType: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">Extra labels</span>
          <input value={f.labels} onChange={(e) => setF({ ...f, labels: e.target.value })} />
        </label>
      </div>
      <div className="wizard-row">
        <button
          type="button"
          className="button primary"
          onClick={() =>
            void run(async () => {
              const r = await api<{ config: JiraView }>("/api/admin/jira", { method: "PUT", body: { ...f, apiToken: f.apiToken || undefined } });
              setTokenSet(r.config.apiTokenSet);
              setF({ ...f, apiToken: "" });
              return "Saved.";
            })
          }
        >
          Save
        </button>
        <button
          type="button"
          className="button"
          onClick={() =>
            void run(async () => {
              const r = await api<{ account: string; project: string; issueTypeOk: boolean; issueTypes: string[] }>("/api/admin/jira/test", { method: "POST" });
              return `Connected as ${r.account} to ${r.project}.${r.issueTypeOk ? "" : ` Issue type not found; available: ${r.issueTypes.join(", ")}`}`;
            })
          }
        >
          Test connection
        </button>
        {msg && (
          <span className={msg.ok ? "small" : "small notice-inline"} role={msg.ok ? "status" : "alert"}>
            {msg.text}
          </span>
        )}
      </div>
    </section>
  );
}
