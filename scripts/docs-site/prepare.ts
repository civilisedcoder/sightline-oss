/**
 * npm run docs:site — turns docs/ into a static documentation site source in .docs-site/
 * (git-ignored), then build it with Zensical (or MkDocs + Material, same mkdocs.yml):
 *   pip install zensical && npm run docs:site && (cd .docs-site && zensical build)
 * Output: .docs-site/site/. The OSS docs workflow builds this tree as a CI check.
 * Published docs live at https://signalcost.com/docs/sightline/.
 *
 * - Pages and navigation come from the in-app docs catalog (src/lib/docs/catalog.ts),
 *   so the site, the in-app /docs and the repository never disagree.
 * - Links between published pages are rewritten to site paths; links to other repository
 *   files point at GitHub; screenshots are copied in; app-relative links (/demo) become text.
 * - An API explorer page renders docs/openapi.json with Swagger UI (read-only: no "try it").
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { DOCS } from "../../src/lib/docs/catalog";

export const REPO_URL = "https://github.com/civilisedcoder/sightline-oss";
export const SITE_URL = process.env.DOCS_SITE_URL ?? "https://signalcost.com/docs/sightline/";
const OUT = path.resolve(process.env.DOCS_SITE_OUT ?? ".docs-site");
const SRC = path.join(OUT, "docs");

/** Repository file → path inside the site's docs_dir. */
export function sitePath(file: string, slug: string): string {
  return file.startsWith("docs/") ? file.slice("docs/".length) : `guides/${slug}.md`;
}

/** Rewrites one page's Markdown links for the site. Returns the new text and assets to copy. */
export function rewriteLinks(text: string, file: string, pages: Map<string, string>, root = process.cwd()): { text: string; assets: string[] } {
  const assets: string[] = [];
  const here = pages.get(file)!;
  const rel = (to: string) => path.posix.relative(path.posix.dirname(here), to) || path.posix.basename(to);
  let inFence = false;
  const lines = text.split("\n").map((line) => {
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (inFence) return line;
    return line.replace(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g, (all, bang: string, label: string, target: string) => {
      if (/^[a-z]+:/i.test(target) || target.startsWith("#")) return all;
      if (target.startsWith("/")) return bang ? all : label; // in-app route: no meaning on the static site
      const [p, anchor] = target.split("#") as [string, string | undefined];
      const repoPath = path.posix.normalize(path.posix.join(path.posix.dirname(file), p)).replace(/\/$/, "");
      const hash = anchor ? `#${anchor}` : "";
      const page = pages.get(repoPath);
      if (page) return `${bang}[${label}](${rel(page)}${hash})`;
      if (/\.(webp|png|jpe?g|gif|svg)$/i.test(repoPath) && existsSync(path.join(root, repoPath))) {
        const asset = `assets/${path.posix.basename(repoPath)}`;
        assets.push(repoPath);
        return `${bang}[${label}](${rel(asset)})`;
      }
      if (existsSync(path.join(root, repoPath))) return `${bang}[${label}](${REPO_URL}/${existsSync(path.join(root, repoPath, ".")) && !path.extname(repoPath) ? "tree" : "blob"}/main/${repoPath}${hash})`;
      return all;
    });
  });
  return { text: lines.join("\n"), assets };
}

const HOME = `---
hide:
  - navigation
  - toc
---

# Sightline

**Open-source AI FinOps for AWS.** Find real monthly savings in what is already running, with evidence and confidence, using read-only access. Cost explorer, budgets, anomalies, allocation and unit costs included. Self-hosted, AGPL-3.0.

[Quickstart](quickstart.md){ .md-button .md-button--primary } [API explorer](api-explorer.md){ .md-button } [GitHub](${REPO_URL}){ .md-button }

![Sightline AWS overview on sample data](assets/aws-overview.webp)

<div class="grid cards" markdown>

-   **Accuracy first**

    Every saving shows its source (Cost Explorer, CUR, list price) and confidence. Unknown stays unknown.

-   **Read-only by construction**

    Role templates grant reads only; a test fails the build otherwise. See [permissions](permissions.md).

-   **FinOps-as-code**

    REST API with an OpenAPI 3.1 contract, an MCP server for AI assistants, a Terraform provider and a PR cost Action.

-   **AI that explains, never calculates**

    Bring your own model. Deterministic code computes every figure.

</div>
`;

