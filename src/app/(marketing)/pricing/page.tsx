import type { Metadata } from "next";
import Link from "next/link";
import {
  PRICING_COMPARE,
  PRICING_CONTACT_HREF,
  PRICING_FAQ,
  PRICING_TIERS,
} from "@/lib/marketing";
import { EE_CATALOG, isEeFeature } from "@/lib/licensing/features";

export const metadata: Metadata = {
  title: "Pricing — flat per organisation, never % of spend",
  description:
    "Sightline Community is open source (AGPL-3.0) and free forever in your AWS account with no tracked-spend cap. Enterprise is a flat fee per organisation — never a percentage of your cloud bill.",
};

/**
 * Public pricing page. Static marketing content only — no API or AWS calls.
 */
export default async function PricingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const asked = (await searchParams).feature;
  const locked = isEeFeature(asked) ? EE_CATALOG[asked] : null;
  return (
    <main id="main" className="landing">
      {locked ? (
        <div className="site-inner" role="status">
          <p className="muted">
            <strong>{locked.name}</strong> needs a Sightline Enterprise licence. {locked.summary}
          </p>
        </div>
      ) : null}
      <section className="hero">
        <div className="site-inner hero-inner">
          <div className="eyebrow">Pricing</div>
          <h1 className="hero-title">
            Flat per organisation. <span className="accent-text">Never a tax on your cloud bill.</span>
          </h1>
          <p className="hero-sub">
            Sightline runs in your AWS account. Community is open source (AGPL-3.0) and free forever
            with no tracked-spend cap. Enterprise is quoted as a flat organisation fee — the opposite
            of hosted FinOps plans that ratchet up as your AWS spend grows.
          </p>
          <ul className="badges" aria-label="Pricing principles">
            <li className="badge-pill">No % of spend</li>
            <li className="badge-pill">No tracked-spend ceiling</li>
            <li className="badge-pill">Data stays in your account</li>
          </ul>
        </div>
      </section>

      <section className="section" aria-labelledby="plans-title">
        <div className="site-inner">
          <h2 id="plans-title" className="section-title">
            Plans
          </h2>
          <p className="section-sub muted">
            Community is the open-source core. Enterprise adds SSO, Ask Sightline, the IaC agent, AI
            vendor spend, SaaS connectors, gross margin and Jira with a licence key, plus priority help.
          </p>
          <div className="pricing pricing-plans">
            {PRICING_TIERS.map((tier) => (
              <article
                key={tier.id}
                className={`price-card${tier.featured ? " featured" : ""}`}
                aria-labelledby={`tier-${tier.id}`}
              >
                <div className="eyebrow">{tier.eyebrow}</div>
                <h3 id={`tier-${tier.id}`} className="price-name">
                  {tier.name}
                </h3>
                <div className="price">{tier.price}</div>
                <p className="muted small">{tier.priceNote}</p>
                <p>{tier.summary}</p>
                <ul>
                  {tier.includes.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                {tier.cta.href.startsWith("http") ? (
                  <a
                    href={tier.cta.href}
                    className={`button${tier.cta.primary ? " primary" : ""}`}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    {tier.cta.label}
                  </a>
                ) : (
                  <Link href={tier.cta.href} className={`button${tier.cta.primary ? " primary" : ""}`}>
                    {tier.cta.label}
                  </Link>
                )}
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="section alt" aria-labelledby="compare-title">
        <div className="site-inner">
          <h2 id="compare-title" className="section-title">
            Against spend-capped hosted FinOps
          </h2>
          <p className="section-sub muted">
            Typical hosted scanners (for example Vantage) price by how much cloud spend you track.
            Sightline does not — you already pay AWS.
          </p>
          <div className="table-scroll">
            <table className="data-table compare">
              <thead>
                <tr>
                  <th scope="col" />
                  <th scope="col">Sightline</th>
                  <th scope="col">Typical hosted FinOps</th>
                </tr>
              </thead>
              <tbody>
                {PRICING_COMPARE.map((row) => (
                  <tr key={row.label}>
                    <th scope="row">{row.label}</th>
                    <td className="good">{row.sightline}</td>
                    <td className="muted">{row.hosted}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="pricing-faq-title">
        <div className="site-inner narrow">
          <h2 id="pricing-faq-title" className="section-title">
            Pricing FAQ
          </h2>
          <div className="faq">
            {PRICING_FAQ.map((f) => (
              <details key={f.q}>
                <summary>{f.q}</summary>
                <p className="muted">{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="section cta">
        <div className="site-inner narrow center">
          <h2 className="section-title">Start with Community</h2>
          <p className="muted">
            Deploy the stack, point it at your accounts, and see ranked savings from your real bill.
            Need help hardening SSO or CUR?{" "}
            <a href={PRICING_CONTACT_HREF} rel="noopener noreferrer" target="_blank">
              Open a GitHub issue
            </a>{" "}
            for an Enterprise quote.
          </p>
          <div className="hero-cta center">
            <Link href="/#deploy" className="button primary">
              Deploy in your account
            </Link>
            <Link href="/demo" className="button">
              Explore the live demo
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}
