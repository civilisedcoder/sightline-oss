import Link from "next/link";
import { ProductFeatures } from "@/app/_components/product/ProductFeatures";
import { LandingDemo } from "@/app/_components/product/LandingDemo";
import { categoryLabel, money } from "@/app/_components/product/format";
import { DEMO_RESULT, DEMO_RUNS } from "@/lib/demo";

/**
 * Public landing page. Static: renders only bundled fixture data (DEMO_RESULT)
 * and makes no API or AWS calls.
 */

const STEPS = [
  {
    n: "1",
    title: "Host the app, add the scanner role",
    body: "Deploy the app on your own hosting in AWS, then create the least-privilege scanner role with CloudFormation or Terraform. The IAM templates do not provision app hosting.",
    code: [
  "$ aws cloudformation deploy \\",
  "    --stack-name sightline-in-account \\",
  "    --template-file deploy/in-account/cloudformation/sightline-scanner.yaml \\",
  "    --capabilities CAPABILITY_NAMED_IAM \\",
  "    --parameter-overrides TrustedPrincipalArn=\"$TRUSTED_PRINCIPAL_ARN\""
],
  },
  {
    n: "2",
    title: "Scan accounts, regions and your org",
    body: "Sightline reads CUR/Athena or Cost Explorer billing and resource metrics across enabled regions and, optionally, every member account of your AWS Organization.",
    code: ["scope=organization  accounts=3", "regions=eu-west-1,us-east-1", "cost-explorer ✓  cloudwatch ✓  read-only ✓"],
  },
  {
    n: "3",
    title: "Savings ranked by value, with evidence",
    body: "Each opportunity carries its monthly and annual saving, confidence, risk, effort and the evidence behind it. An optional AI layer explains it in plain English.",
    code: [] as string[], // filled from the sample data below
  },
];

const COMPARE = [
  ["Where scans run", "In your AWS account", "Vendor's infrastructure"],
  ["Who holds the role", "Only you (role assumed inside your account)", "Vendor account via cross-account role"],
  ["Where billing and resource data lives", "Stays in your account", "Copied to the vendor"],
  ["AI model", "Bring your own: Bedrock, OpenAI or OpenRouter, or none", "Vendor's choice"],
  ["Analysis access", "Read-only scanner; scoped optional integrations", "Varies by vendor"],
  ["Turning it off", "Stop the app, revoke integrations, remove roles/data per retention policy", "Revoke the role and ask the vendor to delete data"],
];

const FAQ = [
  {
    q: "What permissions does Sightline need?",
    a: "Read-only ones: Cost Explorer reads (GetCostAndUsage), CloudWatch GetMetricData, EC2/ELB describe calls, IAM Access Analyzer and S3 Public Access Block reads, and for org scans Organizations ListAccounts plus a read-only member role. The scanner never changes infrastructure. Optional Athena query results, encryption, notifications and review-only git PRs have separate narrowly scoped permissions. The templates list the actions.",
  },
  {
    q: "What data leaves my account?",
    a: "None by default: scans, billing data and results stay in your account. Optional integrations send only the information they need: scrubbed AI explanation context (or scrubbed code for the opted-in IaC specialist), selected git-host PRs, notifications and confirmed Jira tickets. Dashboard share links deliberately publish a snapshot to anyone with the URL. Review each integration before enabling it.",
  },
  {
    q: "How long does a scan take?",
    a: "It depends on how many accounts and regions you scan. Regions run in parallel (4 at a time by default, configurable up to 10), accounts in an organisation run in parallel too, and CloudWatch metrics are fetched in batches. We haven't published benchmarks yet.",
  },
  {
    q: "Does it work across multiple accounts?",
    a: "Yes. Point it at your AWS Organization and it discovers member accounts, assumes a read-only role in each and scans their regions. If one account fails, the scan still finishes and that account is marked as failed.",
  },
  {
    q: "Does the AI decide the savings?",
    a: "No. Savings come from deterministic code using your billing data. The AI only explains them, and any money figure it states that doesn't match Sightline's numbers is removed and flagged.",
  },
  {
    q: "How do I delete everything?",
    a: "Stop the app and schedulers, revoke integrations and share links, and remove hosting, stored data and IAM roles under your retention policy. Deleting the scanner role stack alone does not delete app data or retained S3 buckets.",
  },
];

