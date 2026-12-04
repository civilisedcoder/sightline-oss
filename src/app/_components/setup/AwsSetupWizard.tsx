"use client";

import { useEffect, useState } from "react";
import { AWS_PERMISSION_CATALOGUE, CE_ENABLE_HINT } from "@/lib/setup/probes";
import { AWS_SETUP_STEPS, SETUP_REGIONS, isValidAccountId, isValidOuId, isValidRoleArn, validateAwsStep, type AwsSetupPatch, type AwsSetupStep } from "@/lib/setup/state";
import type { AwsSetupApi, AwsSetupStatus } from "./types";
import { ProbeTable, RoleArnField, RoleCreationBlock, ScanPhases, WizardErrors, WizardSteps, splitList, useWizard } from "./wizardParts";
import { CurSetupCard } from "./CurSetupCard";
import { RoleOnboardingOptions } from "./RoleOnboardingOptions";

const LABELS: Record<AwsSetupStep, string> = { role: "Read-only role", scope: "Regions & scope", test: "Permission test", scan: "First AWS scan" };
const PHASES = ["Assuming the read-only role", "Scanning regions", "Checking idle and oversized resources", "Reading Cost Explorer", "Ranking AWS savings"];

/**
 * AWS module guide (standalone). Server-persisted and resumable (live api), or
 * a walkthrough on fake data (demo api). Never touches the LLM module.
 */
