"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useEffect, useState } from "react";
import { safeNextPath } from "@/lib/auth/route-access";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNextPath(params.get("next"));
  const setupRequired = params.get("setup") === "1";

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
    <main id="main">
      <h1>Login</h1>
      <p className="subtitle">
        Sign in with your Sightline account, SSO, or the{" "}
        <code>SIGHTLINE_API_SECRET</code> (local admin). APIs also accept{" "}
        <code>Authorization: Bearer …</code> or{" "}
        <code>x-sightline-secret</code>.
      </p>

      {setupRequired && (
        <div className="card" role="status">
          <strong>Auth not configured</strong>
          <p className="fix">
            Set <code>SIGHTLINE_API_SECRET</code> in your environment, restart
            the app, then return here. Example:{" "}
            <code>export SIGHTLINE_API_SECRET=$(openssl rand -hex 32)</code>
          </p>
        </div>
      )}

      {ssoError && (
        <div className="card" role="alert">
          <strong>Sign-in failed:</strong> {ssoError === "not-authorised" ? "your account has no Sightline role. Ask an admin to add you." : ssoError.replace(/-/g, " ")}
        </div>
      )}
      {sso?.enabled && (
        <div className="card">
          <a className="button primary" href={`/api/auth/oidc/login?next=${encodeURIComponent(next)}`}>
            Sign in with {sso.provider ?? "SSO"}
          </a>
        </div>
      )}

      {saml?.enabled && (
        <div className="card">
          <a className="button primary" href={`/api/auth/saml/login?next=${encodeURIComponent(next)}`}>
            Sign in with {saml.label ?? "SAML SSO"}
          </a>
        </div>
      )}

      <form className="card" onSubmit={(e) => void onSubmit(e)} aria-label={mode === "password" ? "Sign in with email and password" : "Sign in with the API secret"}>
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
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required disabled={setupRequired} />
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
        <div className="toolbar">
          <button type="submit" disabled={busy || setupRequired}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <button type="button" className="link-button" onClick={() => { setMode(mode === "password" ? "secret" : "password"); setError(null); }}>
            {mode === "password" ? "Use the API secret instead" : "Use email and password"}
          </button>
          <Link className="button" href="/">
            Home
          </Link>
        </div>
      </form>

      {error && (
        <div className="card" role="alert">
          <strong>Error:</strong> {error}
        </div>
      )}
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<main><h1>Login</h1><p className="subtitle">Loading…</p></main>}>
      <LoginForm />
    </Suspense>
  );
}
