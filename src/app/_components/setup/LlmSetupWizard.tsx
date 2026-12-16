"use client";

import { useEffect, useState } from "react";
import { BEDROCK_PERMISSION_CATALOGUE, TAG_ACTIVATION_GUIDE } from "@/lib/setup/probes";
import { BEDROCK_REGIONS, LLM_SETUP_STEPS, LLM_SPEND_SOURCES, isValidRoleArn, validateLlmStep, type LlmSetupPatch, type LlmSetupStep } from "@/lib/setup/state";
import type { ExplainerInput, LlmSetupApi, LlmSetupStatus } from "./types";
import { RoleOnboardingOptions } from "./RoleOnboardingOptions";
import { ProbeTable, RoleArnField, RoleCreationBlock, ScanPhases, WizardErrors, WizardSteps, splitList, useWizard } from "./wizardParts";

const LABELS: Record<LlmSetupStep, string> = { source: "Spend source", connect: "Connect Bedrock", attribution: "Attribution", preferences: "Budget & explainer", scan: "First LLM scan" };
const PHASES = ["Assuming the Bedrock read-only role", "Reading Bedrock spend (Cost Explorer)", "Reading token volume (CloudWatch)", "Attributing by inference-profile tags", "Forecasting and ranking LLM savings"];

/**
 * LLM module guide (standalone). Works with the AWS module disabled: Bedrock
 * gets its own dedicated read-only role; reusing the AWS module's role is only
 * offered when that module is already connected.
 */
