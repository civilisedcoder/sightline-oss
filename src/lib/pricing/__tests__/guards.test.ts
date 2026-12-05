import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_GUARDS, checkSource } from "@/lib/pricing/guards";

const base = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, 1 + i / 10]));

describe("pricing: sync guards", () => {
  it("accepts ordinary price movement and new SKUs", () => {
    const next = { ...base, k0: base.k0! * 1.1, k1: base.k1! * 0.95, extra: 3 };
    const g = checkSource(next, base, DEFAULT_GUARDS, ["k0", "k1"]);
    assert.equal(g.ok, true, g.reasons.join());
    assert.equal(g.added, 1);
    assert.equal(g.compared, 20);
  });

  it("rejects when too many prices move a lot", () => {
    const next = { ...base };
    for (let i = 0; i < 5; i++) next[`k${i}`] = base[`k${i}`]! * 1.5; // 25% of SKUs moved 50%
    const g = checkSource(next, base, DEFAULT_GUARDS);
    assert.equal(g.ok, false);
    assert.match(g.reasons.join(), /5 of 20 prices/);
  });

  it("rejects any 10x change, even one", () => {
    const g = checkSource({ ...base, k3: base.k3! * 100 }, base, DEFAULT_GUARDS);
    assert.equal(g.ok, false);
    assert.match(g.reasons.join(), /more than 10x.*k3/);
    assert.equal(checkSource({ ...base, k3: base.k3! / 20 }, base, DEFAULT_GUARDS).ok, false);
  });

  it("rejects missing required SKUs and too many missing SKUs", () => {
    const noK0: Record<string, number> = { ...base };
    delete noK0.k0;
    assert.match(checkSource(noK0, base, DEFAULT_GUARDS, ["k0"]).reasons.join(), /required SKU.*k0/);
    const half = Object.fromEntries(Object.entries(base).slice(0, 10));
    const g = checkSource(half, base, DEFAULT_GUARDS);
    assert.equal(g.ok, false);
    assert.match(g.reasons.join(), /10 of 20 known SKUs missing/);
  });

  it("rejects an empty source", () => {
    assert.equal(checkSource({}, base, DEFAULT_GUARDS).ok, false);
    assert.equal(checkSource({}, {}, DEFAULT_GUARDS).ok, false);
  });

  it("thresholds are configurable", () => {
    const next = { ...base };
    for (let i = 0; i < 5; i++) next[`k${i}`] = base[`k${i}`]! * 1.5;
    assert.equal(checkSource(next, base, { ...DEFAULT_GUARDS, maxChangedPct: 30 }).ok, true);
  });
});