export function AwsSetupWizard({ api, onFinished, onExit, demo = false }: { api: AwsSetupApi; onFinished: () => void; onExit: () => void; demo?: boolean }) {
  const [status, setStatus] = useState<AwsSetupStatus | null>(null);
  const [arn, setArn] = useState("");
  const [orgText, setOrgText] = useState({ include: "", exclude: "", ouIds: "" });
  const [phase, setPhase] = useState(-1);
  const [tested, setTested] = useState<{ ok: boolean; accountId?: string } | null>(null);
  const [freshExternalId, setFreshExternalId] = useState<string | null>(null);
  const [w, headingRef] = useWizard(status?.state.step);

  useEffect(() => {
    api
      .status()
      .then((s) => {
        setStatus(s);
        setArn(s.state.roleArn ?? "");
        setOrgText({ include: s.state.org.include.join(", "), exclude: s.state.org.exclude.join(", "), ouIds: s.state.org.ouIds.join(", ") });
      })
      .catch((e) => w.setError(e instanceof Error ? e.message : String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  if (!status) return w.error ? <div className="notice error" role="alert">{w.error}</div> : <div className="empty-state">Loading AWS setup…</div>;
  const s = status.state;
  // Pre-select a sensible default until the admin chooses (not saved until Continue).
  const shownMode = s.mode ?? status.suggestedMode ?? undefined;
  const step = s.step;
  const idx = AWS_SETUP_STEPS.indexOf(step);
  const v = validateAwsStep(step, { ...s, mode: shownMode });
  const patch = (p: AwsSetupPatch) => w.act("save", async () => setStatus(await api.patch(p)));
  const refresh = async () => setStatus(await api.status());
  const busy = w.busy !== null;

  const scan = async () => {
    setPhase(0);
    const t = setInterval(() => setPhase((p) => Math.min(p + 1, PHASES.length - 1)), demo ? 450 : 1500);
    const r = await w.act("scan", () => api.scan());
    clearInterval(t);
    if (!r) return setPhase(-1);
    setPhase(PHASES.length);
    onFinished();
  };

  const orgList = (key: "include" | "exclude" | "ouIds", ok: (x: string) => boolean) => {
    const vals = splitList(orgText[key]);
    const bad = vals.filter((x) => !ok(x));
    return { vals, bad };
  };

  return (
    <div className="wizard" data-module="aws">
      <WizardSteps steps={AWS_SETUP_STEPS} labels={LABELS} current={step} label="AWS setup steps" />
      <section className="panel wizard-body" aria-labelledby="wizard-heading">
        <h2 id="wizard-heading" ref={headingRef} tabIndex={-1} className="wizard-heading">
          Step {idx + 1} of {AWS_SETUP_STEPS.length}: {LABELS[step]}
        </h2>
        <div aria-live="polite" className="sr-only">
          {w.busy ? `Working: ${w.busy}` : ""}
        </div>
        {w.error && (
          <div className="notice error" role="alert">
            {w.error}
          </div>
        )}

        {step === "role" && (
          <div className="wizard-stack">
            <fieldset className="wizard-fieldset">
              <legend>1. Where does Sightline run?</legend>
              <div className="choice-row">
                {(
                  [
                    ["in-account", "In your AWS account", "Sightline runs in your account (ECS/EC2). Its task role assumes the read-only role."],
                    ["saas", "SaaS (cross-account role)", "Sightline's scanner assumes a read-only role in your account with an External ID."],
                  ] as const
                ).map(([value, label, help]) => (
                  <label key={value} className={`choice-card${shownMode === value ? " selected" : ""}`}>
                    <input type="radio" name="aws-mode" value={value} checked={shownMode === value} onChange={() => void patch({ mode: value, enabled: true })} />
                    <span>
                      <strong>{label}</strong>
                      <span className="muted small block">{help}</span>
                    </span>
                  </label>
                ))}
              </div>
              {!s.mode && status.suggestedMode === "saas" && (
                <p className="small muted" data-testid="suggested-mode">
                  Suggested: SaaS (cross-account role), because Sightline&apos;s own AWS identity is an IAM user or it isn&apos;t running on ECS/EC2. Saved when you continue.
                </p>
              )}
            </fieldset>
            <div>
              <h3 className="wizard-sub">2. External ID and read-only role</h3>
              <RoleCreationBlock
                hasExternalId={s.hasExternalId}
                masked={s.externalIdMasked}
                busy={busy}
                role={status.role}
                roleLabel="SightlineReadOnly"
                showTerraformDetails={false}
                onIssue={() =>
                  w.act("external id", async () => {
                    const r = await api.issueExternalId();
                    setFreshExternalId(r.externalId);
                    await refresh();
                    return r;
                  })
                }
              />
              <RoleOnboardingOptions terraform={status.role.terraform} freshExternalId={freshExternalId} hasExternalId={s.hasExternalId} />
            </div>
            <RoleArnField
              id="aws-role-arn"
              label="3. Role ARN (from the stack output)"
              value={arn}
              placeholder="arn:aws:iam::123456789012:role/SightlineReadOnly"
              onChange={setArn}
              onCommit={() => arn !== (s.roleArn ?? "") && void patch({ roleArn: arn })}
            />
          </div>
        )}

        {step === "scope" && (
          <div className="wizard-stack">
            <fieldset className="wizard-fieldset">
              <legend>Regions to scan</legend>
              <div className="region-grid">
                {SETUP_REGIONS.map((r) => (
                  <label key={r} className="check-pill">
                    <input type="checkbox" checked={s.regions.includes(r)} onChange={(e) => void patch({ regions: e.target.checked ? [...s.regions, r] : s.regions.filter((x) => x !== r) })} />
                    <span className="mono">{r}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="wizard-fieldset">
              <legend>Scope</legend>
              <div className="choice-row">
                {(
                  [
                    ["account", "This account", "Scan the account that owns the role."],
                    ["organization", "AWS Organization", "Role in the management or delegated-admin account; each member account has a read-only member role."],
                  ] as const
                ).map(([value, label, help]) => (
                  <label key={value} className={`choice-card${s.scope === value ? " selected" : ""}`}>
                    <input type="radio" name="aws-scope" value={value} checked={s.scope === value} onChange={() => void patch({ scope: value })} />
                    <span>
                      <strong>{label}</strong>
                      <span className="muted small block">{help}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            {s.scope === "organization" && (
              <fieldset className="wizard-fieldset" data-testid="org-filters">
                <legend>Organisation filters</legend>
                <p className="small muted">Leave everything empty to scan every active member account. Nested OUs are included.</p>
                <div className="wizard-grid">
                  <label className="field">
                    <span className="field-label">Member role name</span>
                    <input type="text" defaultValue={s.org.memberRoleName} onBlur={(e) => e.target.value !== s.org.memberRoleName && void patch({ org: { memberRoleName: e.target.value } })} />
                  </label>
                  {(
                    [
                      ["ouIds", "Only these OUs / roots", "ou-ab12-cdef3456, r-ab12", isValidOuId],
                      ["include", "Only these accounts", "111111111111, 222222222222", isValidAccountId],
                      ["exclude", "Exclude accounts", "333333333333", isValidAccountId],
                    ] as const
                  ).map(([key, label, ph, ok]) => {
                    const { vals, bad } = orgList(key, ok);
                    return (
                      <label key={key} className="field">
                        <span className="field-label">{label}</span>
                        <input
                          type="text"
                          value={orgText[key]}
                          placeholder={ph}
                          aria-invalid={bad.length > 0}
                          aria-describedby={`org-${key}-help`}
                          onChange={(e) => setOrgText({ ...orgText, [key]: e.target.value })}
                          onBlur={() => bad.length === 0 && void patch({ org: { [key]: vals } })}
                        />
                        <span id={`org-${key}-help`} className={`small ${bad.length ? "field-error" : "muted"}`}>
                          {bad.length ? `Not valid: ${bad.join(", ")}` : `${vals.length || "No"} filter${vals.length === 1 ? "" : "s"}`}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            )}
          </div>
        )}

        {step === "test" && (
          <div className="wizard-stack">
            <p className="small muted">Assumes the role and makes one read-only call per permission group, then checks Cost Explorer.</p>
            <div className="wizard-row">
              <button
                type="button"
                className="button primary"
                disabled={busy || !isValidRoleArn(s.roleArn ?? "") || !s.hasExternalId}
                onClick={() =>
                  void w.act("testing permissions", async () => {
                    const r = await api.test();
                    setTested({ ok: r.ok, accountId: r.accountId });
                    await refresh();
                  })
                }
              >
                {w.busy === "testing permissions" ? "Testing…" : s.probes ? "Test again" : "Test permissions"}
              </button>
              {(tested || s.accountId) && (
                <p className={`small ${tested && !tested.ok ? "field-error" : "ok-text"}`} role="status">
                  {tested && !tested.ok ? "Some required permissions are failing. Fix them and test again." : `Connected to account ${tested?.accountId ?? s.accountId}. Connection saved.`}
                </p>
              )}
            </div>
            {s.probes ? (
              <ProbeTable probes={s.probes} caption="AWS permission test results" />
            ) : (
              <ul className="small">
                {AWS_PERMISSION_CATALOGUE.filter((p) => !p.orgOnly || s.scope === "organization").map((p) => (
                  <li key={p.id}>
                    {p.label}
                    {!p.required && " (optional)"}: <span className="mono">{p.actions.join(", ")}</span>
                  </li>
                ))}
              </ul>
            )}
            {s.testedAt && (
              <div className={`notice${s.costExplorerEnabled ? "" : " warn"}`} role="note" data-testid="ce-check">
                <strong>Cost Explorer: {s.costExplorerEnabled ? "enabled" : "not available yet"}.</strong>{" "}
                {s.costExplorerEnabled ? "Savings use your actual billed costs." : CE_ENABLE_HINT}
              </div>
            )}
            {s.testedAt && !demo && <CurSetupCard />}
          </div>
        )}

        {step === "scan" && (
          <div className="wizard-stack">
            <dl className="config-list">
              <div className="config-row">
                <dt>Role</dt>
                <dd>
                  {s.mode === "saas" ? "SaaS role" : "In-account"} · External ID {s.externalIdMasked ?? "—"}
                </dd>
              </div>
              <div className="config-row">
                <dt>Scope</dt>
                <dd>
                  {s.scope === "organization"
                    ? `Organisation (${[s.org.ouIds.length && `${s.org.ouIds.length} OU`, s.org.include.length && `${s.org.include.length} included`, s.org.exclude.length && `${s.org.exclude.length} excluded`].filter(Boolean).join(", ") || "all accounts"})`
                    : `Account ${s.accountId ?? ""}`}
                </dd>
              </div>
              <div className="config-row">
                <dt>Regions</dt>
                <dd className="mono">{s.regions.join(", ")}</dd>
              </div>
              <div className="config-row">
                <dt>Cost Explorer</dt>
                <dd>{s.costExplorerEnabled ? "Enabled" : "Not yet (list-price estimates until enabled)"}</dd>
              </div>
            </dl>
            <p className="small muted">This scan runs the AWS checks only. It doesn&apos;t collect LLM spend; set that up separately in the LLM module.</p>
            <ScanPhases phases={PHASES} phase={phase} label="First AWS scan progress" />
          </div>
        )}

        {step !== "scan" && <WizardErrors errors={v.errors} />}

        <div className="wizard-nav">
          {idx > 0 && (
            <button type="button" className="button" disabled={busy} onClick={() => void patch({ step: AWS_SETUP_STEPS[idx - 1] })}>
              Back
            </button>
          )}
          <button type="button" className="link-button small" disabled={busy} onClick={() => (demo ? onExit() : void patch({ dismissed: true }).then(onExit))}>
            {demo ? "Exit walkthrough" : "Finish later"}
          </button>
          {step !== "scan" ? (
            <button type="button" className="button primary" disabled={busy || !v.ok} aria-disabled={!v.ok} onClick={() => void patch({ step: AWS_SETUP_STEPS[idx + 1], enabled: true, ...(!s.mode && shownMode ? { mode: shownMode } : {}) })}>
              Continue
            </button>
          ) : (
            <button type="button" className="button primary" disabled={busy || !v.ok} onClick={() => void scan()}>
              {w.busy === "scan" ? "Scanning…" : "Run first AWS scan"}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
