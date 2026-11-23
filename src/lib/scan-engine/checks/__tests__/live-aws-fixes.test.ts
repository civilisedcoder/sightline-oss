import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fetchBillingAttribution, isResourceDataNotEnabled } from "@/lib/billing/cost-explorer";
import { findingsForUnattachedVolumes } from "../unattached-ebs-volumes";
import { findingsForUnassociatedAddresses } from "../unassociated-elastic-ips";
import { findingToCostOpportunity } from "../../enrich-opportunities";

function awsError(name: string, message: string): Error {
  const e = new Error(message);
  e.name = name;
  (e as unknown as { Code: string }).Code = name;
  return e;
}

const OPT_IN_MSG =
  "Resource-level data granularity is an opt-in only feature. You can be enable this feature from the PAYER account's Cost Explorer Settings page.";

/** Fake CE client: WithResources throws `withResources`, GetCostAndUsage returns `total` USD (or throws). */
function fakeCe(opts: { withResources?: Error; usage?: Error; total?: string; unit?: string }) {
  return {
    send: async (cmd: { constructor: { name: string } }) => {
      if (cmd.constructor.name === "GetCostAndUsageWithResourcesCommand") {
        if (opts.withResources) throw opts.withResources;
        return { ResultsByTime: [] };
      }
      if (opts.usage) throw opts.usage;
      return { ResultsByTime: [{ Total: { UnblendedCost: { Amount: opts.total ?? "1.2166", Unit: opts.unit ?? "USD" } } }] };
    },
  } as never;
}

describe("live AWS test fixes: Cost Explorer", () => {
  it("recognises the resource-level opt-in AccessDeniedException", () => {
    assert.equal(isResourceDataNotEnabled(awsError("AccessDeniedException", OPT_IN_MSG)), true);
    assert.equal(isResourceDataNotEnabled(awsError("AccessDeniedException", "User is not authorized to perform: ce:GetCostAndUsage")), false);
  });

  it("keeps real Cost Explorer spend when resource-level data is not opted in", async () => {
    const a = await fetchBillingAttribution({ currency: "USD", client: fakeCe({ withResources: awsError("AccessDeniedException", OPT_IN_MSG) }) });
    assert.equal(a.source, "cost-explorer");
    assert.equal(a.monthlySpend, 1.2166);
    assert.match(a.warning ?? "", /resource-level data isn't enabled/);
    assert.doesNotMatch(a.warning ?? "", /denied/);
  });

  it("never reports the demo fixture spend for a live account when CE is denied", async () => {
    const denied = awsError("AccessDeniedException", "User is not authorized to perform: ce:GetCostAndUsageWithResources");
    const a = await fetchBillingAttribution({ currency: "USD", client: fakeCe({ withResources: denied }) });
    assert.equal(a.monthlySpend, undefined);
    assert.match(a.warning ?? "", /list-price estimates/);
  });

  it("warns when SIGHTLINE_CURRENCY differs from the Cost Explorer unit", async () => {
    const a = await fetchBillingAttribution({ currency: "GBP", client: fakeCe({ withResources: awsError("AccessDeniedException", OPT_IN_MSG) }) });
    assert.equal(a.unit, "USD");
    assert.match(a.warning ?? "", /SIGHTLINE_CURRENCY=USD/);
    const same = await fetchBillingAttribution({ currency: "USD", client: fakeCe({}) });
    assert.doesNotMatch(same.warning ?? "", /SIGHTLINE_CURRENCY/);
  });
});

describe("live AWS test fixes: resource tags", () => {
  const tags = [{ Key: "Project", Value: "sightline-sandbox" }, { Key: "Name", Value: "sbx" }];

  it("carries EBS volume tags through to the cost opportunity", () => {
    const [f] = findingsForUnattachedVolumes([{ VolumeId: "vol-0abc", State: "available", Size: 1, VolumeType: "gp3", Tags: tags }], "eu-west-2", "123456789012", "ec2.unattached-ebs-volumes");
    assert.deepEqual(f!.tags, { Project: "sightline-sandbox", Name: "sbx" });
    const opp = findingToCostOpportunity(f!, { byResourceId: new Map(), currency: "USD", source: "fixture" }, "USD");
    assert.deepEqual(opp!.resource.tags, { Project: "sightline-sandbox", Name: "sbx" });
  });

  it("carries Elastic IP tags and defaults to {} when untagged", () => {
    const [f] = findingsForUnassociatedAddresses([{ AllocationId: "eipalloc-0abc", PublicIp: "1.2.3.4", Tags: tags }], "eu-west-2", "123456789012", "ec2.unassociated-elastic-ips");
    assert.equal(f!.tags?.Project, "sightline-sandbox");
    const [g] = findingsForUnassociatedAddresses([{ AllocationId: "eipalloc-0def", PublicIp: "1.2.3.5" }], "eu-west-2", "123456789012", "ec2.unassociated-elastic-ips");
    const opp = findingToCostOpportunity(g!, { byResourceId: new Map(), currency: "USD", source: "fixture" }, "USD");
    assert.deepEqual(opp!.resource.tags, {});
  });
});
