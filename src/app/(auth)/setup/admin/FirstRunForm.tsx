"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";

export function FirstRunForm({ authConfigured }: { authConfigured: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = confirm !== "" && confirm !== password;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError("The passwords don't match");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, name: name || undefined, password, confirmPassword: confirm }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; detail?: string; mfaSetupRequired?: boolean };
      if (res.status === 409) {
        router.replace("/login");
        return;
      }
      if (!res.ok) {
        setError(data.detail ?? data.error ?? `Setup failed (${res.status})`);
        return;
      }
      router.replace(data.mfaSetupRequired ? "/account?mfa=1" : "/app");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="auth-card" aria-labelledby="setup-title">
      <h1 id="setup-title">Set your admin password</h1>
      <p className="muted auth-sub">Welcome to Sightline. Create the first admin account to get started.</p>

      {!authConfigured && (
        <div className="notice error" role="alert">
          Set <code>SIGHTLINE_API_SECRET</code> (it signs sessions) and restart Sightline, then reload this page.
        </div>
      )}

      <form onSubmit={(e) => void onSubmit(e)} aria-label="Create the first admin account">
        <label className="field">
          <span>Admin email</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required autoFocus disabled={!authConfigured} />
        </label>
        <label className="field">
          <span>
            Name <span className="muted small">(optional)</span>
          </span>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={100} disabled={!authConfigured} />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={12} maxLength={256} required aria-describedby="pw-help" disabled={!authConfigured} />
          <span id="pw-help" className="muted small">
            At least 12 characters. A few random words works well.
          </span>
        </label>
        <label className="field">
          <span>Confirm password</span>
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required aria-invalid={mismatch} disabled={!authConfigured} />
          {mismatch && <span className="field-error small">The passwords don&apos;t match</span>}
        </label>
        {error && (
          <div className="notice error" role="alert">
            {error}
          </div>
        )}
        <button type="submit" className="button primary auth-submit" disabled={busy || !authConfigured || mismatch}>
          {busy ? "Creating admin…" : "Create admin and continue"}
        </button>
      </form>
    </section>
  );
}