export function LlmSetupWizard({ api, onFinished, onExit, demo = false }: { api: LlmSetupApi; onFinished: () => void; onExit: () => void; demo?: boolean }) {
  const [status, setStatus] = useState<LlmSetupStatus | null>(null);
  const [arn, setArn] = useState("");
  const [tagText, setTagText] = useState("");
  const [budget, setBudget] = useState("");
  const [explainer, setExplainer] = useState<ExplainerInput & { saved?: string }>({ provider: "bedrock" });
  const [phase, setPhase] = useState(-1);
  const [freshExternalId, setFreshExternalId] = useState<string | null>(null);
  const [w, headingRef] = useWizard(status?.state.step);

  useEffect(() => {
    api
      .status()
      .then((s) => {
        setStatus(s);
        setArn(s.state.bedrock.roleArn ?? "");
        setTagText(s.state.attribution.tagKeys.join(", "));
        setBudget(s.state.preferences.monthlyBudget?.toString() ?? "");
      })
      .catch((e) => w.setError(e instanceof Error ? e.message : String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  if (!status) return w.error ? <div className="notice error" role="alert">{w.error}</div> : <div className="empty-state">Loading LLM setup…</div>;
  const s = status.state;
  const b = s.bedrock;
  const step = s.step;
  const idx = LLM_SETUP_STEPS.indexOf(step);
  const ctx = { awsReady: status.awsReady };
  const v = validateLlmStep(step, s, ctx);
  const patch = (p: LlmSetupPatch) => w.act("save", async () => setStatus(await api.patch(p)));
  const refresh = async () => setStatus(await api.status());
  const busy = w.busy !== null;
  const dedicated = b.roleMode === "dedicated";

  const scan = async () => {
    setPhase(0);
    const t = setInterval(() => setPhase((p) => Math.min(p + 1, PHASES.length - 1)), demo ? 450 : 1500);
    const r = await w.act("scan", () => api.scan());
    clearInterval(t);
    if (!r) return setPhase(-1);
    setPhase(PHASES.length);
    onFinished();
  };

  return (
    <div className="wizard" data-module="llm">
      <WizardSteps steps={LLM_SETUP_STEPS} labels={LABELS} current={step} label="LLM setup steps" />
      <section className="panel wizard-body" aria-labelledby="wizard-heading">
        <h2 id="wizard-heading" ref={headingRef} tabIndex={-1} className="wizard-heading">
          Step {idx + 1} of {LLM_SETUP_STEPS.length}: {LABELS[step]}
        </h2>
        <div aria-live="polite" className="sr-only">
          {w.busy ? `Working: ${w.busy}` : ""}
        </div>
        {w.error && (
          <div className="notice error" role="alert">
            {w.error}
          </div>
        )}

        {step === "source" && (
          <fieldset className="wizard-fieldset">
            <legend>Where does your LLM spend come from? You can add more sources later.</legend>
            <div className="module-grid">
              {LLM_SPEND_SOURCES.map((src) => {
                const soon = src.status === "coming-soon";
                const checked = s.source === src.id;
                return (
                  <label key={src.id} className={`module-card choice${soon ? " soon" : ""}${checked ? " selected" : ""}`}>
                    <span className="module-card-head">
                      <input type="radio" name="llm-source" checked={checked} disabled={soon || busy} aria-describedby={`src-${src.id}`} onChange={() => void patch({ source: src.id, enabled: true })} />
                      <strong>{src.name}</strong>
                      {soon && <span className="badge">In Providers</span>}
                    </span>
                    <span className="muted small" id={`src-${src.id}`}>
                      {src.help}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        {step === "connect" && (
          <div className="wizard-stack">
            <fieldset className="wizard-fieldset">
              <legend>1. Which role reads Bedrock spend?</legend>
              <div className="choice-row">
                <label className={`choice-card${dedicated ? " selected" : ""}`}>
                  <input type="radio" name="llm-role" checked={dedicated} onChange={() => void patch({ bedrock: { roleMode: "dedicated" } })} />
                  <span>
                    <strong>Dedicated Bedrock role (recommended)</strong>
                    <span className="muted small block">A small read-only role just for LLM spend. No AWS module needed.</span>
                  </span>
                </label>
                <label className={`choice-card${!dedicated ? " selected" : ""}${status.awsReady ? "" : " disabled"}`}>
                  <input type="radio" name="llm-role" checked={!dedicated} disabled={!status.awsReady} aria-describedby="reuse-help" onChange={() => void patch({ bedrock: { roleMode: "reuse-aws" } })} />
                  <span>
                    <strong>Reuse the AWS module&apos;s role</strong>
                    <span id="reuse-help" className="muted small block">
                      {status.awsReady ? `Already connected to account ${status.awsAccountId ?? ""}. Needs the Bedrock read actions too.` : "Available once the AWS module is set up. Not required."}
                    </span>
                  </span>
                </label>
              </div>
            </fieldset>
            {dedicated && (
              <>
                <div>
                  <h3 className="wizard-sub">2. External ID and Bedrock read-only role</h3>
                  <RoleCreationBlock
                    hasExternalId={b.hasExternalId}
                    masked={b.externalIdMasked}
                    busy={busy}
                    role={status.role}
                    roleLabel="SightlineBedrockReadOnly"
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
                  {!demo && <RoleOnboardingOptions module="llm" terraform={status.role.terraform} freshExternalId={freshExternalId} hasExternalId={b.hasExternalId} />}
                  <details className="wizard-details">
                    <summary>Exactly what this role can do</summary>
                    <p className="mono small">{status.role.actions.join(", ")}</p>
                    <p className="small muted">No bedrock:InvokeModel and nothing outside Bedrock, CloudWatch metrics and Cost Explorer.</p>
                  </details>
                </div>
                <RoleArnField
                  id="llm-role-arn"
                  label="3. Bedrock role ARN (from the stack output)"
                  value={arn}
                  placeholder="arn:aws:iam::123456789012:role/SightlineBedrockReadOnly"
                  onChange={setArn}
                  onCommit={() => arn !== (b.roleArn ?? "") && void patch({ bedrock: { roleArn: arn } })}
                />
              </>
            )}
            <label className="field narrow">
              <span className="field-label">{dedicated ? "4." : "2."} Bedrock region</span>
              <select value={b.region} onChange={(e) => void patch({ bedrock: { region: e.target.value } })}>
                {BEDROCK_REGIONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <div>
              <h3 className="wizard-sub">{dedicated ? "5." : "3."} Test Bedrock access</h3>
              <button
                type="button"
                className="button primary"
                disabled={busy || (dedicated && (!isValidRoleArn(b.roleArn ?? "") || !b.hasExternalId))}
                onClick={() =>
                  void w.act("testing Bedrock", async () => {
                    await api.test();
                    await refresh();
                  })
                }
              >
                {w.busy === "testing Bedrock" ? "Testing…" : b.probes ? "Test again" : "Test Bedrock permissions"}
              </button>
              {b.verifiedAt && (
                <p className="small ok-text" role="status">
                  Bedrock read access verified{b.accountId ? ` in account ${b.accountId}` : ""}.
                </p>
              )}
              {b.probes ? (
                <ProbeTable probes={b.probes} caption="Bedrock permission results" />
              ) : (
                <ul className="small">
                  {BEDROCK_PERMISSION_CATALOGUE.map((p) => (
                    <li key={p.id}>
                      {p.label}
                      {!p.required && " (optional)"}: <span className="mono">{p.actions.join(", ")}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {step === "attribution" && (
          <div className="wizard-stack">
            <label className="field">
              <span className="field-label">Tag keys used to attribute spend (app, team, customer…)</span>
              <input
                type="text"
                value={tagText}
                aria-describedby="tag-help"
                onChange={(e) => setTagText(e.target.value)}
                onBlur={() => void patch({ attribution: { tagKeys: splitList(tagText) } })}
              />
              <span id="tag-help" className="small muted">
                Comma-separated. Sightline groups Bedrock spend by these inference-profile tags.
              </span>
            </label>
            <div className="notice" role="note">
              <strong>Activate them for billing.</strong> {TAG_ACTIVATION_GUIDE}
            </div>
            <p className="small muted">Untagged spend is shown as &ldquo;Unattributed&rdquo;, never hidden.</p>
            <label className="check-pill">
              <input type="checkbox" checked={s.attribution.acknowledged} onChange={(e) => void patch({ attribution: { acknowledged: e.target.checked } })} />
              <span>I&apos;ve activated these cost allocation tags (or will)</span>
            </label>
          </div>
        )}

        {step === "preferences" && (
          <div className="wizard-stack">
            <fieldset className="wizard-fieldset">
              <legend>Budget and forecast</legend>
              <p className="small muted">Sightline computes the forecast deterministically from your spend trend; the budget only sets when to warn you.</p>
              <div className="wizard-grid">
                <label className="field">
                  <span className="field-label">Monthly LLM budget (optional)</span>
                  <input type="number" min={1} step="any" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} onBlur={() => void patch({ preferences: { monthlyBudget: budget === "" ? null : Number(budget) } })} />
                </label>
                <label className="field">
                  <span className="field-label">Warn at (% of budget)</span>
                  <input type="number" min={10} max={200} value={s.preferences.alertPct} onChange={(e) => void patch({ preferences: { alertPct: Number(e.target.value) } })} />
                </label>
                <label className="field">
                  <span className="field-label">Forecast horizon</span>
                  <select value={s.preferences.forecastHorizonMonths} onChange={(e) => void patch({ preferences: { forecastHorizonMonths: Number(e.target.value) } })}>
                    {[1, 3, 6, 12].map((m) => (
                      <option key={m} value={m}>
                        {m} month{m === 1 ? "" : "s"}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </fieldset>
            <fieldset className="wizard-fieldset">
              <legend>AI explainer key (optional)</legend>
              <p className="small muted">Explains each saving in plain English. The numbers always come from Sightline&apos;s deterministic calculations. Keys are encrypted at rest and never shown again.</p>
              <div className="wizard-row wrap">
                <label className="field">
                  <span className="field-label">Provider</span>
                  <select value={explainer.provider} onChange={(e) => setExplainer({ provider: e.target.value as ExplainerInput["provider"] })}>
                    <option value="bedrock">Amazon Bedrock (no key)</option>
                    <option value="openai">OpenAI</option>
                    <option value="openrouter">OpenRouter</option>
                  </select>
                </label>
                {explainer.provider !== "bedrock" && (
                  <label className="field">
                    <span className="field-label">API key</span>
                    <input type="password" autoComplete="off" value={explainer.apiKey ?? ""} onChange={(e) => setExplainer({ ...explainer, apiKey: e.target.value })} />
                  </label>
                )}
                <label className="field">
                  <span className="field-label">Model (optional)</span>
                  <input type="text" value={explainer.model ?? ""} onChange={(e) => setExplainer({ ...explainer, model: e.target.value })} />
                </label>
              </div>
              <div className="wizard-row">
                <button
                  type="button"
                  className="button"
                  disabled={busy || (explainer.provider !== "bedrock" && !explainer.apiKey)}
                  onClick={() =>
                    void w.act("saving explainer", async () => {
                      const r = await api.saveExplainer(explainer);
                      setExplainer({ provider: explainer.provider, saved: r.masked ?? "saved" });
                      await refresh();
                    })
                  }
                >
                  Save explainer
                </button>
                {(explainer.saved || s.explainerConfigured) && (
                  <span className="small ok-text" role="status">
                    Explainer configured{explainer.saved && explainer.saved !== "saved" ? ` (key ${explainer.saved})` : ""}.
                  </span>
                )}
              </div>
            </fieldset>
          </div>
        )}

        {step === "scan" && (
          <div className="wizard-stack">
            <dl className="config-list">
              <div className="config-row">
                <dt>Source</dt>
                <dd>Amazon Bedrock · {b.region}</dd>
              </div>
              <div className="config-row">
                <dt>Role</dt>
                <dd>{dedicated ? `Dedicated Bedrock role · External ID ${b.externalIdMasked ?? "—"}` : "AWS module role (reused)"}</dd>
              </div>
              <div className="config-row">
                <dt>Attribution</dt>
                <dd>{s.attribution.tagKeys.join(", ") || "None yet (all spend unattributed)"}</dd>
              </div>
              <div className="config-row">
                <dt>Budget</dt>
                <dd>
                  {s.preferences.monthlyBudget ? `${s.preferences.monthlyBudget.toLocaleString()} / month, warn at ${s.preferences.alertPct}%` : "No budget"} · {s.preferences.forecastHorizonMonths}-month forecast
                </dd>
              </div>
            </dl>
            <p className="small muted">This scan reads LLM spend only. It doesn&apos;t run any AWS resource checks.</p>
            <ScanPhases phases={PHASES} phase={phase} label="First LLM scan progress" />
          </div>
        )}

        {step !== "scan" && <WizardErrors errors={v.errors} />}

        <div className="wizard-nav">
          {idx > 0 && (
            <button type="button" className="button" disabled={busy} onClick={() => void patch({ step: LLM_SETUP_STEPS[idx - 1] })}>
              Back
            </button>
          )}
          <button type="button" className="link-button small" disabled={busy} onClick={() => (demo ? onExit() : void patch({ dismissed: true }).then(onExit))}>
            {demo ? "Exit walkthrough" : "Finish later"}
          </button>
          {step !== "scan" ? (
            <button type="button" className="button primary" disabled={busy || !v.ok} aria-disabled={!v.ok} onClick={() => void patch({ step: LLM_SETUP_STEPS[idx + 1], enabled: true })}>
              Continue
            </button>
          ) : (
            <button type="button" className="button primary" disabled={busy || !v.ok} onClick={() => void scan()}>
              {w.busy === "scan" ? "Scanning…" : "Run first LLM scan"}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
