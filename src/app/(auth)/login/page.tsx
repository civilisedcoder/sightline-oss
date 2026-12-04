"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useEffect, useState } from "react";
import { safeNextPath } from "@/lib/auth/route-access";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNextPath(params.get("next"));
  const setupRequired = params.get("setup") === "1";

  // First run: until an admin account exists, the front door is "Set your admin password".
  useEffect(() => {
    fetch("/api/auth/setup", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { needsSetup?: boolean } | null) => {
        if (d?.needsSetup) router.replace("/setup/admin");
      })
      .catch(() => undefined);
  }, [router]);

  const [mode, setMode] = useState<"password" | "secret">("password");
  const [secret, setSecret] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [sso, setSso] = useState<{ enabled: boolean; provider: string | null; localLogin: boolean } | null>(null);
  useEffect(() => {
    fetch("/api/auth/oidc/login?check=1")
      .then((r) => (r.ok ? r.json() : null))
      .then(setSso)
      .catch(() => setSso(null));
  }, []);
  const [saml, setSaml] = useState<{ enabled: boolean; label: string | null } | null>(null);
  useEffect(() => {
    fetch("/api/auth/saml/login?check=1")
      .then((r) => (r.ok ? r.json() : null))
      .then(setSaml)
      .catch(() => setSaml(null));
  }, []);
  const ssoError = params.get("error");

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = challenge
        ? await fetch("/api/auth/mfa/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(useRecovery ? { challenge, recoveryCode: code } : { challenge, code }) })
        : await fetch("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(mode === "password" ? { email, password } : { secret }),
          });
      const data = (await res.json()) as { error?: string; detail?: string; mustChangePassword?: boolean; mfaRequired?: boolean; challenge?: string; mfaSetupRequired?: boolean };
      if (!res.ok) {
        if (challenge && res.status === 401 && /expired/i.test(data.error ?? "")) setChallenge(null);
        setError(data.detail ?? data.error ?? `Login failed (${res.status})`);
        return;
      }
      if (data.mfaRequired && data.challenge) {
        setChallenge(data.challenge);
        setPassword("");
        return;
      }
      router.push(data.mustChangePassword ? `/account?first=1&next=${encodeURIComponent(next)}` : data.mfaSetupRequired ? `/account?mfa=1` : next);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="auth-card" aria-labelledby="login-title">
      <h1 id="login-title">Sign in to Sightline</h1>
      <p className="muted auth-sub">{challenge ? "Enter the code from your authenticator app." : "Use your Sightline account to continue."}</p>

      {setupRequired && (
        <div className="notice error" role="status">
          Set <code>SIGHTLINE_API_SECRET</code> (it signs sessions) and restart Sightline, then reload this page.
        </div>
      )}

      {ssoError && (
        <div className="notice error" role="alert">
          <strong>Sign-in failed:</strong> {ssoError === "not-authorised" ? "your account has no Sightline role. Ask an admin to add you." : ssoError.replace(/-/g, " ")}
        </div>
      )}
      {(sso?.enabled || saml?.enabled) && (
        <div className="auth-sso">
          {sso?.enabled && (
            <a className="button primary auth-submit" href={`/api/auth/oidc/login?next=${encodeURIComponent(next)}`}>
              Sign in with {sso.provider ?? "SSO"}
            </a>
          )}
          {saml?.enabled && (
            <a className="button primary auth-submit" href={`/api/auth/saml/login?next=${encodeURIComponent(next)}`}>
              Sign in with {saml.label ?? "SAML SSO"}
            </a>
          )}
          <div className="auth-divider" role="presentation">
            or
          </div>
        </div>
      )}

      <form onSubmit={(e) => void onSubmit(e)} aria-label={mode === "password" ? "Sign in with email and password" : "Sign in with the API secret"}>
        {challenge ? (
          <label className="field">
            <span>{useRecovery ? "Recovery code" : "Authenticator code"}</span>
            <input value={code} onChange={(e) => setCode(e.target.value)} inputMode={useRecovery ? "text" : "numeric"} autoComplete="one-time-code" autoFocus required />
            <button type="button" className="link-button small" onClick={() => { setUseRecovery(!useRecovery); setCode(""); }}>{useRecovery ? "Use your authenticator app" : "Use a recovery code"}</button>
          </label>
        ) : mode === "password" ? (
          <>
            <label className="field">
              <span>Email</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required disabled={setupRequired} autoFocus />
            </label>
            <label className="field">
              <span>Password</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required disabled={setupRequired} />
            </label>
          </>
        ) : (
          <label className="field">
            <span>API secret</span>
            <input
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="SIGHTLINE_API_SECRET"
              autoComplete="current-password"
              required
              disabled={setupRequired}
            />
          </label>
        )}
        {error && (
          <div className="notice error" role="alert">
            {error}
          </div>
        )}
        <button type="submit" className="button primary auth-submit" disabled={busy || setupRequired}>
          {busy ? "Signing in…" : challenge ? "Verify" : "Sign in"}
        </button>
        {!challenge && (
          <div className="auth-links small">
            <button type="button" className="link-button small" onClick={() => { setMode(mode === "password" ? "secret" : "password"); setError(null); }}>
              {mode === "password" ? "Use the API secret instead" : "Use email and password"}
            </button>
          </div>
        )}
      </form>
    </section>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<section className="auth-card"><h1>Sign in to Sightline</h1><p className="muted">Loading…</p></section>}>
      <LoginForm />
    </Suspense>
  );
}