const EXPLORER = `---
hide:
  - toc
---

# API explorer

The Sightline public API, rendered from [\`openapi.json\`](assets/openapi.json) (OpenAPI 3.1, Community edition). To send requests, open the explorer in your own deployment at \`/docs/api/explorer\`. Guides and curl examples: [API reference](api-reference.md).

<link rel="stylesheet" href="../assets/swagger-ui/swagger-ui.css">
<div id="swagger-ui"></div>
<script src="../assets/swagger-ui/swagger-ui-bundle.js"></script>
<script>
  window.addEventListener("load", function () {
    SwaggerUIBundle({ url: "../assets/openapi.json", dom_id: "#swagger-ui", deepLinking: true, docExpansion: "list", defaultModelsExpandDepth: 0, filter: true, validatorUrl: null, queryConfigEnabled: false, supportedSubmitMethods: [] });
  });
</script>
`;

function yamlStr(s: string): string {
  return JSON.stringify(s);
}

export function mkdocsYml(nav: string): string {
  return `# Generated by scripts/docs-site/prepare.ts. Edit that script, not this file.
site_name: Sightline
site_description: Open-source AI FinOps for AWS. Read-only savings, cost explorer, budgets, anomalies and FinOps-as-code.
site_url: ${SITE_URL}
repo_url: ${REPO_URL}
repo_name: sightline
copyright: Sightline Community is licensed under AGPL-3.0-only.
docs_dir: docs
site_dir: site
theme:
  name: material
  features:
    - navigation.instant
    - navigation.sections
    - navigation.top
    - search.suggest
    - content.code.copy
  palette:
    - media: "(prefers-color-scheme: light)"
      scheme: default
      primary: indigo
      toggle: { icon: material/brightness-7, name: Switch to dark mode }
    - media: "(prefers-color-scheme: dark)"
      scheme: slate
      primary: indigo
      toggle: { icon: material/brightness-4, name: Switch to light mode }
markdown_extensions:
  - admonition
  - attr_list
  - md_in_html
  - tables
  - toc: { permalink: true }
  - pymdownx.details
  - pymdownx.superfences:
      custom_fences:
        - name: mermaid
          class: mermaid
          format: !!python/name:pymdownx.superfences.fence_code_format
nav:
${nav}`;
}

export function prepare(root = process.cwd()): { pages: number; assets: number } {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(SRC, { recursive: true });
  const pages = new Map<string, string>(DOCS.map((d) => [d.file, sitePath(d.file, d.slug)]));
  const assets = new Set<string>(["public/screenshots/aws-overview.webp"]);
  for (const d of DOCS) {
    const out = path.join(SRC, pages.get(d.file)!);
    mkdirSync(path.dirname(out), { recursive: true });
    const r = rewriteLinks(readFileSync(path.join(root, d.file), "utf8"), d.file, pages, root);
    r.assets.forEach((a) => assets.add(a));
    writeFileSync(out, r.text);
  }
  writeFileSync(path.join(SRC, "index.md"), HOME);
  writeFileSync(path.join(SRC, "api-explorer.md"), EXPLORER);
  mkdirSync(path.join(SRC, "assets", "swagger-ui"), { recursive: true });
  for (const a of assets) if (existsSync(path.join(root, a))) copyFileSync(path.join(root, a), path.join(SRC, "assets", path.basename(a)));
  copyFileSync(path.join(root, "docs/openapi.json"), path.join(SRC, "assets", "openapi.json"));
  const swagger = path.dirname(createRequire(path.join(root, "package.json")).resolve("swagger-ui-dist/package.json"));
  for (const f of ["swagger-ui-bundle.js", "swagger-ui.css", "LICENSE", "NOTICE"]) if (existsSync(path.join(swagger, f))) copyFileSync(path.join(swagger, f), path.join(SRC, "assets", "swagger-ui", f));
  const groups = [...new Set(DOCS.map((d) => d.group))];
  let nav = "  - Home: index.md\n";
  for (const g of groups) {
    nav += `  - ${yamlStr(g)}:\n`;
    for (const d of DOCS.filter((x) => x.group === g)) nav += `      - ${yamlStr(d.title)}: ${pages.get(d.file)}\n`;
    if (g === "Developer reference") nav += `      - "API explorer": api-explorer.md\n`;
  }
  writeFileSync(path.join(OUT, "mkdocs.yml"), mkdocsYml(nav));
  return { pages: DOCS.length + 2, assets: assets.size };
}

if (process.argv[1]?.endsWith(path.join("docs-site", "prepare.ts"))) {
  const r = prepare();
  console.log(`docs:site: ${r.pages} pages, ${r.assets} images -> ${path.relative(process.cwd(), OUT)}/ (build: cd ${path.relative(process.cwd(), OUT)} && zensical build)`);
}
