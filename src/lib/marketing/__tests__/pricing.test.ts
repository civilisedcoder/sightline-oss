import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getPricingCompare,
  getPricingTier,
  PRICING_CONTACT_HREF,
  PRICING_FAQ,
  PRICING_TIERS,
} from "../pricing";

test("Community is free forever with no tracked-spend language", () => {
  const community = PRICING_TIERS.find((t) => t.id === "community");
  assert.ok(community);
  assert.match(community.price, /free/i);
  assert.ok(community.featured);
  const blob = [community.price, community.priceNote, community.summary, ...community.includes].join("\n");
  assert.doesNotMatch(blob, /%/);
  assert.doesNotMatch(blob, /tracked spend cap|up to \$/i);
});

test("Commercial is flat per organisation and never % of spend", () => {
  const commercial = PRICING_TIERS.find((t) => t.id === "commercial");
  assert.ok(commercial);
  assert.match(commercial.eyebrow, /flat/i);
  assert.match(commercial.priceNote, /flat fee/i);
  assert.match(commercial.priceNote, /never a %/i);
  // No invented dollar list prices on the page.
  assert.doesNotMatch(commercial.price, /\$\d/);
  assert.doesNotMatch(commercial.priceNote, /\$\d/);
});

test("contact path is GitHub issues, not an invented sales email", () => {
  assert.equal(PRICING_CONTACT_HREF, "https://github.com/civilisedcoder/sightline-oss/issues/new");
  assert.equal(PRICING_TIERS.find((t) => t.id === "commercial")?.cta.href, PRICING_CONTACT_HREF);
  assert.doesNotMatch(PRICING_CONTACT_HREF, /mailto:/i);
});

test("comparison positions against spend-capped hosted FinOps", () => {
  const rows = getPricingCompare();
  assert.ok(rows.length >= 5);
  const basis = rows.find((r) => /pricing basis/i.test(r.label));
  assert.ok(basis);
  assert.match(basis.sightline, /flat/i);
  assert.match(basis.hosted, /tracked/i);
  const cap = rows.find((r) => /tracked-spend/i.test(r.label));
  assert.ok(cap);
  assert.match(cap.sightline, /none/i);
});

test("FAQ covers free Community, no % tax, and what Enterprise unlocks", () => {
  assert.ok(PRICING_FAQ.length >= 4);
  const text = PRICING_FAQ.map((f) => `${f.q}\n${f.a}`).join("\n");
  assert.match(text, /tracked-spend/i);
  assert.match(text, /percentage|% of/i);
  assert.match(text, /SSO/i);
  assert.match(text, /do not publish a list price/i);
  assert.match(text, /Enterprise licence/i);
});

test("tiers match the open-core split", async () => {
  const { EE_CATALOG, EE_FEATURES } = await import("@/lib/licensing/features");
  const community = PRICING_TIERS.find((t) => t.id === "community")!.includes.join("\n");
  const enterprise = PRICING_TIERS.find((t) => t.id === "commercial")!.includes.join("\n");
  assert.match(community, /AGPL-3\.0/);
  for (const f of EE_FEATURES) assert.ok(!community.includes(EE_CATALOG[f].name), `${f} is not in Community`);
  for (const w of ["SSO", "Ask Sightline", "IaC agent", "AI vendor spend", "SaaS cost connectors", "Gross margin", "Jira"]) assert.match(enterprise, new RegExp(w), w);
});

test("getters return the same published tiers", () => {
  assert.deepEqual(getPricingTier(), PRICING_TIERS);
  assert.equal(getPricingTier().length, 2);
});
