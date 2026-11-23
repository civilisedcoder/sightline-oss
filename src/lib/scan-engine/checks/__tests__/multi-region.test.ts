// Classic-check totals: AI spend (which adds its own opportunities) is covered in src/lib/ai-spend/__tests__.
process.env.SIGHTLINE_AI_SOURCES = "off";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { DescribeRegionsCommand } from "@aws-sdk/client-ec2";
import {
  discoverEnabledRegions,
  explicitRegionSelection,
  FIXTURE_REGIONS,
  InvalidRegionError,
  isValidRegionName,
  parseRegionList,
  regionConcurrency,
  resolveScanRegions,
} from "../../regions";
import { mapWithConcurrency } from "../../concurrency";
import {
  ensureUniqueFindingIds,
  executeScanPlan,
  fixtureFindingsForRegions,
  overallStatus,
  runScan,
} from "../../runner";
import { summariseByRegion } from "../../cost-opportunity";
import { enrichCostOpportunities } from "../../enrich-opportunities";
import { fixtureAttribution } from "@/lib/billing";
import { FIXTURE_FINDINGS } from "../../fixtures";
import type { Check, Finding, ScanContext } from "../../types";

function finding(id: string, region: string, checkId = "test.check"): Finding {
  return {
    id,
    title: id,
    severity: "low",
    pillar: "cost",
    region,
    accountId: "111",
    evidence: "test",
    fixGuidance: "n/a",
    status: "open",
    checkId,
  };
}

describe("region parsing and selection", () => {
  it("validates AWS region names", () => {
    for (const r of ["us-east-1", "eu-central-2", "ap-southeast-5", "us-gov-west-1", "il-central-1"]) {
      assert.equal(isValidRegionName(r), true, r);
    }
    for (const r of ["", "us-east", "EU-WEST-1", "eu_west_1", "global", "us-east-1; rm"]) {
      assert.equal(isValidRegionName(r), false, r);
    }
  });

  it("parses arrays and comma lists, trims, lowercases and dedupes", () => {
    assert.deepEqual(parseRegionList(" eu-west-1, US-EAST-1 ,eu-west-1"), ["eu-west-1", "us-east-1"]);
    assert.deepEqual(parseRegionList(["eu-central-1"]), ["eu-central-1"]);
    assert.equal(parseRegionList(""), undefined);
    assert.equal(parseRegionList([]), undefined);
    assert.equal(parseRegionList(undefined), undefined);
    assert.equal(parseRegionList("all"), "all");
  });

  it("rejects invalid names instead of silently shrinking coverage", () => {
    assert.throws(() => parseRegionList("eu-west-1,eu-wset"), InvalidRegionError);
  });

  it("applies precedence: request regions > legacy region > env > discover", () => {
    assert.deepEqual(
      explicitRegionSelection({ regions: ["eu-west-1"], region: "us-east-1", env: "ap-south-1" }),
      { regions: ["eu-west-1"], source: "request" }
    );
    assert.deepEqual(
      explicitRegionSelection({ region: "us-east-1", env: "ap-south-1" }),
      { regions: ["us-east-1"], source: "request" }
    );
    assert.deepEqual(explicitRegionSelection({ env: "eu-west-1,us-east-1" }), {
      regions: ["eu-west-1", "us-east-1"],
      source: "env",
    });
    assert.equal(explicitRegionSelection({}), "discover");
    assert.equal(explicitRegionSelection({ env: "all" }), "discover");
    assert.equal(explicitRegionSelection({ regions: "all", env: "eu-west-1" }), "discover");
  });

  it("clamps region concurrency", () => {
    assert.equal(regionConcurrency(3), 3);
    assert.equal(regionConcurrency(0), 4);
    assert.equal(regionConcurrency(99), 10);
  });
});

