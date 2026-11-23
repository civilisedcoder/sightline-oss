"use client";

import { useState } from "react";
import type { PublicUser } from "@/lib/auth/users";
import { api } from "./api";
import { useLoadEffect } from "@/app/_components/product/hooks";

const ROLES = ["viewer", "editor", "admin"] as const;

/** Local accounts: email + password users with a role (alternative or addition to SSO). */
export function UsersAdmin() {
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [n, setN] = useState({ email: "", name: "", role: "viewer" as (typeof ROLES)[number], password: "" });
  const load = async () => setUsers((await api<{ users: PublicUser[] }>("/api/admin/users")).users);
  useLoadEffect(() => load().catch((e: Error) => setMsg({ ok: false, text: e.message })), []);
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try {
      await fn();
      await load();
      setMsg({ ok: true, text: ok });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const patch = (u: PublicUser, body: Record<string, unknown>, ok: string) => act(() => api(`/api/admin/users/${u.id}`, { method: "PATCH", body }), ok);

  return (
    <section className="panel">
      <h2 className="panel-title">Local accounts</h2>
      <p className="muted small">People who sign in with email and password. Passwords are scrypt-hashed and never shown. Changing a role, disabling or resetting a password signs that person out everywhere. Five wrong passwords lock the email for 15 minutes.</p>
      {msg && <div className={msg.ok ? "notice" : "notice error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
      <table className="data-table">
        <thead><tr><th scope="col">Email</th><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Last login</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>{u.email}</td>
              <td>{u.name ?? "—"}</td>
              <td>
                <select value={u.role} aria-label={`Role for ${u.email}`} onChange={(e) => void patch(u, { role: e.target.value }, "Role updated.")}>
                  {ROLES.map((r) => <option key={r}>{r}</option>)}
                </select>
              </td>
              <td>{u.disabled ? "Disabled" : u.mustChangePassword ? "Must change password" : "Active"}{u.mfaEnabled ? " · MFA on" : ""}</td>
              <td className="small muted">{u.lastLoginAt?.slice(0, 16).replace("T", " ") ?? "never"}</td>
              <td>
                <button type="button" className="link-button small" onClick={() => void patch(u, { disabled: !u.disabled }, u.disabled ? "Enabled." : "Disabled.")}>{u.disabled ? "Enable" : "Disable"}</button>{" "}
                <button type="button" className="link-button small" onClick={() => { const p = window.prompt(`New temporary password for ${u.email} (12+ characters)`); if (p) void patch(u, { password: p, mustChangePassword: true }, "Password reset; they must change it at next login."); }}>Reset password</button>{" "}
                {u.mfaEnabled && <><button type="button" className="link-button small" onClick={() => { if (window.confirm(`Turn off two-factor authentication for ${u.email}? They will be signed out and can enrol again.`)) void patch(u, { resetMfa: true }, "MFA reset."); }}>Reset MFA</button>{" "}</>}
                <button type="button" className="link-button small" onClick={() => { if (window.confirm(`Delete ${u.email}?`)) void act(() => api(`/api/admin/users/${u.id}`, { method: "DELETE" }), "Deleted."); }}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3 className="panel-title">Add a user</h3>
      <div className="cost-controls">
        <label className="field"><span className="field-label">Email</span><input type="email" value={n.email} onChange={(e) => setN({ ...n, email: e.target.value })} autoComplete="off" /></label>
        <label className="field"><span className="field-label">Name</span><input value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} /></label>
        <label className="field">
          <span className="field-label">Role</span>
          <select value={n.role} onChange={(e) => setN({ ...n, role: e.target.value as typeof n.role })}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select>
        </label>
        <label className="field"><span className="field-label">Temporary password (12+)</span><input type="password" value={n.password} onChange={(e) => setN({ ...n, password: e.target.value })} autoComplete="new-password" /></label>
      </div>
      <button type="button" className="button primary" onClick={() => void act(async () => { await api("/api/admin/users", { method: "POST", body: { ...n, mustChangePassword: true } }); setN({ email: "", name: "", role: "viewer", password: "" }); }, "User created. Share the temporary password privately; they must change it at first login.")}>
        Add user
      </button>
    </section>
  );
}
