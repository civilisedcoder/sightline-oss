"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import type { ScanResult } from "@/lib/scan-engine";
import { useLoadEffect } from "@/app/_components/product/hooks";

interface OrganizationSettings {
  memberRoleName: string;
  includeAccounts?: string[];
  excludeAccounts?: string[];
  ouIds?: string[];
  organizationId?: string;
  managementAccountId?: string;
}

interface ConnectionPublic {
  id: string;
  kind?: "account" | "organization";
  organization?: OrganizationSettings;
  roleArn: string;
  region: string;
  accountLabel?: string;
  accountId?: string;
  assumedRoleArn?: string;
  createdAt: string;
  updatedAt: string;
  externalIdMasked: string;
}

interface ConnectResponse {
  ok?: boolean;
  connection?: ConnectionPublic;
  error?: string;
  detail?: string;
  hint?: string;
  scannerPrincipalArn?: string;
  organization?: { activeAccounts: number; selectedAccounts: number };
  memberTrustPolicyTemplate?: Record<string, unknown>;
}

interface ConnectStatus {
  active: ConnectionPublic | null;
  connections: ConnectionPublic[];
  scannerPrincipalArn: string;
  trustPolicyTemplate: Record<string, unknown> | null;
  memberTrustPolicyTemplate?: Record<string, unknown> | null;
  defaultMemberRoleName?: string;
}

/** "111111111111, 222222222222" → ["111111111111","222222222222"] (undefined when empty). */
function listInput(value: string): string[] | undefined {
  const parts = value
    .split(/[\s,]+/)
    .map((v) => v.trim())
    .filter(Boolean);
  return parts.length ? parts : undefined;
}

