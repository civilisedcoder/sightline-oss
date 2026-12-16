import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "fs";
import path from "path";
import {
  ACTIVE_MODULES,
  MODULES,
  activeNavHref,
  getModule,
  moduleForPath,
  opportunitiesForModule,
  summarisePlatform,
  PLATFORM_NAV,
  PLATFORM_SIDEBAR_NAV,
} from "@/lib/modules/registry";
import { LEGACY_ROUTE_MAP, legacyRedirects, resolveLegacyPath } from "@/lib/modules/redirects";
import { scopeResultToModule } from "@/lib/modules/scope";
import { classifyPath } from "@/lib/auth/route-access";
import { PAGE_TITLES } from "@/lib/page-titles";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import type { ScanResult } from "@/lib/scan-engine/types";
import { hygieneOpportunities, isZeroSaving, savingsRunCounts } from "@/lib/scan-engine/savings-filter";

const APP_DIR = path.join(process.cwd(), "src", "app", "(app)");

function opp(id: string, category: CostOpportunity["analysis"]["category"], saving: number, status = "open"): CostOpportunity {
  return {
    id,
    status,
    resource: { id, type: "x", accountId: "111111111111", region: "us-east-1", tags: {} },
    economics: { currentMonthlyCost: saving, estimatedMonthlySaving: saving, estimatedAnnualSaving: saving * 12, savingPercent: 100, currency: "USD" },
    analysis: { category, confidence: 0.95 },
  } as unknown as CostOpportunity;
}

describe("module registry", () => {
  it("has unique ids and base paths; AWS, LLM, Kubernetes and Custom providers are active", () => {
    assert.equal(new Set(MODULES.map((m) => m.id)).size, MODULES.length);
    assert.equal(new Set(MODULES.map((m) => m.basePath)).size, MODULES.length);
    assert.deepEqual(ACTIVE_MODULES.map((m) => m.id), ["aws", "llm", "kubernetes", "custom"]);
    assert.ok(MODULES.filter((m) => m.status === "coming-soon").length >= 2);
  });

  it("every active module's nav lives in its own route space, has a page, a title and is auth-gated", () => {
    for (const m of ACTIVE_MODULES) {
      assert.ok(m.nav.length > 0, m.id);
      assert.ok(m.settingsPath && m.nav.some((n) => n.href === m.settingsPath), `${m.id} settings in nav`);
      for (const n of m.nav) {
        assert.ok(n.href === m.basePath || n.href.startsWith(`${m.basePath}/`), n.href);
        assert.ok(existsSync(path.join(APP_DIR, n.href.slice(1), "page.tsx")), `${n.href} page`);
        assert.ok(PAGE_TITLES[n.href as keyof typeof PAGE_TITLES], `${n.href} title`);
        assert.equal(classifyPath(n.href), "private-page", n.href);
      }
    }
    assert.equal(classifyPath("/app"), "private-page");
  });

  it("coming-soon modules expose no routes or sources", () => {
    for (const m of MODULES.filter((x) => x.status === "coming-soon")) {
      assert.deepEqual(m.nav, []);
      assert.deepEqual(m.opportunitySources, []);
      assert.equal(moduleForPath(m.basePath), null);
    }
  });

  it("secret config fields are flagged secret", () => {
    for (const m of MODULES) for (const f of m.configSchema) if (f.kind === "secret") assert.equal(f.secret, true, f.key);
  });

  it("maps paths to modules and picks the most specific nav item", () => {
    assert.equal(moduleForPath("/aws")?.id, "aws");
    assert.equal(moduleForPath("/aws/findings")?.id, "aws");
    assert.equal(moduleForPath("/llm/settings")?.id, "llm");
    assert.equal(moduleForPath("/app"), null);
    assert.equal(moduleForPath("/awsx"), null);
    const aws = getModule("aws")!;
    assert.equal(activeNavHref(aws, "/aws/findings"), "/aws/findings");
    assert.equal(activeNavHref(aws, "/aws"), "/aws");
  });

  it("partitions opportunities by module and ranks cross-module by saving", () => {
    const all = [opp("ebs", "idle", 40), opp("bedrock", "ai-spend", 120), opp("nat", "architecture", 32.85), opp("old", "idle", 999, "resolved")];
    assert.deepEqual(opportunitiesForModule("aws", all).map((o) => o.id), ["ebs", "nat", "old"]);
    assert.deepEqual(opportunitiesForModule("llm", all).map((o) => o.id), ["bedrock"]);
    assert.deepEqual(opportunitiesForModule("kubernetes", all), []);
    const s = summarisePlatform(all);
    assert.equal(s.potentialMonthlySaving, 192.85);
    assert.deepEqual(s.ranked.map((r) => [r.moduleId, r.opportunity.id]), [["llm", "bedrock"], ["aws", "ebs"], ["aws", "nat"]]);
    assert.equal(s.modules.find((m) => m.id === "aws")?.potentialMonthlySaving, 72.85);
    assert.equal(s.modules.find((m) => m.id === "llm")?.openCount, 1);
  });

  it("scopes a scan result's cost summary to one module", () => {
    const result = {
      opportunities: [opp("ebs", "idle", 40), opp("bedrock", "ai-spend", 120)],
      costSummary: { currency: "USD", monthlySpend: 500, potentialMonthlySaving: 160, highConfidenceMonthlySaving: 160, byRegion: [], byAccount: [] },
    } as unknown as ScanResult;
    const aws = scopeResultToModule(result, "aws");
    assert.deepEqual(aws.opportunities.map((o) => o.id), ["ebs"]);
    assert.equal(aws.costSummary?.potentialMonthlySaving, 40);
    assert.equal(aws.costSummary?.monthlySpend, 500);
  });
});

