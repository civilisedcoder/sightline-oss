"use client";

import { useMemo, useState } from "react";
import { getModule, type ModuleId } from "@/lib/modules/registry";
import { scopeResultToModule } from "@/lib/modules/scope";
import { demoRealisedDoc, withRealised } from "@/lib/scan-engine/realised-core";
import { createDemoAwsSetupApi, createDemoLlmSetupApi } from "@/app/_components/setup/demoApi";
import { AwsSetupWizard } from "@/app/_components/setup/AwsSetupWizard";
import { LlmSetupWizard } from "@/app/_components/setup/LlmSetupWizard";
import { SetupPicker } from "@/app/_components/setup/SetupPicker";
import { awsChecklist, initialAwsSetup, initialLlmSetup, llmChecklist } from "@/lib/setup/state";
import { ModuleSwitcher } from "./ModuleSwitcher";
import { PlatformHomeView } from "./PlatformHomeView";
import Link from "next/link";
import type { ScanResult, ScanRun } from "@/lib/scan-engine/types";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import { AccountsView } from "./AccountsView";
import { AiSpendView, type ScenarioBodyInput } from "./AiSpendView";
import { evaluateScenario, parseScenarioBody } from "@/lib/ai-spend/api";
import type { AiSpendResult } from "@/lib/ai-spend/types";
import { DashboardView } from "./DashboardView";
import { FindingsList } from "./FindingsList";
import { Logo } from "./Logo";
import { OpportunityDrawer } from "./OpportunityDrawer";
import { OpportunityList } from "./OpportunityList";
import { ScanHistoryView } from "./ScanHistoryView";
import { ThemeToggle } from "./ThemeToggle";

type Space = ModuleId | "home";
type View = "home" | "setup" | "aws-setup" | "llm-setup" | "dashboard" | "opportunities" | "findings" | "scans" | "accounts" | "ai-spend" | "providers";

const VIEWS: Record<"home" | "aws" | "llm", { id: View; label: string; icon: string }[]> = {
  home: [
    { id: "home", label: "Overview", icon: "▦" },
    { id: "setup", label: "Setup walkthroughs", icon: "✚" },
  ],
  aws: [
    { id: "dashboard", label: "Overview", icon: "▦" },
    { id: "opportunities", label: "Opportunities", icon: "◎" },
    { id: "findings", label: "Findings", icon: "⚑" },
    { id: "scans", label: "Scan history", icon: "↻" },
    { id: "accounts", label: "Accounts", icon: "◫" },
    { id: "aws-setup", label: "Setup guide", icon: "✚" },
  ],
  llm: [
    { id: "ai-spend", label: "AI spend", icon: "▦" },
    { id: "providers", label: "Providers", icon: "⇄" },
    { id: "llm-setup", label: "Setup guide", icon: "✚" },
  ],
};

const TITLES: Record<View, string> = {
  home: "Overview",
  setup: "Setup walkthroughs",
  "aws-setup": "AWS setup guide (walkthrough)",
  "llm-setup": "LLM setup guide (walkthrough, no AWS module)",
  dashboard: "AWS overview",
  opportunities: "AWS cost opportunities",
  findings: "AWS findings",
  scans: "AWS scan history",
  accounts: "AWS accounts",
  "ai-spend": "AI spend",
  providers: "LLM providers",
};

/** Note shown instead of a live AI call in the demo. */
export function DemoExplainNote() {
  return (
    <p className="muted small">
      In your deployment, Explain sends this opportunity&apos;s figures (no account IDs, ARNs or secrets) to the LLM you
      configure — Bedrock, OpenAI or OpenRouter — and returns a plain-English summary, risks and verification steps. The
      demo makes no AI or AWS calls.
    </p>
  );
}

/** Scenarios in the demo run the same pure functions locally (no API). */
function demoScenario(ai: AiSpendResult) {
  return async (body: ScenarioBodyInput) => {
    const parsed = parseScenarioBody(body);
    if (!parsed.ok) throw new Error(parsed.error);
    return evaluateScenario(ai, parsed);
  };
}

