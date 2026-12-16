"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { ROLE_KINDS, cloudFormationCli, consoleSteps, launchStackUrl, scannerPrincipalWarning, validateRoleOptions } from "@/lib/setup/role-onboarding";
import { DEFAULT_ENABLE_BEDROCK, prettyJson, rolePermissionPolicies, roleTrustPolicy } from "@/lib/setup/role-policies";

interface RoleKit {
  externalId: string | null;
  scannerPrincipalArn: string;
  scannerPrincipalConfigured: boolean;
  scannerPrincipalKind?: "role" | "user" | "root" | "other" | null;
  region: string;
  appRegion?: string;
  templateUrl: string | null;
}

type Tab = "cloudformation" | "terraform" | "console";
const TABS: { id: Tab; label: string }[] = [
  { id: "cloudformation", label: "CloudFormation" },
  { id: "terraform", label: "Terraform" },
  { id: "console", label: "Manual (IAM console)" },
];

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="link-button small"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
      aria-label={`${label}: copy to clipboard`}
    >
      {done ? "Copied" : label}
    </button>
  );
}

function CopyBlock({ title, text, language }: { title: string; text: string; language?: string }) {
  return (
    <div className="copy-block">
      <div className="copy-block-head">
        <strong className="small">{title}</strong>
        <CopyButton text={text} />
      </div>
      <pre className="code-block" tabIndex={0} aria-label={title} data-language={language}>
        {text}
      </pre>
    </div>
  );
}

/**
 * Three ways to create the read-only role: CloudFormation (Launch stack when a
 * public S3 template URL is configured, Download template, CLI), Terraform,
 * and manual IAM console steps. Policies come from the CloudFormation template.
 * `freshExternalId` is the value returned by "Generate External ID" in this
 * session; otherwise the stored one is loaded from the admin-only role kit.
 */