export default function ConnectPage() {
  const [roleArn, setRoleArn] = useState("");
  const [externalId, setExternalId] = useState("");
  const [region, setRegion] = useState("us-east-1");
  const [accountLabel, setAccountLabel] = useState("");
  const [kind, setKind] = useState<"account" | "organization">("account");
  const [memberRoleName, setMemberRoleName] = useState("SightlineReadOnly");
  const [includeAccounts, setIncludeAccounts] = useState("");
  const [excludeAccounts, setExcludeAccounts] = useState("");
  const [ouIds, setOuIds] = useState("");
  const [status, setStatus] = useState<ConnectStatus | null>(null);
  const [connectResult, setConnectResult] = useState<ConnectResponse | null>(null);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    const res = await fetch("/api/connect");
    const data = (await res.json()) as ConnectStatus;
    setStatus(data);
    if (data.active?.id) setSelectedId(data.active.id);
  }, []);

  useLoadEffect(() => loadStatus(), [loadStatus]);

  async function onConnect(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setConnectResult(null);
    setScanResult(null);
    try {
      const res = await fetch("/api/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          roleArn,
          externalId,
          region,
          accountLabel: accountLabel || undefined,
          ...(kind === "organization"
            ? {
                memberRoleName: memberRoleName || undefined,
                includeAccounts: listInput(includeAccounts),
                excludeAccounts: listInput(excludeAccounts),
                ouIds: listInput(ouIds),
              }
            : {}),
        }),
      });
      const data = (await res.json()) as ConnectResponse;
      setConnectResult(data);
      if (!res.ok) {
        setError(data.detail ?? data.error ?? "Connect failed");
      } else {
        setExternalId(""); // clear secret from form after save
        if (data.connection?.id) setSelectedId(data.connection.id);
        await loadStatus();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onScan(connectionId?: string | null) {
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        credentialMode: "saas-assume-role",
        region,
        accountLabel: accountLabel || undefined,
      };
      if (connectionId) {
        body.connectionId = connectionId;
      } else if (roleArn && externalId) {
        body.roleArn = roleArn;
        body.externalId = externalId;
        if (kind === "organization") {
          body.scope = "organization";
          body.memberRoleName = memberRoleName || undefined;
          body.includeAccounts = listInput(includeAccounts);
          body.excludeAccounts = listInput(excludeAccounts);
          body.ouIds = listInput(ouIds);
        }
      } else if (selectedId) {
        body.connectionId = selectedId;
      }

      const res = await fetch("/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.detail ?? data.error ?? `Scan failed (${res.status})`);
      }
      const data = (await res.json()) as ScanResult;
      setScanResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(id: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/connect?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? `Delete failed (${res.status})`);
      }
      if (selectedId === id) setSelectedId(null);
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <h1>Connect AWS</h1>
      <p className="subtitle">
        Sightline only needs read-only access. Choose where it runs: we scan through a role you create, or you run
        it inside your own AWS account. Either way it never changes or deletes anything.
      </p>

      <div className="setup-options">
        <section className="card setup-option" aria-labelledby="setup-saas">
          <p className="setup-kicker">Option 1 · SaaS</p>
          <h2 id="setup-saas">We scan through a read-only role</h2>
          <ol className="setup-steps">
            <li>Create an IAM role in your account with read-only permissions (template below).</li>
            <li>Let Sightline assume it, protected by an External ID only you and Sightline know.</li>
            <li>Paste the role ARN and External ID in the form below, save, and run a scan.</li>
          </ol>
          {status?.scannerPrincipalArn && !status.scannerPrincipalArn.includes("YOUR_") && (
            <p className="meta">
              Trust this Sightline principal: <code>{status.scannerPrincipalArn}</code>
            </p>
          )}
        </section>
        <section className="card setup-option" aria-labelledby="setup-in-account">
          <p className="setup-kicker">Option 2 · In your account</p>
          <h2 id="setup-in-account">Run Sightline inside your AWS account</h2>
          <ol className="setup-steps">
            <li>Deploy the Sightline CloudFormation stack, or apply the Terraform module.</li>
            <li>It creates a read-only scanner role. Nothing outside your account gets access.</li>
            <li>Run scans from your own environment; billing and resource data stay with you.</li>
          </ol>
          <p className="meta">Remove it any time by deleting the stack (or <code>terraform destroy</code>).</p>
          <Link className="button" href="/docs/aws-connection">
            In-account setup guide
          </Link>
        </section>
      </div>

      {status?.active && (
        <div className="card">
          <p className="meta" style={{ margin: 0 }}>
            Active connection: {status.active.accountLabel ?? status.active.accountId} ·{" "}
            {status.active.kind === "organization" ? "organization · " : ""}
            {status.active.region} · External ID {status.active.externalIdMasked}
          </p>
        </div>
      )}

      {status && status.connections.length > 0 && (
        <div className="card">
          <strong>Saved connections</strong>
          <ul style={{ marginBottom: 0 }}>
            {status.connections.map((c) => (
              <li key={c.id} style={{ marginBottom: "0.5rem" }}>
                <label style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
                  <input
                    type="radio"
                    name="connection"
                    checked={selectedId === c.id}
                    onChange={() => setSelectedId(c.id)}
                  />
                  <span>
                    {c.accountLabel ?? c.accountId ?? c.id} ·{" "}
                    {c.kind === "organization" ? (
                      <span className="badge pillar">organization</span>
                    ) : (
                      "account"
                    )}{" "}
                    · {c.region} · ExtID <code>{c.externalIdMasked}</code>
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onScan(c.id)}
                  >
                    Scan
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onDelete(c.id)}
                  >
                    Delete
                  </button>
                </label>
                <span className="meta" style={{ display: "block", marginLeft: "1.5rem" }}>
                  {c.roleArn}
                  {c.organization && (
                    <>
                      {" "}
                      · member role <code>{c.organization.memberRoleName}</code>
                      {c.organization.organizationId ? ` · ${c.organization.organizationId}` : ""}
                      {c.organization.includeAccounts?.length
                        ? ` · include ${c.organization.includeAccounts.join(", ")}`
                        : ""}
                      {c.organization.excludeAccounts?.length
                        ? ` · exclude ${c.organization.excludeAccounts.join(", ")}`
                        : ""}
                      {c.organization.ouIds?.length ? ` · OUs ${c.organization.ouIds.join(", ")}` : ""}
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <form className="card" onSubmit={(e) => void onConnect(e)} aria-labelledby="saas-form-title">
        <h2 id="saas-form-title" className="form-title">Connect a role (SaaS)</h2>
        <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
          <span>Connection type</span>
          <label style={{ marginRight: "1rem" }}>
            <input
              type="radio"
              name="kind"
              checked={kind === "account"}
              onChange={() => setKind("account")}
            />{" "}
            Single account
          </label>
          <label>
            <input
              type="radio"
              name="kind"
              checked={kind === "organization"}
              onChange={() => setKind("organization")}
            />{" "}
            AWS Organization (management / delegated admin)
          </label>
        </fieldset>
        <label className="field">
          <span>{kind === "organization" ? "Org role ARN (management / delegated admin)" : "Role ARN"}</span>
          <input
            value={roleArn}
            onChange={(e) => setRoleArn(e.target.value)}
            placeholder={
              kind === "organization"
                ? "arn:aws:iam::<management-account>:role/SightlineOrgScanner"
                : "arn:aws:iam::123456789012:role/SightlineReadOnly"
            }
            required
          />
        </label>
        <label className="field">
          <span>External ID</span>
          <input
            value={externalId}
            onChange={(e) => setExternalId(e.target.value)}
            placeholder="unique-external-id"
            required
            minLength={8}
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>Region</span>
          <input
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            placeholder="us-east-1"
          />
        </label>
        <label className="field">
          <span>Account label (optional)</span>
          <input
            value={accountLabel}
            onChange={(e) => setAccountLabel(e.target.value)}
            placeholder="prod-payment"
          />
        </label>
        {kind === "organization" && (
          <>
            <label className="field">
              <span>Member role name (assumed in each account)</span>
              <input
                value={memberRoleName}
                onChange={(e) => setMemberRoleName(e.target.value)}
                placeholder={status?.defaultMemberRoleName ?? "SightlineReadOnly"}
              />
            </label>
            <label className="field">
              <span>Include accounts (optional, comma separated; default all ACTIVE)</span>
              <input
                value={includeAccounts}
                onChange={(e) => setIncludeAccounts(e.target.value)}
                placeholder="111111111111, 222222222222"
              />
            </label>
            <label className="field">
              <span>Exclude accounts (optional)</span>
              <input
                value={excludeAccounts}
                onChange={(e) => setExcludeAccounts(e.target.value)}
                placeholder="333333333333"
              />
            </label>
            <label className="field">
              <span>OU / root ids (optional; nested OUs included)</span>
              <input
                value={ouIds}
                onChange={(e) => setOuIds(e.target.value)}
                placeholder="ou-ab12-cdef3456"
              />
            </label>
          </>
        )}
        <div className="toolbar">
          <button type="submit" disabled={busy}>
            {busy ? "Working…" : "Connect / save"}
          </button>
          <button type="button" disabled={busy} onClick={() => void onScan()}>
            Run scan
          </button>
          <Link className="button" href="/aws/findings">
            Findings
          </Link>
        </div>
      </form>

      {error && (
        <div className="card" role="alert">
          <strong>Error:</strong> {error}
          {connectResult?.hint && (
            <p className="fix">{connectResult.hint}</p>
          )}
        </div>
      )}

      {connectResult?.ok && connectResult.connection && (
        <div className="card">
          <strong>Connected &amp; saved</strong>
          <p className="meta">
            id={connectResult.connection.id} · account=
            {connectResult.connection.accountId} · ExtID{" "}
            {connectResult.connection.externalIdMasked}
            {connectResult.organization
              ? ` · ${connectResult.organization.selectedAccounts} of ${connectResult.organization.activeAccounts} ACTIVE accounts selected`
              : ""}
          </p>
        </div>
      )}

      {scanResult && (
        <div className="card">
          <strong>Scan result</strong>
          <p className="meta">
            mode={scanResult.mode} · scope={scanResult.scope ?? "account"} ·
            credentialMode={scanResult.credentialMode} · account={scanResult.accountId}
            {scanResult.scope === "organization"
              ? ` · ${scanResult.accounts?.length ?? 0} accounts (${scanResult.scanRun.counts.accountsFailed ?? 0} failed)`
              : ""}{" "}
            · {scanResult.findings.length} findings
            {scanResult.connectionId ? ` · connectionId=${scanResult.connectionId}` : ""}
          </p>
          <p className="fix">
            View full list on the <Link href="/aws/findings">Findings</Link> page
            (uses active connection when present).
          </p>
          <ul>
            {scanResult.findings.slice(0, 5).map((f) => (
              <li key={f.id}>
                [{f.severity}] {f.title}
              </li>
            ))}
          </ul>
        </div>
      )}

      {kind === "organization" && status?.memberTrustPolicyTemplate != null && (
        <div className="card">
          <strong>Member-account role trust policy</strong>
          <p className="fix">
            Deploy the read-only member role to every account (a CloudFormation StackSet works well). It trusts the
            organisation role above with the same External ID.
          </p>
          <pre className="code-block">
            {JSON.stringify(status.memberTrustPolicyTemplate, null, 2)}
          </pre>
        </div>
      )}

      {status?.trustPolicyTemplate != null && (
        <div className="card">
          <strong>Role trust policy</strong>
          <p className="fix">
            Attach this trust policy to the read-only role you create. Replace <code>{"{{EXTERNAL_ID}}"}</code> with
            your External ID.
          </p>
          <pre className="code-block">
            {JSON.stringify(status.trustPolicyTemplate, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
