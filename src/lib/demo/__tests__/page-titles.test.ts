import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "fs";
import path from "path";
import { PAGE_TITLES, TITLE_TEMPLATE, fullTitle } from "@/lib/page-titles";

const APP_DIR = path.join(process.cwd(), "src", "app", "(app)");

/** Route dirs (relative to the (app) group) that contain a page.tsx, e.g. "aws/findings". */
function pageRoutes(dir = APP_DIR, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) => {
      const rel = prefix ? `${prefix}/${d.name}` : d.name;
      const own = existsSync(path.join(dir, d.name, "page.tsx")) ? [rel] : [];
      return [...own, ...pageRoutes(path.join(dir, d.name), rel)];
    });
}

describe("accessibility: landmarks and page titles", () => {
  it("every app page has its own layout exporting a unique title", () => {
    const routes = pageRoutes();
    assert.ok(routes.length >= 11);
    for (const r of routes) {
      const layout = path.join(APP_DIR, r, "layout.tsx");
      assert.ok(existsSync(layout), `${r}/layout.tsx`);
      assert.match(readFileSync(layout, "utf8"), new RegExp(`PAGE_TITLES\\["/${r}"\\]`), r);
      assert.ok(PAGE_TITLES[`/${r}` as keyof typeof PAGE_TITLES], r);
    }
    const titles = Object.values(PAGE_TITLES);
    assert.equal(new Set(titles).size, titles.length, "titles are unique");
    assert.equal(fullTitle("/app"), "Overview · Sightline");
    assert.equal(TITLE_TEMPLATE, "%s · Sightline");
    assert.match(readFileSync(path.join(process.cwd(), "src/app/layout.tsx"), "utf8"), /template: TITLE_TEMPLATE/);
  });

  it("app shell renders one <main id=\"main\"> and pages don't nest another", () => {
    assert.match(readFileSync(path.join(APP_DIR, "layout.tsx"), "utf8"), /<main className="app-main" id="main"/);
    for (const r of pageRoutes()) {
      const page = path.join(APP_DIR, r, "page.tsx");
      if (existsSync(page)) assert.doesNotMatch(readFileSync(page, "utf8"), /<main[\s>]/, r);
    }
    // Sign-in pages: the (auth) layout owns <main>; the pages render a <section> card.
    assert.match(readFileSync(path.join(process.cwd(), "src/app/(auth)/layout.tsx"), "utf8"), /<main id="main"/);
    for (const f of ["src/app/(auth)/login/page.tsx", "src/app/(auth)/setup/admin/FirstRunForm.tsx"]) {
      assert.doesNotMatch(readFileSync(path.join(process.cwd(), f), "utf8"), /<main[\s>]/, f);
    }
  });
});
