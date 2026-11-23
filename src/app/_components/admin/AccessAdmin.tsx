"use client";

import { useState } from "react";
import { api, lines } from "./api";
import { useLoadEffect } from "@/app/_components/product/hooks";

interface View {
  oidc?: { enabled: boolean; provider: string; issuer: string; clientId: string; clientSecretSet: boolean; groupsClaim?: string; requestGroupsScope?: boolean };
  saml?: { enabled: boolean; label?: string; idpEntityId: string; idpSsoUrl: string; idpCert: string | string[]; spEntityId?: string; emailAttribute?: string; groupsAttribute?: string };
  roleMapping: { admins: string[]; editors: string[]; viewers: string[]; defaultRole: string };
  localLogin: boolean;
  envManaged: boolean;
  providers: Record<string, { label: string; issuerExample: string; groupsClaim?: string }>;
  redirectUri: string;
}

export function AccessAdmin() {
  const [v, setV] = useState<View | null>(null);
  const [f, setF] = useState({ enabled: false, provider: "okta", issuer: "", clientId: "", clientSecret: "", groupsClaim: "", requestGroupsScope: false, admins: "", editors: "", viewers: "", defaultRole: "none", localLogin: true });
  const [sm, setSm] = useState({ enabled: false, label: "", idpEntityId: "", idpSsoUrl: "", idpCert: "", emailAttribute: "", groupsAttribute: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = async () => {
    const d = await api<View>("/api/admin/access");
    setV(d);
    setF({
      enabled: d.oidc?.enabled ?? false,
      provider: d.oidc?.provider ?? "okta",
      issuer: d.oidc?.issuer ?? "",
      clientId: d.oidc?.clientId ?? "",
      clientSecret: "",
      groupsClaim: d.oidc?.groupsClaim ?? "",
      requestGroupsScope: d.oidc?.requestGroupsScope ?? false,
      admins: d.roleMapping.admins.join("\n"),
      editors: d.roleMapping.editors.join("\n"),
      viewers: d.roleMapping.viewers.join("\n"),
      defaultRole: d.roleMapping.defaultRole,
      localLogin: d.localLogin,
    });
    const s = d.saml;
    setSm({ enabled: s?.enabled ?? false, label: s?.label ?? "", idpEntityId: s?.idpEntityId ?? "", idpSsoUrl: s?.idpSsoUrl ?? "", idpCert: Array.isArray(s?.idpCert) ? s.idpCert.join("\n") : s?.idpCert ?? "", emailAttribute: s?.emailAttribute ?? "", groupsAttribute: s?.groupsAttribute ?? "" });
  };
  useLoadEffect(() => load().catch((e: Error) => setMsg({ ok: false, text: e.message })), []);
  const save = async () => {
    setMsg(null);
    try {
      await api("/api/admin/access", {
        method: "PUT",
        body: {
          localLogin: f.localLogin,
          roleMapping: { admins: lines(f.admins), editors: lines(f.editors), viewers: lines(f.viewers), defaultRole: f.defaultRole },
          ...(f.issuer || f.clientId ? { oidc: { enabled: f.enabled, provider: f.provider, issuer: f.issuer, clientId: f.clientId, clientSecret: f.clientSecret || undefined, groupsClaim: f.groupsClaim, requestGroupsScope: f.requestGroupsScope } } : {}),
          ...(sm.idpEntityId || sm.idpSsoUrl ? { saml: { ...sm, idpCert: sm.idpCert.split(/(?=-----BEGIN CERTIFICATE-----)/).map((c) => c.trim()).filter(Boolean) } } : {}),
        },
      });
      await load();
      setMsg({ ok: true, text: "Saved." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  if (!v) return msg ? <div className="notice error">{msg.text}</div> : <div className="empty-state">Loading…</div>;
  const hint = v.providers[f.provider];
  return (
    <div className="admin-grid">
      <section className="panel">
        <h2 className="panel-title">Single sign-on (OIDC)</h2>
        <p className="muted small">
          Register Sightline as a web app in your IdP with redirect URI <code>{v.redirectUri}</code> and scopes <code>openid email profile</code>. SAML is not supported; Okta, Entra ID and Google all offer OIDC.
        </p>
        {v.envManaged && <div className="notice warn">SSO is set by SIGHTLINE_OIDC_* environment variables; those override the values here.</div>}
        <div className="cost-controls">
          <label className="small">
            <input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Enable SSO
          </label>
          <label className="field">
            <span className="field-label">Provider</span>
            <select value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })}>
              {Object.entries(v.providers).map(([k, p]) => (
                <option key={k} value={k}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field wide">
            <span className="field-label">Issuer</span>
            <input value={f.issuer} placeholder={hint?.issuerExample} onChange={(e) => setF({ ...f, issuer: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">Client ID</span>
            <input value={f.clientId} onChange={(e) => setF({ ...f, clientId: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">Client secret {v.oidc?.clientSecretSet ? "(set; leave blank to keep)" : ""}</span>
            <input type="password" autoComplete="new-password" value={f.clientSecret} onChange={(e) => setF({ ...f, clientSecret: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">Groups claim</span>
            <input value={f.groupsClaim} placeholder={hint?.groupsClaim ?? "(none)"} onChange={(e) => setF({ ...f, groupsClaim: e.target.value })} />
          </label>
          <label className="small">
            <input type="checkbox" checked={f.requestGroupsScope} onChange={(e) => setF({ ...f, requestGroupsScope: e.target.checked })} /> Request the &quot;groups&quot; scope (Okta)
          </label>
        </div>
      </section>
      <section className="panel">
        <h2 className="panel-title">Single sign-on (SAML 2.0)</h2>
        <p className="muted small">
          Give your IdP the SP metadata at <code>/api/auth/saml/metadata</code> (ACS: <code>/api/auth/saml/acs</code>, HTTP-POST). Assertions must be signed; only SP-initiated sign-in is accepted. Groups map to roles below as <code>group:name</code>.
        </p>
        <div className="form-grid">
          <label className="small">
            <input type="checkbox" checked={sm.enabled} onChange={(e) => setSm({ ...sm, enabled: e.target.checked })} /> Enable SAML sign-in
          </label>
          {([["label", "Button label", "Okta"], ["idpEntityId", "IdP entity ID (issuer)", "http://www.okta.com/exk..."], ["idpSsoUrl", "IdP SSO URL (HTTP-Redirect)", "https://idp.example.com/sso/saml"], ["emailAttribute", "Email attribute", "email"], ["groupsAttribute", "Groups attribute", "groups"]] as const).map(([k, label, ph]) => (
            <label className="field" key={k}>
              <span className="field-label">{label}</span>
              <input value={sm[k]} placeholder={ph} onChange={(e) => setSm({ ...sm, [k]: e.target.value })} />
            </label>
          ))}
          <label className="field">
            <span className="field-label">IdP signing certificate(s), PEM</span>
            <textarea rows={5} value={sm.idpCert} placeholder="-----BEGIN CERTIFICATE-----" onChange={(e) => setSm({ ...sm, idpCert: e.target.value })} />
          </label>
        </div>
      </section>
      <section className="panel">
        <h2 className="panel-title">Roles</h2>
        <p className="muted small">
          One entry per line: an email (<code>ana@example.com</code>), a domain (<code>@example.com</code>) or a group (<code>group:FinOps Admins</code>). Highest match wins. Viewers read; editors also run scans, AI explanations, budgets and Jira tickets; admins also change settings and read the audit log.
        </p>
        <div className="cost-controls">
          {(["admins", "editors", "viewers"] as const).map((k) => (
            <label key={k} className="field wide">
              <span className="field-label">{k[0]!.toUpperCase() + k.slice(1)}</span>
              <textarea rows={3} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
            </label>
          ))}
          <label className="field">
            <span className="field-label">Anyone else who signs in</span>
            <select value={f.defaultRole} onChange={(e) => setF({ ...f, defaultRole: e.target.value })}>
              <option value="none">Refused</option>
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
            </select>
          </label>
          <label className="small">
            <input type="checkbox" checked={f.localLogin} onChange={(e) => setF({ ...f, localLogin: e.target.checked })} /> Allow the local admin login (API secret). Break-glass: set SIGHTLINE_BREAK_GLASS=1.
          </label>
        </div>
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
