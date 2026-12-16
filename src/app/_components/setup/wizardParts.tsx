"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isValidRoleArn, type ProbeResult } from "@/lib/setup/state";

export function ProbeTable({ probes, caption }: { probes: ProbeResult[]; caption: string }) {
  return (
    <div className="table-scroll">
      <table className="probe-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Permission</th>
            <th scope="col">Result</th>
            <th scope="col">Fix</th>
          </tr>
        </thead>
        <tbody>
          {probes.map((p) => (
            <tr key={p.id} className={`probe-${p.status}`}>
              <th scope="row">
                {p.label}
                {!p.required && <span className="muted small"> (optional)</span>}
                <span className="mono small probe-actions">{p.actions.join(", ")}</span>
              </th>
              <td>
                <span className={`probe-badge probe-badge-${p.status}`}>{p.status === "pass" ? "✓ Pass" : p.status === "fail" ? "✕ Fail" : "– Skipped"}</span>
                {p.detail && <span className="muted small probe-detail">{p.detail}</span>}
              </td>
              <td className="small">{p.status === "fail" ? p.hint : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function WizardSteps<S extends string>({ steps, labels, current, label }: { steps: readonly S[]; labels: Record<S, string>; current: S; label: string }) {
  const idx = steps.indexOf(current);
  return (
    <ol className="wizard-steps" aria-label={label}>
      {steps.map((id, i) => {
        const state = i < idx ? "done" : i === idx ? "current" : "todo";
        return (
          <li key={id} className={`wizard-step ${state}`} aria-current={i === idx ? "step" : undefined}>
            <span className="wizard-step-num" aria-hidden="true">
              {state === "done" ? "✓" : i + 1}
            </span>
            <span>{labels[id]}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** busy/error handling + focus on the step heading whenever the step changes. */
export function useWizard(step: string | undefined) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (!step) return;
    if (first.current) {
      first.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step]);
  const act = useCallback(async <T,>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(label);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      setBusy(null);
    }
  }, []);
  // The heading ref is returned separately so render code never reads a ref-holding object.
  return [{ error, setError, busy, act }, headingRef] as const;
}

/** Generate an ExternalId (shown once), then launch CloudFormation or copy Terraform. */
export function RoleCreationBlock({
  hasExternalId,
  masked,
  busy,
  onIssue,
  role,
  roleLabel,
  showTerraformDetails = true,
}: {
  hasExternalId: boolean;
  masked?: string;
  busy: boolean;
  onIssue: () => Promise<{ externalId: string; quickCreateUrl: string | null } | undefined>;
  role: { scannerPrincipalArn: string; templatePath: string; terraform: string };
  roleLabel: string;
  /** The AWS wizard shows CloudFormation / Terraform / console tabs below instead. */
  showTerraformDetails?: boolean;
}) {
  const [fresh, setFresh] = useState<{ value: string; quickCreateUrl: string | null } | null>(null);
  return (
    <div>
      <p className="small muted">
        List/Describe/Get permissions only; Sightline never writes to your account. Trusted principal: <code className="mono">{role.scannerPrincipalArn}</code>
      </p>
      <div className="wizard-row">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={async () => {
            const r = await onIssue();
            if (r) setFresh({ value: r.externalId, quickCreateUrl: r.quickCreateUrl });
          }}
        >
          {hasExternalId ? "Generate a new External ID" : "Generate External ID"}
        </button>
        {masked && !fresh && (
          <span className="small">
            External ID <code className="mono">{masked}</code> (masked)
          </span>
        )}
      </div>
      {fresh && (
        <div className="notice" role="status">
          <p className="small">
            {showTerraformDetails ? "Your External ID (shown once; afterwards only the last 4 characters):" : "Your External ID (admins can see it again in the role options below):"} <code className="mono" data-testid="external-id">{fresh.value}</code>{" "}
            <button type="button" className="link-button small" onClick={() => void navigator.clipboard?.writeText(fresh.value)}>
              Copy
            </button>
          </p>
          {fresh.quickCreateUrl && showTerraformDetails ? (
            <a className="button primary small" href={fresh.quickCreateUrl} target="_blank" rel="noopener noreferrer">
              Launch the {roleLabel} CloudFormation stack (opens AWS console)
            </a>
          ) : (
            <p className="small muted">
              {showTerraformDetails ? (
                <>
                  One-click launch needs the template hosted over https. Meanwhile deploy <code className="mono">{role.templatePath}</code> with this External ID, or use
                  Terraform below.
                </>
              ) : (
                <>Use one of the options below (CloudFormation, Terraform or the IAM console) with this External ID.</>
              )}
            </p>
          )}
          <button type="button" className="link-button small" onClick={() => setFresh(null)}>
            I&apos;ve saved it, hide it
          </button>
        </div>
      )}
      {showTerraformDetails && (
        <details className="wizard-details">
          <summary>Terraform instead</summary>
          <pre className="code-block" tabIndex={0} aria-label="Terraform snippet">
            {role.terraform}
          </pre>
        </details>
      )}
    </div>
  );
}

export function RoleArnField({ id, label, value, placeholder, onChange, onCommit }: { id: string; label: string; value: string; placeholder: string; onChange: (v: string) => void; onCommit: () => void }) {
  const bad = value !== "" && !isValidRoleArn(value);
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        type="text"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        aria-invalid={bad}
        aria-describedby={`${id}-help`}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onCommit}
      />
      <span id={`${id}-help`} className={`small ${bad ? "field-error" : "muted"}`}>
        {bad ? "That doesn't look like an IAM role ARN." : "Format: arn:aws:iam::<account>:role/<name>"}
      </span>
    </label>
  );
}

export function ScanPhases({ phases, phase, label }: { phases: string[]; phase: number; label: string }) {
  if (phase < 0) return null;
  return (
    <ol className="scan-phases" aria-label={label} aria-live="polite">
      {phases.map((p, i) => (
        <li key={p} className={i < phase ? "done" : i === phase ? "current" : ""}>
          <span aria-hidden="true">{i < phase ? "✓" : i === phase ? "…" : "○"}</span> {p}
          {i === phase && <span className="sr-only"> (in progress)</span>}
        </li>
      ))}
    </ol>
  );
}

export function WizardErrors({ errors }: { errors: Record<string, string> }) {
  const list = Object.entries(errors);
  if (!list.length) return null;
  return (
    <div className="wizard-todo small">
      <p className="wizard-todo-title">To continue:</p>
    <ul className="wizard-errors" aria-live="polite">
      {list.map(([k, v]) => (
        <li key={k}>{v}</li>
      ))}
    </ul>
    </div>
  );
}

/** Splits "a, b\nc" into trimmed values. */
export const splitList = (v: string) =>
  v
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
