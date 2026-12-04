import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  clearEc2ProbeCache,
  clearScannerPrincipalCache,
  detectEc2,
  normalizeCallerArn,
  resolveScannerPrincipal,
  suggestedDeploymentMode,
} from "@/lib/connect/scanner-principal";
import { onboardingRegion } from "@/lib/setup/service";

const USER = "arn:aws:iam::111122223333:user/sightline-scanner";
const ROLE = "arn:aws:iam::111122223333:role/SightlineScanner";

describe("normalizeCallerArn", () => {
  it("maps an assumed-role session to its IAM role", () => {
    assert.deepEqual(normalizeCallerArn("arn:aws:sts::111122223333:assumed-role/SightlineScanner/i-0abc"), { arn: ROLE, kind: "role" });
  });
  it("keeps IAM user ARNs as they are", () => {
    assert.deepEqual(normalizeCallerArn(USER), { arn: USER, kind: "user" });
  });
  it("rejects placeholders and federated users", () => {
    assert.deepEqual(normalizeCallerArn(ROLE), { arn: ROLE, kind: "role" });
    assert.equal(normalizeCallerArn("arn:aws:iam::YOUR_SIGHTLINE_ACCOUNT:role/SightlineScanner"), null);
    assert.equal(normalizeCallerArn("arn:aws:sts::111122223333:federated-user/bob"), null);
    assert.equal(normalizeCallerArn(undefined), null);
  });
  it("keeps the partition (GovCloud)", () => {
    assert.equal(normalizeCallerArn("arn:aws-us-gov:sts::111122223333:assumed-role/R/s")?.arn, "arn:aws-us-gov:iam::111122223333:role/R");
  });
});

describe("resolveScannerPrincipal", () => {
  beforeEach(() => clearScannerPrincipalCache());

  it("prefers the configured env principal and does not call STS", async () => {
    let calls = 0;
    const p = await resolveScannerPrincipal({ env: { SIGHTLINE_SCANNER_PRINCIPAL_ARN: ROLE }, lookup: async () => ((calls += 1), USER) });
    assert.deepEqual(p, { arn: ROLE, source: "env", kind: "role" });
    assert.equal(calls, 0);
  });

  it("falls back to sts:GetCallerIdentity (IAM user)", async () => {
    const p = await resolveScannerPrincipal({ env: {}, lookup: async () => USER });
    assert.deepEqual(p, { arn: USER, source: "sts", kind: "user" });
  });

  it("falls back to sts:GetCallerIdentity (task role session → role ARN)", async () => {
    const p = await resolveScannerPrincipal({ env: { SIGHTLINE_SCANNER_PRINCIPAL_ARN: "" }, lookup: async () => "arn:aws:sts::111122223333:assumed-role/SightlineScanner/task" });
    assert.deepEqual(p, { arn: ROLE, source: "sts", kind: "role" });
  });

  it("caches successes and retries after the failure TTL", async () => {
    let calls = 0;
    let t = 0;
    const failing = async () => {
      calls += 1;
      throw new Error("no credentials");
    };
    assert.equal((await resolveScannerPrincipal({ env: {}, lookup: failing, now: () => t })).arn, null);
    await resolveScannerPrincipal({ env: {}, lookup: failing, now: () => t + 1000 });
    assert.equal(calls, 1);
    t = 61_000;
    const ok = await resolveScannerPrincipal({ env: {}, lookup: async () => ((calls += 1), USER), now: () => t });
    assert.equal(ok.arn, USER);
    assert.equal(calls, 2);
    await resolveScannerPrincipal({ env: {}, lookup: async () => ((calls += 1), ROLE), now: () => t + 60_000 });
    assert.equal(calls, 2);
  });

  it("reports unresolved when STS fails or returns an unusable ARN", async () => {
    assert.deepEqual(
      await resolveScannerPrincipal({
        env: {},
        lookup: async () => {
          throw new Error("x");
        },
      }),
      { arn: null, source: "none", kind: null }
    );
    clearScannerPrincipalCache();
    assert.equal((await resolveScannerPrincipal({ env: {}, lookup: async () => "arn:aws:sts::111122223333:federated-user/x" })).arn, null);
  });
});

describe("suggestedDeploymentMode", () => {
  it("suggests SaaS for an IAM user even on ECS", () => {
    assert.equal(suggestedDeploymentMode({ arn: USER, source: "sts", kind: "user" }, { AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "/v2/x" }), "saas");
  });
  it("suggests SaaS when not on ECS/EC2", () => {
    assert.equal(suggestedDeploymentMode({ arn: ROLE, source: "sts", kind: "role" }, {}), "saas");
  });
  it("leaves the choice open for a role on ECS or EC2", () => {
    assert.equal(suggestedDeploymentMode({ arn: ROLE, source: "sts", kind: "role" }, { ECS_CONTAINER_METADATA_URI_V4: "http://169.254.170.2/v4" }), null);
    assert.equal(suggestedDeploymentMode({ arn: ROLE, source: "sts", kind: "role" }, {}, true), null);
  });
});

describe("detectEc2", () => {
  beforeEach(() => clearEc2ProbeCache());
  it("is true only when IMDSv2 answers ok, and is cached", async () => {
    let calls = 0;
    const f = (async () => ((calls += 1), new Response("", { status: 200 }))) as unknown as typeof fetch;
    assert.equal(await detectEc2(f, {}), true);
    assert.equal(await detectEc2(f, {}), true);
    assert.equal(calls, 1);
  });
  it("is false when the probe fails", async () => {
    const f = (async () => {
      throw new Error("timeout");
    }) as unknown as typeof fetch;
    assert.equal(await detectEc2(f, {}), false);
  });
});

describe("onboardingRegion", () => {
  it("uses the app's AWS_REGION while setup has the built-in default", () => {
    assert.equal(onboardingRegion(["us-east-1"], { AWS_REGION: "eu-west-2" }), "eu-west-2");
    assert.equal(onboardingRegion([], {}), "us-east-1");
  });
  it("uses the selected scan region once the admin picked regions", () => {
    assert.equal(onboardingRegion(["eu-west-1", "us-east-1"], { AWS_REGION: "eu-west-2" }), "eu-west-1");
    assert.equal(onboardingRegion(["us-east-1", "eu-west-1"], { AWS_REGION: "eu-west-2" }), "us-east-1");
  });
});
