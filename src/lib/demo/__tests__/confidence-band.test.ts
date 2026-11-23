import { test } from "node:test";
import assert from "node:assert/strict";
import { confidenceBand } from "../../../app/_components/product/format";
import { HIGH_CONFIDENCE_THRESHOLD } from "../../scan-engine/cost-opportunity";

test("UI 'high' confidence badge matches the high-confidence saving threshold", () => {
  assert.equal(confidenceBand(HIGH_CONFIDENCE_THRESHOLD), "high");
  assert.equal(confidenceBand(0.8), "high"); // counted in highConfidenceMonthlySaving
  assert.equal(confidenceBand(HIGH_CONFIDENCE_THRESHOLD - 0.01), "medium");
  assert.equal(confidenceBand(0.5), "low");
});
