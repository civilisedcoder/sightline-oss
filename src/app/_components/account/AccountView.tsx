"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api } from "@/app/_components/admin/api";
import { safeNextPath } from "@/lib/auth/route-access";

/** Your account: change your local password (forced on first login after an admin reset). */
type MfaStatus = { applicable: boolean; required: boolean; enabled: boolean; recoveryCodesLeft?: number };

/** Two-factor authentication (TOTP + recovery codes) for local accounts. */
function MfaPanel() {
  const [st, setSt] = useState<MfaStatus | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => api<MfaStatus>("/api/auth/mfa").then(setSt).catch(() => setSt(null));
  useEffect(() => {
    void load();
  }, []);
  const run = async (fn: () => Promise<void>) => {
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  if (!st?.applicable) return null;
  return (
    <section className="panel">
      <h2 className="panel-title">Two-factor authentication</h2>
      {msg && <div className={msg.ok ? "notice" : "notice error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
      {st.required && !st.enabled && <p className="notice error" role="alert">This install requires two-factor authentication. Set it up to continue.</p>}
      {codes && (
        <div className="notice" role="status">
          <strong>Recovery codes (shown once).</strong> Each works once if you lose your device. Store them somewhere safe.
          <pre>{codes.join("\n")}</pre>
        </div>
      )}
      {st.enabled ? (
        <>
          <p>On. {st.recoveryCodesLeft} recovery code(s) left.</p>
          <label className="field"><span className="field-label">Current code</span><input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <div className="toolbar">
            <button type="button" className="button" onClick={() => void run(async () => { const r = await api<{ recoveryCodes: string[] }>("/api/auth/mfa/recovery-codes", { method: "POST", body: { code } }); setCodes(r.recoveryCodes); setCode(""); await load(); })}>New recovery codes</button>
            {!st.required && <button type="button" className="button" onClick={() => void run(async () => { await api("/api/auth/mfa/disable", { method: "POST", body: { code } }); setCode(""); setMsg({ ok: true, text: "Two-factor authentication is off." }); await load(); })}>Turn off</button>}
          </div>
        </>
      ) : setup ? (
        <>
          <p>Add this key to your authenticator app (or open the link on your phone), then enter the 6-digit code it shows.</p>
          <p><code>{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code></p>
          <p className="small"><a href={setup.otpauthUri}>Open in authenticator app</a></p>
          <label className="field"><span className="field-label">Code</span><input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <button type="button" className="button primary" onClick={() => void run(async () => { const r = await api<{ recoveryCodes: string[] }>("/api/auth/mfa/enable", { method: "POST", body: { code } }); setCodes(r.recoveryCodes); setSetup(null); setCode(""); setMsg({ ok: true, text: "Two-factor authentication is on. Your other sessions were signed out." }); await load(); })}>Turn on</button>
        </>
      ) : (
        <>
          <p>Off. Protect your account with an authenticator app (TOTP).</p>
          <button type="button" className="button primary" onClick={() => void run(async () => setSetup(await api<{ secret: string; otpauthUri: string }>("/api/auth/mfa/setup", { method: "POST" })))}>Set up</button>
        </>
      )}
    </section>
  );
}

export function AccountView() {
  const sp = useSearchParams();
  const first = sp.get("first") === "1";
  const [f, setF] = useState({ current: "", next: "", confirm: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const submit = async () => {
    setMsg(null);
    if (f.next !== f.confirm) return setMsg({ ok: false, text: "The new passwords don't match" });
    try {
      await api("/api/auth/password", { method: "POST", body: { current: f.current, next: f.next } });
      setF({ current: "", next: "", confirm: "" });
      if (first) window.location.href = safeNextPath(sp.get("next"));
      else setMsg({ ok: true, text: "Password changed. Your other sessions were signed out." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <div className="page">
      <header className="page-head">
        <h1>Your account</h1>
        <p className="muted">{first ? "Choose a new password before you continue." : "Change the password for your Sightline local account. SSO users manage passwords at their identity provider."}</p>
      </header>
      {msg && <div className={msg.ok ? "notice" : "notice error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
      <form className="panel" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="field"><span className="field-label">Current password</span><input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>
        <label className="field"><span className="field-label">New password (12+ characters)</span><input type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
        <label className="field"><span className="field-label">Confirm new password</span><input type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></label>
        <button type="submit" className="button primary">Change password</button>
      </form>
      <MfaPanel />
    </div>
  );
}