describe("region discovery (ec2:DescribeRegions)", () => {
  it("asks for enabled regions only and drops not-opted-in ones", async () => {
    const sent: DescribeRegionsCommand[] = [];
    const ec2 = {
      send: async (cmd: DescribeRegionsCommand) => {
        sent.push(cmd);
        return {
          Regions: [
            { RegionName: "us-east-1", OptInStatus: "opt-in-not-required" },
            { RegionName: "eu-south-1", OptInStatus: "opted-in" },
            { RegionName: "af-south-1", OptInStatus: "not-opted-in" },
            { RegionName: "eu-west-1", OptInStatus: "opt-in-not-required" },
          ],
        };
      },
    };
    const regions = await discoverEnabledRegions("us-east-1", undefined, ec2 as never);
    assert.deepEqual(regions, ["eu-south-1", "eu-west-1", "us-east-1"]);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].input.AllRegions, false);
  });

  it("uses discovery when nothing explicit is configured", async () => {
    const res = await resolveScanRegions({
      homeRegion: "eu-west-1",
      discover: async () => ["eu-west-1", "us-east-1"],
    });
    assert.deepEqual(res, { regions: ["eu-west-1", "us-east-1"], source: "discovered" });
  });

  it("does not call discovery when regions are explicit", async () => {
    let called = false;
    const res = await resolveScanRegions({
      env: "eu-central-1",
      homeRegion: "eu-west-1",
      discover: async () => {
        called = true;
        return [];
      },
    });
    assert.equal(called, false);
    assert.deepEqual(res.regions, ["eu-central-1"]);
    assert.equal(res.source, "env");
  });

  it("falls back to the home region with a warning when discovery is denied", async () => {
    const res = await resolveScanRegions({
      homeRegion: "eu-west-1",
      discover: async () => {
        throw Object.assign(new Error("not authorized to perform ec2:DescribeRegions"), {
          name: "UnauthorizedOperation",
        });
      },
    });
    assert.deepEqual(res.regions, ["eu-west-1"]);
    assert.equal(res.source, "home-region-fallback");
    assert.match(res.warning ?? "", /DescribeRegions/);
  });
});

describe("bounded concurrency", () => {
  it("never exceeds the limit and preserves input order", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapWithConcurrency([5, 1, 4, 2, 3, 0], 2, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, n * 3));
      inFlight--;
      return n * 10;
    });
    assert.equal(peak, 2);
    assert.deepEqual(out, [50, 10, 40, 20, 30, 0]);
  });
});