export default function LandingPage() {
  const top = [...DEMO_RESULT.opportunities]
    .sort((a, b) => b.economics.estimatedMonthlySaving - a.economics.estimatedMonthlySaving)
    .slice(0, 6);
  const steps = STEPS.map((s) =>
    s.n === "3"
      ? {
          ...s,
          code: top.slice(0, 3).map(
            (o) =>
              `${money(o.economics.estimatedMonthlySaving, o.economics.currency).padStart(7)}/mo  ${o.recommendation.summary.split(":")[0].padEnd(30)} conf ${Math.round(o.analysis.confidence * 100)}%`
          ),
        }
      : s
  );

  return (
    <main id="main" className="landing">
      <section className="hero">
        <div className="site-inner hero-inner">
          <div className="eyebrow">AI FinOps agent for AWS</div>
          <h1 className="hero-title">
            Find and verify AWS savings from your real bill, <span className="accent-text">inside your own account.</span>
          </h1>
          <p className="hero-sub">
            Sightline brings CUR/Athena or Cost Explorer billing, allocation, forecasts, AI and Kubernetes spend together. It ranks savings with evidence and can propose review-only IaC PRs. Deploy it in your own account; optional integrations send only the data you enable.
          </p>
          <ul className="badges" aria-label="Key properties">
            <li className="badge-pill">🔒 Read-only IAM role</li>
            <li className="badge-pill">☁ Self-hosted in your AWS account</li>
            <li className="badge-pill">✦ Bring your own LLM: Bedrock, OpenAI, OpenRouter</li>
          </ul>
          <div className="hero-cta">
            <Link href="#deploy" className="button primary">
              Deploy in your account
            </Link>
            <Link href="/demo" className="button">
              Explore the live demo
            </Link>
          </div>
        </div>
        <div className="site-inner">
          <LandingDemo result={DEMO_RESULT} runs={DEMO_RUNS} />
          <p className="muted small center">Live demo on sample data from a fictional organisation. No AWS calls.</p>
        </div>
      </section>

      <section id="how" className="section">
        <div className="site-inner">
          <h2 className="section-title">How it works</h2>
          <ol className="steps">
            {steps.map((s) => (
              <li key={s.n} className="step">
                <span className="step-n">{s.n}</span>
                <h3>{s.title}</h3>
                <p className="muted">{s.body}</p>
                <pre className="terminal" aria-label={`Example for step ${s.n}`}>
                  {s.code.join("\n")}
                </pre>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="section alt">
        <div className="site-inner">
          <h2 className="section-title">Savings you can act on</h2>
          <p className="section-sub muted">
            Money first: every opportunity names the exact resource, what it costs, what you save, and how sure we are.
          </p>
          <ul className="chip-cloud" aria-label="Example opportunities from the sample data">
            {top.map((o) => (
              <li key={o.id} className="opp-chip">
                <strong className="saving">{money(o.economics.estimatedMonthlySaving, o.economics.currency)}/mo</strong>
                <span>{o.recommendation.summary}</span>
                <span className="muted small mono">{o.resource.id} · {o.resource.region}</span>
                <span className="muted small">
                  {categoryLabel(o.analysis.category)} · {Math.round(o.analysis.confidence * 100)}% confidence · effort{" "}
                  {o.analysis.effort}
                </span>
              </li>
            ))}
          </ul>
          <div className="feature-grid">
            <div className="feature">
              <h3>Real billing data</h3>
              <p className="muted">Costs come from CUR/Athena or Cost Explorer, with source and fallback warnings. USD estimates are never relabelled as pounds.</p>
            </div>
            <div className="feature">
              <h3>Evidence and confidence</h3>
              <p className="muted">Each saving shows the metrics and lookback window behind it, with confidence, risk and effort.</p>
            </div>
            <div className="feature">
              <h3>AI that explains, not invents</h3>
              <p className="muted">Deterministic code calculates the numbers. The LLM explains them and is checked against them.</p>
            </div>
          </div>
        </div>
      </section>

      <ProductFeatures />

      <section id="why" className="section">
        <div className="site-inner">
          <h2 className="section-title">Why in-account</h2>
          <p className="section-sub muted">
            Hosted scanners typically need a cross-account role and process your data on their side. Sightline runs where your data already is.
          </p>
          <div className="table-scroll">
            <table className="data-table compare">
              <thead>
                <tr>
                  <th scope="col" />
                  <th scope="col">Sightline (in your account)</th>
                  <th scope="col">Typical hosted scanner</th>
                </tr>
              </thead>
              <tbody>
                {COMPARE.map(([k, a, b]) => (
                  <tr key={k}>
                    <th scope="row">{k}</th>
                    <td className="good">{a}</td>
                    <td className="muted">{b}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section id="pricing" className="section alt">
        <div className="site-inner">
          <h2 className="section-title">Pricing</h2>
          <p className="section-sub muted">
            Community is open source and free forever in your account with no tracked-spend cap.
            Enterprise is a flat fee per organisation — never a percentage of your cloud bill.
          </p>
          <div className="pricing">
            <div className="price-card featured">
              <div className="eyebrow">Self-hosted</div>
              <div className="price">Free forever</div>
              <ul>
                <li>Open-source core (AGPL-3.0) in your AWS account</li>
                <li>Unlimited tracked spend</li>
                <li>Bring your own LLM, or none</li>
              </ul>
              <Link href="#deploy" className="button primary">
                Deploy in your account
              </Link>
            </div>
            <div className="price-card">
              <div className="eyebrow">Flat per organisation</div>
              <div className="price">Talk to us</div>
              <p className="muted small">
                Enterprise features (SSO, Ask Sightline, IaC agent, AI and SaaS spend) plus priority help.
                Still in your account — quoted flat, never % of spend.
              </p>
              <Link href="/pricing" className="button">
                See full pricing
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section id="faq" className="section">
        <div className="site-inner narrow">
          <h2 className="section-title">FAQ</h2>
          <div className="faq">
            {FAQ.map((f) => (
              <details key={f.q}>
                <summary>{f.q}</summary>
                <p className="muted">{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section id="deploy" className="section cta">
        <div className="site-inner narrow center">
          <h2 className="section-title">Deploy Sightline in your account</h2>
          <p className="muted">
            Host the app in your AWS account, then use the IAM templates in <code>deploy/in-account</code>. For an organisation, add the member-role StackSet. These templates create roles, not app hosting.
          </p>
          <pre className="terminal left">
            {[
              "$ terraform -chdir=deploy/in-account/terraform init",
              '$ terraform -chdir=deploy/in-account/terraform apply \\',
              '    -var="trusted_principal_arn=$TRUSTED_PRINCIPAL_ARN"',
            ].join("\n")}
          </pre>
          <div className="hero-cta center">
            <Link href="/demo" className="button">
              Try the demo first
            </Link>
            <Link href="/docs/user-guide" className="button primary">
              Read the deployment guide
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}
