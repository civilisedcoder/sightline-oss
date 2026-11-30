import Link from "next/link";
import { DOCS } from "@/lib/docs/catalog";
export const metadata = { title: "Documentation", description: "Sightline user, developer and API guides." };
export default function DocsPage() {
 return <main id="main" className="site-inner docs-home"><div className="eyebrow">Sightline documentation</div><h1>From your first scan to FinOps-as-code.</h1><p className="section-sub muted">User and developer guides for the shipped features. Publicly readable; no login, AWS calls or credentials required. Building on the API? Open the <Link href="/docs/api/explorer">interactive API explorer</Link>.</p>{[...new Set(DOCS.map((d) => d.group))].map((group) => <section key={group}><h2>{group}</h2><div className="feature-grid">{DOCS.filter((d) => d.group === group).map((d) => <Link className="feature doc-card" href={`/docs/${d.slug}`} key={d.slug}><h3>{d.title} →</h3></Link>)}</div></section>)}</main>;
}
