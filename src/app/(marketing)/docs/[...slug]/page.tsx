import fs from "node:fs/promises";
import path from "node:path";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DOCS, docBySlug } from "@/lib/docs/catalog";
import { headingId } from "@/lib/docs/links";
import { Markdown } from "@/app/_components/docs/Markdown";
export const dynamicParams = false;
export function generateStaticParams() { return DOCS.map((d) => ({ slug: [d.slug] })); }
export async function generateMetadata({ params }: { params: Promise<{ slug: string[] }> }) {
 const doc = docBySlug((await params).slug.join("/"));
 return { title: doc?.title ?? "Documentation" };
}
export default async function GuidePage({ params }: { params: Promise<{ slug: string[] }> }) {
 const doc = docBySlug((await params).slug.join("/"));
 if (!doc) notFound();
 const text = await fs.readFile(path.join(process.cwd(), doc.file), "utf8");
 const headings = text.split("\n").filter((l) => /^## /.test(l)).map((l) => l.slice(3));
 return <main id="main" className="site-inner docs-layout"><aside className="docs-nav"><Link href="/docs">← Documentation</Link><nav aria-label="Guide navigation">{DOCS.map((d) => <Link key={d.slug} href={`/docs/${d.slug}`} aria-current={d.slug === doc.slug ? "page" : undefined}>{d.title}</Link>)}</nav><details><summary>On this page</summary><nav aria-label="On this page">{headings.map((h) => <a key={h} href={`#${headingId(h)}`}>{h}</a>)}</nav></details></aside><article><p className="eyebrow">Verified against shipped code</p><Markdown text={text} source={doc.file} /><p className="small muted">Source: <a href={`https://github.com/civilisedcoder/sightline-oss/blob/main/${doc.file}`}>{doc.file}</a> (repository access required)</p></article></main>;
}