export function RoleOnboardingOptions({
  terraform,
  freshExternalId,
  hasExternalId,
  module = "aws",
}: {
  terraform: string;
  freshExternalId?: string | null;
  hasExternalId: boolean;
  module?: "aws" | "llm";
}) {
  const [tab, setTab] = useState<Tab>("cloudformation");
  const [kit, setKit] = useState<RoleKit | null>(null);
  const [kitError, setKitError] = useState<string | null>(null);
  const llm = module === "llm";
  const kind = ROLE_KINDS[module];
  // The dedicated Bedrock role has no EnableBedrock parameter: it is Bedrock-only by design.
  const [bedrock, setBedrock] = useState(llm ? true : DEFAULT_ENABLE_BEDROCK);
  const [logsBucket, setLogsBucket] = useState("");
  const baseId = useId();

  useEffect(() => {
    let live = true;
    fetch(`/api/setup/${module}/role-kit`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(r.status === 403 ? "Only admins can see the role setup details." : `Could not load role setup details (${r.status})`);
        return (await r.json()) as RoleKit;
      })
      .then((k) => live && setKit(k))
      .catch((e: unknown) => live && setKitError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [module, hasExternalId, freshExternalId]);

  const externalId = freshExternalId ?? kit?.externalId ?? "";
  const scanner = kit?.scannerPrincipalArn ?? "";
  const region = kit?.region ?? kit?.appRegion ?? "us-east-1";
  const opts = useMemo(
    () => ({ externalId, scannerPrincipalArn: scanner, enableBedrock: bedrock, bedrockInvocationLogBucket: logsBucket.trim() }),
    [externalId, scanner, bedrock, logsBucket]
  );
  const launch = kit?.templateUrl ? launchStackUrl({ ...opts, templateUrl: kit.templateUrl, region, module }) : null;
  const cli = cloudFormationCli({ ...opts, region, module });
  const trust = prettyJson(roleTrustPolicy(opts, module));
  const policies = rolePermissionPolicies(opts, module);
  const steps = consoleSteps(opts, module);
  const problems = validateRoleOptions(opts);
  const downloadHref = `/api/setup/${module}/role-template?bedrock=${bedrock ? 1 : 0}${logsBucket.trim() ? `&logsBucket=${encodeURIComponent(logsBucket.trim())}` : ""}`;

  return (
    <div className="role-onboarding">
      <div className="tabs" role="tablist" aria-label={llm ? "How to create the Bedrock read-only role" : "How to create the read-only role"}>
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${baseId}-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`${baseId}-panel-${t.id}`}
            className={`tab${tab === t.id ? " selected" : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {kitError && <p className="small field-error">{kitError}</p>}
      {kit && !externalId && <p className="small muted">Generate an External ID above first; it is filled into every option below.</p>}
      {kit && scannerPrincipalWarning(kit.scannerPrincipalKind) && (
        <p className="small notice warn" role="alert" data-testid="root-principal-warning">
          <strong>Root account credentials detected.</strong> {scannerPrincipalWarning(kit.scannerPrincipalKind)}
        </p>
      )}
      {kit && !kit.scannerPrincipalConfigured && (
        <p className="small notice warn" role="status">
          Sightline couldn&apos;t work out which AWS identity it runs as, so the trusted principal is left as a placeholder. Give the server AWS credentials (for example mount
          your <code>~/.aws</code> and set <code>AWS_PROFILE</code>), or set <code>SIGHTLINE_SCANNER_PRINCIPAL_ARN</code>, then reload.
        </p>
      )}
      {problems.map((p) => (
        <p key={p} className="small field-error">
          {p}
        </p>
      ))}

      {tab !== "terraform" && (
        <fieldset className="wizard-fieldset role-options">
          <legend>Role options (same as the template parameters)</legend>
          {!llm && (
          <label className="check-pill">
            <input type="checkbox" checked={bedrock} onChange={(e) => setBedrock(e.target.checked)} />
            <span>Include read-only Bedrock listing (EnableBedrock, default on) for the LLM module</span>
          </label>
          )}
          <label className="field">
            <span className="field-label">Optional: Bedrock invocation-log bucket (BedrockInvocationLogBucket)</span>
            <input type="text" value={logsBucket} onChange={(e) => setLogsBucket(e.target.value)} placeholder="my-bedrock-logs" autoComplete="off" spellCheck={false} />
          </label>
        </fieldset>
      )}

      <div role="tabpanel" id={`${baseId}-panel-cloudformation`} aria-labelledby={`${baseId}-tab-cloudformation`} hidden={tab !== "cloudformation"} className="tab-panel">
        <ol className="onboarding-list">
          <li>
            <strong>Create the stack.</strong> Pick one:
            <div className="onboarding-choices">
              {launch ? (
                <div>
                  <a className="button primary small" href={launch} target="_blank" rel="noopener noreferrer">
                    Launch stack (opens the CloudFormation console)
                  </a>
                  <p className="small muted">Opens quick-create with the External ID and scanner principal filled in. Review, tick the IAM capability acknowledgement, and create.</p>
                </div>
              ) : (
                <p className="small muted">
                  One-click <em>Launch stack</em> appears when <code>SIGHTLINE_CFN_TEMPLATE_URL</code> is set to a public https S3 URL of the template. Use the download or CLI instead.
                </p>
              )}
              <div>
                <a className="button small" href={downloadHref} download={kind.fileName}>
                  Download template
                </a>
                <p className="small muted">
                  The template with your External ID and scanner principal as defaults. In CloudFormation → Create stack → Upload a template file. The file contains the External ID; keep it private.
                </p>
              </div>
              <div>
                <p className="small muted">
                  Save the downloaded <code>{kind.fileName}</code> first, then run this from the folder you saved it in (the command reads <code>--template-file {kind.fileName}</code>).
                  It creates the stack in <code>{region}</code>.
                </p>
                <CopyBlock title="Or use the AWS CLI" text={cli} language="bash" />
              </div>
            </div>
          </li>
          <li>
            <strong>Copy the RoleArn output</strong> from the stack&apos;s Outputs tab (the CLI prints it too) and paste it into the Role ARN field below.
          </li>
        </ol>
      </div>

      <div role="tabpanel" id={`${baseId}-panel-terraform`} aria-labelledby={`${baseId}-tab-terraform`} hidden={tab !== "terraform"} className="tab-panel">
        <p className="small muted">
          Pass the External ID as <code>TF_VAR_sightline_external_id</code> (never commit it), run <code>terraform apply</code>, then paste the <code>sightline_role_arn</code> output below.
        </p>
        <CopyBlock title="Terraform" text={terraform} language="hcl" />
      </div>

      <div role="tabpanel" id={`${baseId}-panel-console`} aria-labelledby={`${baseId}-tab-console`} hidden={tab !== "console"} className="tab-panel">
        <ol className="onboarding-steps">
          {steps.map((s) => (
            <li key={s.title}>
              <strong>{s.title}</strong>
              {s.body.map((b) => (
                <p key={b} className="small">
                  {b}
                </p>
              ))}
              {s.values?.map((v) => (
                <p key={v.label} className="small copy-value">
                  {v.label}: <code className="mono">{v.value}</code> <CopyButton text={v.value} />
                </p>
              ))}
            </li>
          ))}
        </ol>
        <CopyBlock title="Trust policy (Trust relationships tab)" text={trust} language="json" />
        {policies.map((p) => (
          <CopyBlock key={p.name} title={`Permissions policy: ${p.name}`} text={prettyJson(p.document)} language="json" />
        ))}
      </div>
    </div>
  );
}