describe("legacy route redirects", () => {
  it("every legacy path redirects into an existing module page", () => {
    for (const [from, to] of Object.entries(LEGACY_ROUTE_MAP)) {
      assert.ok(moduleForPath(to), `${from} -> ${to}`);
      assert.ok(existsSync(path.join(APP_DIR, to.slice(1), "page.tsx")), to);
      assert.ok(!existsSync(path.join(APP_DIR, from.slice(1))), `old route dir ${from} removed`);
    }
  });

  it("resolves exact and nested legacy paths", () => {
    assert.equal(resolveLegacyPath("/findings"), "/aws/findings");
    assert.equal(resolveLegacyPath("/ai-spend"), "/llm");
    assert.equal(resolveLegacyPath("/settings"), "/llm/settings");
    assert.equal(resolveLegacyPath("/connect/x"), "/aws/connect/x");
    assert.equal(resolveLegacyPath("/findingsx"), null);
    assert.equal(resolveLegacyPath("/aws/findings"), null);
  });

  it("emits next.config rules for the path and its sub-paths, wired in next.config.ts", () => {
    const rules = legacyRedirects();
    assert.equal(rules.length, Object.keys(LEGACY_ROUTE_MAP).length * 2);
    assert.ok(rules.some((r) => r.source === "/opportunities" && r.destination === "/aws/opportunities"));
    assert.ok(rules.some((r) => r.source === "/ai-spend/:path*" && r.destination === "/llm/:path*"));
    assert.ok(rules.every((r) => r.permanent && r.destination.startsWith("/") && !r.destination.startsWith("//")));
    assert.match(readFileSync(path.join(process.cwd(), "next.config.ts"), "utf8"), /legacyRedirects\(\)/);
  });
});

describe("$0 hygiene opportunities", () => {
  const logGroup = opp("log-group", "idle", 0);
  const tiny = opp("tiny", "idle", 0.004);
  const real = opp("real", "idle", 12.5);

  it("rounds to cents: 0 and 0.004 are $0.00, 0.005 rounds to $0.01", () => {
    assert.equal(isZeroSaving(logGroup), true);
    assert.equal(isZeroSaving(tiny), true);
    assert.equal(isZeroSaving(opp("half-cent", "idle", 0.005)), false);
    assert.equal(isZeroSaving(real), false);
  });

  it("unknown savings are not treated as $0", () => {
    const u = { ...logGroup, economics: { ...logGroup.economics, savingUnknown: true } };
    assert.equal(isZeroSaving(u), false);
  });

  it("are left out of platform savings rankings, totals and open counts", () => {
    const s = summarisePlatform([logGroup, tiny, real, opp("dismissed", "idle", 50, "dismissed")]);
    assert.deepEqual(s.ranked.map((r) => r.opportunity.id), ["real"]);
    assert.equal(s.potentialMonthlySaving, 12.5);
    const aws = s.modules.find((m) => m.id === "aws")!;
    assert.equal(aws.openCount, 1);
  });

  it("stay reachable as hygiene", () => {
    assert.deepEqual(hygieneOpportunities([logGroup, tiny, real]).map((o) => o.id), ["log-group", "tiny"]);
  });
});

describe("platform (Home) sidebar nav", () => {
  it("gives platform pages a Home nav", () => {
    assert.equal(moduleForPath("/app"), null);
    assert.deepEqual(PLATFORM_NAV.map((n) => n.href), ["/app", "/ask", "/setup", "/admin", "/account"]);
    assert.equal(activeNavHref(PLATFORM_SIDEBAR_NAV, "/app"), "/app");
    assert.equal(activeNavHref(PLATFORM_SIDEBAR_NAV, "/admin/users"), "/admin");
  });
});

describe("Scan run panel counts", () => {
  it("leave out $0 hygiene and non-open opportunities, per region and per account", () => {
    const a = opp("a", "idle", 12.5);
    const zero = opp("zero", "idle", 0);
    const tiny = opp("tiny", "idle", 0.004);
    const dismissed = opp("dismissed", "idle", 40, "dismissed");
    const other = { ...opp("other", "idle", 3), resource: { id: "other", type: "x", accountId: "222222222222", region: "eu-west-1", tags: {} } } as CostOpportunity;
    const c = savingsRunCounts([a, zero, tiny, dismissed, other]);
    assert.equal(c.total, 2);
    assert.equal(c.byRegion("us-east-1"), 1);
    assert.equal(c.byRegion("eu-west-1"), 1);
    assert.equal(c.byRegion("eu-west-1", "111111111111"), 0);
    assert.equal(c.byAccount("222222222222"), 1);
    assert.equal(c.byAccount("111111111111"), 1);
  });
});