describe("executeScanPlan (multi-region orchestration)", () => {
  function makeChecks(opts: { failRegion?: string; partialRegion?: string }) {
    const calls = { global: 0, regional: [] as string[], peak: 0 };
    let inFlight = 0;
    const globalCheck: Check = {
      id: "test.global",
      name: "Global",
      pillar: "security",
      description: "",
      scope: "global",
      async run() {
        calls.global++;
        return [finding("iam-thing", "global", "test.global")];
      },
    };
    const regionalA: Check = {
      id: "test.regional-a",
      name: "Regional A",
      pillar: "cost",
      description: "",
      scope: "regional",
      async run(ctx: ScanContext) {
        inFlight++;
        calls.peak = Math.max(calls.peak, inFlight);
        calls.regional.push(ctx.region);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        if (ctx.region === opts.failRegion) throw new Error("AuthFailure: region disabled");
        // Same id in every region on purpose (like an ALB name).
        return [finding("dup-id", ctx.region, "test.regional-a")];
      },
    };
    const regionalB: Check = {
      id: "test.regional-b",
      name: "Regional B",
      pillar: "cost",
      description: "",
      scope: "regional",
      async run(ctx: ScanContext) {
        if (ctx.region === opts.failRegion || ctx.region === opts.partialRegion) {
          throw new Error("ThrottlingException");
        }
        return [finding(`b-${ctx.region}`, ctx.region, "test.regional-b")];
      },
    };
    return { checks: [globalCheck, regionalA, regionalB], calls };
  }

  it("runs global checks once, regional checks per region, and isolates a failing region", async () => {
    const { checks, calls } = makeChecks({ failRegion: "eu-south-1" });
    const out = await executeScanPlan({
      accountId: "111",
      homeRegion: "eu-west-1",
      regions: ["eu-west-1", "us-east-1", "eu-south-1"],
      checks,
      concurrency: 2,
      credentialMode: "local",
    });

    assert.equal(calls.global, 1);
    assert.deepEqual([...calls.regional].sort(), ["eu-south-1", "eu-west-1", "us-east-1"]);
    assert.ok(calls.peak <= 2);

    const byRegion = Object.fromEntries(out.regionStatuses.map((r) => [r.region, r]));
    assert.equal(byRegion["eu-west-1"].status, "succeeded");
    assert.equal(byRegion["us-east-1"].status, "succeeded");
    assert.equal(byRegion["eu-south-1"].status, "failed");
    assert.equal(byRegion["eu-south-1"].checksFailed, 2);
    assert.equal(byRegion["eu-south-1"].errors.length, 2);
    assert.match(byRegion["eu-south-1"].errors[0].message, /AuthFailure|Throttling/);
    assert.deepEqual(
      out.regionStatuses.map((r) => r.region),
      ["eu-west-1", "us-east-1", "eu-south-1"]
    );

    // A failed region yields ONE info finding, not one per check.
    const regionErrors = out.findings.filter((f) => f.checkId === "sightline.region");
    assert.equal(regionErrors.length, 1);
    assert.equal(regionErrors[0].region, "eu-south-1");
    assert.equal(regionErrors[0].severity, "info");

    assert.equal(out.global.status, "succeeded");
    assert.equal(out.global.checksRun, 1);
    assert.equal(overallStatus(out.regionStatuses, out.global), "partial");

    // Every finding keeps its region; ids are unique across regions.
    const ids = out.findings.map((f) => f.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(
      out.findings.filter((f) => f.checkId === "test.regional-a").map((f) => f.region).sort(),
      ["eu-west-1", "us-east-1"]
    );
  });

  it("marks a region partial when only some checks fail", async () => {
    const { checks } = makeChecks({ partialRegion: "us-east-1" });
    const out = await executeScanPlan({
      accountId: "111",
      homeRegion: "us-east-1",
      regions: ["us-east-1", "eu-west-1"],
      checks,
      concurrency: 4,
      credentialMode: "local",
    });
    const use1 = out.regionStatuses.find((r) => r.region === "us-east-1")!;
    assert.equal(use1.status, "partial");
    assert.equal(use1.checksFailed, 1);
    const errFinding = out.findings.find((f) => f.id === "check-error-test.regional-b-us-east-1");
    assert.ok(errFinding);
    assert.equal(errFinding!.region, "us-east-1");
    assert.equal(overallStatus(out.regionStatuses, out.global), "partial");
  });

  it("reports succeeded when every region and the global checks succeed", async () => {
    const { checks } = makeChecks({});
    const out = await executeScanPlan({
      accountId: "111",
      homeRegion: "us-east-1",
      regions: ["us-east-1", "eu-west-1", "eu-central-1"],
      checks,
      concurrency: 3,
      credentialMode: "local",
    });
    assert.equal(overallStatus(out.regionStatuses, out.global), "succeeded");
    assert.equal(out.regionStatuses.every((r) => r.findingCount === 2), true);
  });

  it("reports failed only when every region and the global checks fail", () => {
    const failedRegion = {
      region: "eu-west-1",
      status: "failed" as const,
      startedAt: "",
      finishedAt: "",
      durationMs: 0,
      checksRun: 1,
      checksFailed: 1,
      findingCount: 1,
      opportunityCount: 0,
      potentialMonthlySaving: 0,
      errors: [],
    };
    const globalFailed = { status: "failed" as const, checksRun: 1, checksFailed: 1, findingCount: 1, errors: [] };
    const globalOk = { ...globalFailed, status: "succeeded" as const, checksFailed: 0 };
    assert.equal(overallStatus([failedRegion], globalFailed), "failed");
    assert.equal(overallStatus([failedRegion], globalOk), "partial");
  });

  it("dedupes colliding ids deterministically", () => {
    const out = ensureUniqueFindingIds([
      finding("x", "eu-west-1"),
      finding("x", "us-east-1"),
      finding("y", "us-east-1"),
    ]);
    assert.deepEqual(out.map((f) => f.id), ["x", "x-us-east-1", "y"]);
  });
});

describe("multi-region fixtures and cost aggregation", () => {
  const savedEnv: Record<string, string | undefined> = {};
  before(() => {
    for (const k of ["SIGHTLINE_SCAN_RUN_STORE", "SIGHTLINE_REGIONS", "SIGHTLINE_CURRENCY"]) {
      savedEnv[k] = process.env[k];
    }
    process.env.SIGHTLINE_SCAN_RUN_STORE = "memory";
    delete process.env.SIGHTLINE_REGIONS;
    process.env.SIGHTLINE_CURRENCY = "GBP";
  });
  after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("ships fixtures for eu-west-1, us-east-1 and eu-central-1", () => {
    const regions = new Set(
      FIXTURE_FINDINGS.filter((f) => f.pillar === "cost" && f.severity !== "info").map((f) => f.region)
    );
    for (const r of FIXTURE_REGIONS) assert.ok(regions.has(r), r);
  });

  it("every opportunity carries its finding's region", () => {
    const opps = enrichCostOpportunities(FIXTURE_FINDINGS, fixtureAttribution("GBP"), "GBP");
    for (const o of opps) {
      const src = FIXTURE_FINDINGS.find((f) => `opp-${f.id}` === o.id)!;
      assert.equal(o.resource.region, src.region);
    }
  });

  it("aggregates savings per region and the regions sum to the total", () => {
    const opps = enrichCostOpportunities(FIXTURE_FINDINGS, fixtureAttribution("GBP"), "GBP");
    const byRegion = summariseByRegion(opps);
    const total = opps.reduce((s, o) => s + o.economics.estimatedMonthlySaving, 0);
    const sum = byRegion.reduce((s, r) => s + r.potentialMonthlySaving, 0);
    assert.equal(Math.round(sum * 100), Math.round(total * 100));
    assert.deepEqual(byRegion.map((r) => r.region).sort(), [...FIXTURE_REGIONS].sort());
  });

  it("fixture scan defaults to three regions and returns a ScanRun", async () => {
    const res = await runScan({ forceFixtures: true });
    assert.equal(res.mode, "fixture");
    assert.deepEqual(res.regions, [...FIXTURE_REGIONS]);
    assert.equal(res.scanRun.status, "succeeded");
    assert.equal(res.scanRun.regionSource, "fixture");
    assert.equal(res.scanRun.regionStatuses.length, 3);
    assert.ok(res.scanRun.id.length > 0);
    assert.ok(res.scanRun.finishedAt);
    assert.equal(res.scanRun.counts.findings, res.findings.length);
    assert.equal(res.scanRun.counts.opportunities, res.opportunities.length);
    const oppRegions = new Set(res.opportunities.map((o) => o.resource.region));
    assert.deepEqual([...oppRegions].sort(), [...FIXTURE_REGIONS].sort());
    assert.equal(res.costSummary!.byRegion.length, 3);
    const perRegion = res.scanRun.regionStatuses.reduce((s, r) => s + r.potentialMonthlySaving, 0);
    assert.equal(Math.round(perRegion * 100), Math.round(res.costSummary!.potentialMonthlySaving * 100));
  });

  it("fixture scan honours an explicit region list (global findings kept)", async () => {
    const res = await runScan({ forceFixtures: true, regions: ["eu-central-1"] });
    assert.deepEqual(res.regions, ["eu-central-1"]);
    assert.equal(res.scanRun.regionSource, "request");
    assert.ok(res.opportunities.length > 0);
    assert.ok(res.opportunities.every((o) => o.resource.region === "eu-central-1"));
    assert.ok(res.findings.some((f) => f.checkId === "iam.root-mfa"));
    assert.ok(
      res.findings
        .filter((f) => f.pillar === "cost" && f.checkId !== "sightline.fixture-notice")
        .every((f) => f.region === "eu-central-1")
    );
  });

  it("fixture region filter keeps global findings only once", () => {
    const f = fixtureFindingsForRegions(["us-east-1"]);
    assert.ok(f.every((x) => x.region === "us-east-1" || x.region === "global" || x.checkId === "s3.public-access-block"));
  });

  it("rejects invalid regions before scanning", async () => {
    await assert.rejects(runScan({ forceFixtures: true, regions: ["eu-west-1", "nope"] }), InvalidRegionError);
  });
});
