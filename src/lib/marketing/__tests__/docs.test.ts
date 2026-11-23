import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "@/app/_components/docs/Markdown";
import { docHref } from "@/lib/docs/links";

test("documentation renderer renders semantics but never executable HTML or URLs", () => {
 const out = renderToStaticMarkup(createElement(Markdown, { source: "docs/user-guide.md", text: '# Test\n\n<script>alert(1)</script>\n\n[bad](javascript:alert)\n\n```sh\ncurl x\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |' }));
 assert.ok(out.includes('<h1 id="test">'));
 assert.ok(out.includes('&lt;script&gt;'));
 assert.ok(!out.includes('href="javascript:'));
 assert.ok(out.includes('<pre>'));
 assert.ok(out.includes('<table>'));
});
test("documentation links use published pages or source links, never unsafe schemes", () => {
 assert.equal(docHref('terraform-pr-cost.md', 'docs/user-guide.md'), '/docs/terraform-pr-cost');
 assert.equal(docHref('../README.md', 'docs/user-guide.md'), 'https://github.com/civilisedcoder/sightline-oss/blob/main/README.md');
 assert.equal(docHref('javascript:alert(1)', 'docs/user-guide.md'), undefined);
 assert.equal(docHref('../public/screenshots/aws-overview.webp', 'docs/user-guide.md'), '/screenshots/aws-overview.webp');
 assert.equal(docHref('//evil.test', 'docs/user-guide.md'), undefined);
 assert.equal(docHref('../../secret', 'docs/user-guide.md'), undefined);
});


test("published guides exist and API reference stays generated from shipped operations", async () => {
 const fs = await import("node:fs");
 const { execFileSync } = await import("node:child_process");
 const { DOCS, docBySlug } = await import("@/lib/docs/catalog");
 for (const d of DOCS) {
   assert.ok(fs.readFileSync(d.file, "utf8").startsWith("#"), d.file);
   assert.equal(docBySlug(d.slug)?.file, d.file);
 }
 assert.equal(docBySlug("../../README"), undefined);
 execFileSync(process.execPath, ["--import", "tsx", "scripts/generate-api-reference.ts", "--check"], { stdio: "pipe" });
});
test("write API curl bodies use the real parsers", async () => {
 const { parseReport } = await import("@/lib/reports/reports");
 const { parseVirtualTag } = await import("@/lib/allocation/virtual-tags");
 const { validateBudget } = await import("@/lib/budgets/budgets");
 const fs = await import("node:fs");
 const text = fs.readFileSync("docs/api-reference.md", "utf8");
 for (const m of text.matchAll(/-d '(\{[^\n]+\})'/g)) {
  const b = JSON.parse(m[1]);
  if (b.range) assert.ok(parseReport(b, "test", new Set()).id);
  else if (b.rules) assert.ok(parseVirtualTag(b, "test").id);
  else if (b.amount) assert.equal(validateBudget(b).amount, 1000);
 }
});
test("configuration covers every named Sightline variable in application and operator sources", async () => {
 const fs = await import("node:fs");
 const path = await import("node:path");
 const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? (d.name === "fixtures" ? [] : walk(path.join(dir, d.name))) : /\.(ts|tsx|js|mjs|sh|go)$/.test(d.name) ? [path.join(dir, d.name)] : []);
 const names = new Set<string>();
 for (const f of [...walk("src"), ...(fs.existsSync("ee") ? walk("ee") : []), ...walk("scripts"), ...walk("terraform-provider-sightline/internal"), "docs/operations/runbook.md"]) {
  if (f.includes("src/lib/docs/") || f.includes("generate-api-reference")) continue;
  const text = fs.readFileSync(f, "utf8");
  const re = f.includes("__tests__") ? /process\.env\.(SIGHTLINE_[A-Z0-9_]+)/g : /\b(SIGHTLINE_[A-Z0-9_]+)\b/g;
  for (const n of text.matchAll(re)) if (!n[1].endsWith("_")) names.add(n[1]);
 }
 const cfg = fs.readFileSync("docs/configuration.md", "utf8");
 for (const name of names) assert.ok(cfg.includes("`" + name + "`"), name);
});


test("product screenshots and guide anchors resolve to published assets and sections", async () => {
 const fs = await import("node:fs");
 const { PRODUCT_FEATURES, PRODUCT_SHOTS } = await import("@/lib/marketing/features");
 const { docBySlug } = await import("@/lib/docs/catalog");
 const { headingId } = await import("@/lib/docs/links");
 for (const f of PRODUCT_FEATURES) {
  const [slug, anchor] = f.guide.split("#");
  const d = docBySlug(slug); assert.ok(d, f.guide);
  if (anchor) assert.ok(fs.readFileSync(d.file, "utf8").split("\n").some((l) => /^#{1,6} /.test(l) && headingId(l.replace(/^#{1,6} /, "")) === anchor), f.guide);
 }
 for (const s of PRODUCT_SHOTS) {
  const b = fs.readFileSync(`public/screenshots/${s.file}.webp`);
  assert.equal(b.subarray(0,4).toString(), "RIFF");
  assert.equal(b.subarray(8,12).toString(), "WEBP");
 }
});