/** The app shell running entirely on static sample data. No API calls. */
export function DemoApp({ result, runs }: { result: ScanResult; runs: ScanRun[] }) {
  const [space, setSpace] = useState<Space>("home");
  const [view, setView] = useState<View>("home");
  const [open, setOpen] = useState<CostOpportunity | null>(null);
  const currency = result.costSummary?.currency ?? "USD";
  const explain = () => <DemoExplainNote />;
  const awsResult = useMemo(() => {
    const scoped = scopeResultToModule(result, "aws");
    return withRealised(scoped, demoRealisedDoc(scoped));
  }, [result]);
  const go = (s: Space) => {
    setSpace(s);
    setView(s === "aws" ? "dashboard" : s === "llm" ? "ai-spend" : "home");
  };
  const nav = space === "aws" || space === "llm" || space === "home" ? VIEWS[space] : [];
  // Two independent walkthroughs; a fresh fake api each time one is opened.
  const [walk, setWalk] = useState(0);
  const [demoApis, setDemoApis] = useState(() => ({ aws: createDemoAwsSetupApi(), llm: createDemoLlmSetupApi() }));
  const awsSetupApi = demoApis.aws;
  const llmSetupApi = demoApis.llm;
  const openWalk = (v: "aws-setup" | "llm-setup") => {
    setWalk((n) => n + 1);
    setDemoApis({ aws: createDemoAwsSetupApi(), llm: createDemoLlmSetupApi() });
    setSpace(v === "aws-setup" ? "aws" : "llm");
    setView(v);
  };
  const demoOverview = useMemo(
    () => ({
      modules: [
        { id: "aws" as const, enabled: false, started: false, completed: false, dismissed: false, href: "#", checklist: awsChecklist(initialAwsSetup(), { hasScan: false }) },
        { id: "llm" as const, enabled: false, started: false, completed: false, dismissed: false, href: "#", checklist: llmChecklist(initialLlmSetup(), { hasScan: false }) },
      ],
      redirectTo: null,
      autoShow: false,
    }),
    []
  );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link href="/" className="sidebar-brand">
          <Logo />
        </Link>
        <ModuleSwitcher current={space} onSelect={go} />
        {nav.length > 0 && (
          <nav aria-label="Demo">
            <p className="side-heading">{getModule(space)?.name ?? "Platform"}</p>
            <ul>
              {nav.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    className={view === v.id ? "side-link active" : "side-link"}
                    aria-current={view === v.id ? "page" : undefined}
                    onClick={() => setView(v.id)}
                  >
                    <span className="side-icon" aria-hidden="true">
                      {v.icon}
                    </span>
                    {v.label}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <div className="sidebar-foot">
          <Link href="/#deploy" className="button primary small">Deploy in your account</Link>
          <ThemeToggle />
        </div>
      </aside>
      <div className="app-main">
        <div className="demo-banner" role="note">
          <strong>Sample data.</strong> A fictional organisation (“acme”) generated from Sightline&apos;s test fixtures.
          Read-only: no AWS, billing or AI calls are made from this page.
        </div>
        <header className="page-head">
          <h1>{TITLES[view]}</h1>
          <p className="muted">
            Organisation scan · {result.accounts?.length ?? 1} accounts · {result.regions.join(", ")}
          </p>
        </header>
        {view === "setup" && (
          <>
            <p className="muted">Each module has its own guide. Walk through either one on fake data; the LLM guide works without the AWS module.</p>
            <SetupPicker overview={demoOverview} onOpen={(id) => openWalk(id === "aws" ? "aws-setup" : "llm-setup")} />
          </>
        )}
        {view === "aws-setup" && <AwsSetupWizard key={`aws-${walk}`} demo api={awsSetupApi} onFinished={() => go("aws")} onExit={() => setView("setup")} />}
        {view === "llm-setup" && <LlmSetupWizard key={`llm-${walk}`} demo api={llmSetupApi} onFinished={() => go("llm")} onExit={() => setView("setup")} />}
        {view === "home" && (
          <PlatformHomeView opportunities={result.opportunities} currency={currency} onOpen={setOpen} onModule={go} />
        )}
        {view === "dashboard" && <DashboardView result={awsResult} explainFor={explain} onViewAll={() => setView("opportunities")} />}
        {view === "opportunities" && (
          <section className="panel">
            <OpportunityList items={awsResult.opportunities} onOpen={setOpen} />
          </section>
        )}
        {view === "ai-spend" &&
          (result.aiSpend ? (
            <AiSpendView ai={result.aiSpend} sample explainFor={explain} runScenario={demoScenario(result.aiSpend)} />
          ) : (
            <div className="empty-state">No sample AI spend in this dataset.</div>
          ))}
        {view === "providers" && (
          <div className="module-grid">
            {(getModule("llm")?.configSchema ?? [])
              .filter((f) => f.key !== "explainer")
              .map((f) => (
                <article key={f.key} className={f.status === "coming-soon" ? "module-card soon" : "module-card"}>
                  <div className="module-card-head">
                    <h3>{f.label}</h3>
                    <span className="badge">{f.status === "coming-soon" ? "Coming soon" : f.edition === "enterprise" ? "Enterprise" : "Active"}</span>
                  </div>
                </article>
              ))}
          </div>
        )}
        {view === "findings" && (
          <section className="panel">
            <FindingsList findings={result.findings} empty="No findings." />
          </section>
        )}
        {view === "scans" && <ScanHistoryView runs={runs} currency={currency} />}
        {view === "accounts" && <AccountsView run={runs[0]} currency={currency} />}
        <OpportunityDrawer opportunity={open} onClose={() => setOpen(null)} explain={open ? explain() : undefined} />
      </div>
    </div>
  );
}
