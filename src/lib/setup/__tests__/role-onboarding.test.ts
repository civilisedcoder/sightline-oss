import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { parseCfnYaml } from "../cfn-parse";
import { embeddedModule, EMBEDDED_FILE, LLM_EMBEDDED_FILE, LLM_TEMPLATE_FILE } from "../../../../scripts/generate-role-template";
import { cloudFormationCli, consoleSteps, launchStackUrl, prefilledTemplate, isValidTemplateUrl } from "../role-onboarding";
import { DEFAULT_ENABLE_BEDROCK, evalValue, rolePermissionPolicies, roleTrustPolicy, ROLE_TEMPLATE } from "../role-policies";
import { freshStores } from "@/lib/platform/__tests__/helpers";

const TEMPLATE = "deploy/customer-role/sightline-read-only-role.yaml";
const PRINCIPAL = "arn:aws:iam::111122223333:role/SightlineScanner";

type Json = Record<string, unknown>;

/** Independent evaluation of the template's Conditions/Fn::If from the parsed YAML. */
function resolveTemplatePolicies(opts: { bedrock: boolean; logsBucket: string; principal: string; externalId: string }) {
  const t = parseCfnYaml(readFileSync(path.join(process.cwd(), TEMPLATE), "utf8")) as Json;
  const role = (t.Resources as Record<string, { Properties: Json }>).SightlineReadOnlyRole!.Properties;
  const conditions: Record<string, boolean> = {
    Bedrock: opts.bedrock,
    EnableBedrockInvocationLogs: opts.logsBucket !== "",
  };
  const NOV = Symbol("novalue");
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk).filter((x) => x !== NOV);
    if (v && typeof v === "object") {
      const o = v as Json;
      if ("Ref" in o) {
        if (o.Ref === "AWS::NoValue") return NOV;
        if (o.Ref === "ScannerPrincipalArn") return opts.principal;
        if (o.Ref === "ExternalId") return opts.externalId;
        if (o.Ref === "BedrockInvocationLogBucket") return opts.logsBucket;
        if (o.Ref === "AWS::AccountId") return "<ACCOUNT_ID>";
        if (o.Ref === "AWS::Partition") return "aws";
        return o.Ref;
      }
      if ("Fn::If" in o) {
        const [c, a, b] = o["Fn::If"] as [string, unknown, unknown];
        return walk(conditions[c] ? a : b);
      }
      if ("Fn::Sub" in o) {
        return String(o["Fn::Sub"]).replace(/\$\{AWS::Partition\}/g, "aws").replace(/\$\{AWS::AccountId\}/g, "<ACCOUNT_ID>").replace(/\$\{BedrockInvocationLogBucket\}/g, opts.logsBucket);
      }
      const out: Json = {};
      for (const [k, x] of Object.entries(o)) {
        const e = walk(x);
        if (e !== NOV) out[k] = e;
      }
      return out;
    }
    return v;
  };
  return {
    trust: walk(role.AssumeRolePolicyDocument),
    policies: (walk(role.Policies) as { PolicyName: string; PolicyDocument: Json }[]).map((p) => ({ name: p.PolicyName, document: p.PolicyDocument })),
  };
}

describe("role onboarding: console steps match the CloudFormation template", () => {
  it("the embedded template and model are generated from the template file", () => {
    const src = readFileSync(path.join(process.cwd(), TEMPLATE), "utf8");
    assert.equal(readFileSync(path.join(process.cwd(), EMBEDDED_FILE), "utf8"), embeddedModule(src), "run npm run role-template");
  });

  for (const bedrock of [true, false]) {
    for (const logsBucket of ["", "my-bedrock-logs"]) {
      it(`console-steps policies equal the template policies (EnableBedrock=${bedrock}, logs bucket=${logsBucket || "none"})`, () => {
        const o = { scannerPrincipalArn: PRINCIPAL, externalId: "sl-0123", enableBedrock: bedrock, bedrockInvocationLogBucket: logsBucket };
        const want = resolveTemplatePolicies({ bedrock, logsBucket, principal: PRINCIPAL, externalId: "sl-0123" });
        assert.deepEqual(roleTrustPolicy(o), want.trust);
        assert.deepEqual(rolePermissionPolicies(o), want.policies);
      });
    }
  }

  it("defaults follow the template (EnableBedrock=true) and policies are read-only", () => {
    assert.equal(DEFAULT_ENABLE_BEDROCK, true);
    const policies = rolePermissionPolicies({ scannerPrincipalArn: PRINCIPAL, externalId: "sl-1" });
    assert.equal(policies.length, 1);
    const actions = JSON.stringify(policies).match(/"[a-z0-9-]+:[A-Za-z*]+"/g)!.map((a) => a.slice(1, -1)).filter((a) => a.includes(":"));
    for (const a of actions) if (a !== "budgets:ViewBudget") assert.match(a.split(":")[1]!, /^(List|Describe|Get)/, a);
    assert.ok(ROLE_TEMPLATE.outputs.includes("RoleArn"));
  });

  it("download template: only parameter defaults change, resources stay byte-identical", () => {
    const src = readFileSync(path.join(process.cwd(), TEMPLATE), "utf8");
    const out = prefilledTemplate({ scannerPrincipalArn: PRINCIPAL, externalId: "sl-abc", enableBedrock: false });
    const resources = (s: string) => s.slice(s.indexOf("\nResources:"));
    assert.equal(resources(out), resources(src));
    const parsed = parseCfnYaml(out) as { Parameters: Record<string, { Default?: unknown }> };
    assert.equal(parsed.Parameters.ExternalId!.Default, "sl-abc");
    assert.equal(parsed.Parameters.ScannerPrincipalArn!.Default, PRINCIPAL);
    assert.equal(parsed.Parameters.EnableBedrock!.Default, "false");
    assert.equal(parsed.Parameters.RoleName!.Default, "SightlineReadOnly");
    // Placeholder principal is not baked in.
    const ph = parseCfnYaml(prefilledTemplate({ scannerPrincipalArn: "arn:aws:iam::YOUR_SIGHTLINE_ACCOUNT:role/SightlineScanner", externalId: "" })) as { Parameters: Record<string, { Default?: unknown }> };
    assert.equal(ph.Parameters.ScannerPrincipalArn!.Default, undefined);
  });

  it("quick-create link: only public https S3 template URLs; prefilled params; stack sightline-read-only", () => {
    const url = "https://my-bucket.s3.eu-west-1.amazonaws.com/sightline-read-only-role.yaml";
    const link = launchStackUrl({ templateUrl: url, region: "eu-west-1", externalId: "sl-abc", scannerPrincipalArn: PRINCIPAL })!;
    assert.ok(link.startsWith("https://console.aws.amazon.com/cloudformation/home?region=eu-west-1#/stacks/quickcreate?"), link);
    assert.match(link, /stackName=sightline-read-only/);
    assert.match(link, /param_ExternalId=sl-abc/);
    assert.match(link, /param_ScannerPrincipalArn=arn%3Aaws%3Aiam%3A%3A111122223333%3Arole%2FSightlineScanner/);
    for (const bad of [undefined, "", "http://b.s3.amazonaws.com/t.yaml", "https://evil.example/t.yaml", "https://s3.amazonaws.com.evil.example/t", "https://user:pw@b.s3.amazonaws.com/t"]) {
      assert.equal(isValidTemplateUrl(bad), false, String(bad));
      assert.equal(launchStackUrl({ templateUrl: bad, region: "us-east-1" }), null);
    }
    assert.equal(isValidTemplateUrl("https://s3.amazonaws.com/bucket/t.yaml"), true);
  });

  it("CLI command has parameter overrides and CAPABILITY_NAMED_IAM, and prints RoleArn", () => {
    const cli = cloudFormationCli({ scannerPrincipalArn: PRINCIPAL, externalId: "sl-abc" });
    assert.match(cli, /aws cloudformation deploy/);
    assert.match(cli, /--stack-name sightline-read-only/);
    assert.match(cli, /--parameter-overrides 'ExternalId=sl-abc'/);
    assert.match(cli, /'ScannerPrincipalArn=arn:aws:iam::111122223333:role\/SightlineScanner'/);
    assert.match(cli, /--capabilities CAPABILITY_NAMED_IAM/);
    assert.match(cli, /OutputKey=='RoleArn'/);
  });

  it("console walkthrough is numbered and names the key console choices", () => {
    const steps = consoleSteps({ scannerPrincipalArn: PRINCIPAL, externalId: "sl-abc" });
    const text = JSON.stringify(steps);
    for (const s of ["Trusted entity type choose AWS account", "Another AWS account", "Require external ID", "SightlineReadOnly", "inline policy"]) assert.ok(text.includes(s), s);
    const ext = steps.flatMap((s) => s.values ?? []).find((v) => v.label === "External ID");
    assert.equal(ext?.value, "sl-abc");
    const acct = steps.flatMap((s) => s.values ?? []).find((v) => v.label === "Sightline scanner account ID");
    assert.equal(acct?.value, "111122223333");
  });

  it("evalValue resolves nested conditions", () => {
    assert.equal(evalValue({ "Fn::If": ["Bedrock", "a", "b"] }, { params: { EnableBedrock: "false" }, accountId: "1", partition: "aws" }), "b");
  });

  it("role-kit and template download are admin-only", async () => {
    freshStores();
    const { cookieFor, req } = await import("@/lib/platform/__tests__/helpers");
    const { GET: kit } = await import("@/app/api/setup/[module]/role-kit/route");
    const { GET: tpl } = await import("@/app/api/setup/[module]/role-template/route");
    const ctx = (m: string) => ({ params: Promise.resolve({ module: m }) });
    assert.equal((await kit(req("/api/setup/aws/role-kit"), ctx("aws"))).status, 401);
    assert.equal((await tpl(req("/api/setup/aws/role-template"), ctx("aws"))).status, 401);
    assert.equal((await kit(req("/api/setup/aws/role-kit", { cookie: await cookieFor("viewer") }), ctx("aws"))).status, 403);
    assert.equal((await tpl(req("/api/setup/aws/role-template", { cookie: await cookieFor("editor") }), ctx("aws"))).status, 403);
    const admin = await cookieFor("admin");
    const k = await kit(req("/api/setup/aws/role-kit", { cookie: admin }), ctx("aws"));
    assert.equal(k.status, 200);
    assert.equal(((await k.json()) as { externalId: string | null }).externalId, null, "no External ID generated yet");
    const d = await tpl(req("/api/setup/aws/role-template", { cookie: admin }), ctx("aws"));
    assert.equal(d.status, 200);
    assert.match(d.headers.get("content-disposition") ?? "", /sightline-read-only-role\.yaml/);
    assert.equal(d.headers.get("cache-control"), "no-store");
    // The LLM guide offers the same CloudFormation download for its dedicated Bedrock role.
    assert.equal((await tpl(req("/api/setup/llm/role-template"), ctx("llm"))).status, 401);
    assert.equal((await tpl(req("/api/setup/llm/role-template", { cookie: await cookieFor("editor") }), ctx("llm"))).status, 403);
    const l = await tpl(req("/api/setup/llm/role-template?logsBucket=bedrock-logs", { cookie: admin }), ctx("llm"));
    assert.equal(l.status, 200);
    assert.match(l.headers.get("content-disposition") ?? "", /sightline-bedrock-read-only-role\.yaml/);
    const lt = await l.text();
    assert.match(lt, /SightlineBedrockReadOnlyRole:/);
    assert.match(lt, /Default: 'bedrock-logs'/);
    assert.doesNotMatch(lt, /ec2:DescribeVolumes/);
    assert.equal((await tpl(req("/api/setup/k8s/role-template", { cookie: admin }), ctx("k8s"))).status, 404);
  });

  it("warns when the scanner principal is the account root user, and only then", async () => {
    const { scannerPrincipalWarning } = await import("@/lib/setup/role-onboarding");
    assert.match(scannerPrincipalWarning("root") ?? "", /root user can't assume roles/);
    assert.match(scannerPrincipalWarning("root") ?? "", /IAM role/);
    for (const k of ["role", "user", "other", null, undefined]) assert.equal(scannerPrincipalWarning(k), null);

    freshStores();
    const { cookieFor, req } = await import("@/lib/platform/__tests__/helpers");
    const { GET: kit } = await import("@/app/api/setup/[module]/role-kit/route");
    const ctx = { params: Promise.resolve({ module: "aws" }) };
    const admin = await cookieFor("admin");
    const saved = process.env.SIGHTLINE_SCANNER_PRINCIPAL_ARN;
    try {
      process.env.SIGHTLINE_SCANNER_PRINCIPAL_ARN = "arn:aws:iam::111122223333:root";
      const root = (await (await kit(req("/api/setup/aws/role-kit", { cookie: admin }), ctx)).json()) as { scannerPrincipalKind: string; scannerPrincipalConfigured: boolean };
      assert.equal(root.scannerPrincipalKind, "root");
      assert.equal(scannerPrincipalWarning(root.scannerPrincipalKind) !== null, true);
      process.env.SIGHTLINE_SCANNER_PRINCIPAL_ARN = "arn:aws:iam::111122223333:role/SightlineScanner";
      const role = (await (await kit(req("/api/setup/aws/role-kit", { cookie: admin }), ctx)).json()) as { scannerPrincipalKind: string };
      assert.equal(role.scannerPrincipalKind, "role");
      assert.equal(scannerPrincipalWarning(role.scannerPrincipalKind), null);
    } finally {
      if (saved === undefined) delete process.env.SIGHTLINE_SCANNER_PRINCIPAL_ARN;
      else process.env.SIGHTLINE_SCANNER_PRINCIPAL_ARN = saved;
    }
  });
});

describe("LLM setup: dedicated Bedrock role onboarding (CloudFormation / Terraform / console)", () => {
  const o = { scannerPrincipalArn: PRINCIPAL, externalId: "sl-abc" };

  it("the embedded Bedrock template is generated from deploy/llm-bedrock-role", () => {
    const src = readFileSync(path.join(process.cwd(), LLM_TEMPLATE_FILE), "utf8");
    assert.equal(
      readFileSync(path.join(process.cwd(), LLM_EMBEDDED_FILE), "utf8"),
      embeddedModule(src, LLM_TEMPLATE_FILE, "SightlineBedrockReadOnlyRole", "BEDROCK_ROLE_TEMPLATE_YAML", "BEDROCK_ROLE_MODEL"),
      "run npm run role-template"
    );
  });

  it("prefills the Bedrock template, keeping resources byte-identical", () => {
    const src = readFileSync(path.join(process.cwd(), LLM_TEMPLATE_FILE), "utf8");
    const out = prefilledTemplate(o, "llm");
    assert.match(out, /Default: 'sl-abc'/);
    assert.match(out, new RegExp(`Default: '${PRINCIPAL.replace(/\//g, "/")}'`));
    assert.equal(out.slice(out.indexOf("\nResources:")), src.slice(src.indexOf("\nResources:")));
    // The AWS template is unchanged by the module switch.
    assert.equal(prefilledTemplate(o), prefilledTemplate(o, "aws"));
    assert.match(prefilledTemplate(o), /SightlineReadOnlyRole:/);
  });

  it("console-step policies match the Bedrock template and grant no EC2/IAM/S3 reads", () => {
    const t = parseCfnYaml(readFileSync(path.join(process.cwd(), LLM_TEMPLATE_FILE), "utf8")) as Json;
    const role = (t.Resources as Record<string, { Properties: Json }>).SightlineBedrockReadOnlyRole!.Properties;
    const policies = rolePermissionPolicies(o, "llm");
    const fromTemplate = (role.Policies as Json[]).filter((p) => "PolicyName" in p);
    assert.equal(policies.length, fromTemplate.length);
    assert.deepEqual(policies[0]!.document, fromTemplate[0]!.PolicyDocument);
    assert.deepEqual(roleTrustPolicy(o, "llm"), role.AssumeRolePolicyDocument && {
      ...(role.AssumeRolePolicyDocument as Json),
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: PRINCIPAL },
          Action: "sts:AssumeRole",
          Condition: { StringEquals: { "sts:ExternalId": "sl-abc" } },
        },
      ],
    });
    const actions = JSON.stringify(policies);
    for (const a of ["ec2:", "iam:", "s3:", "bedrock:InvokeModel"]) assert.ok(!actions.includes(a), a);
    const withLogs = rolePermissionPolicies({ ...o, bedrockInvocationLogBucket: "logs" }, "llm");
    assert.equal(withLogs.length, 2);
    assert.equal(withLogs[1]!.name, "SightlineBedrockInvocationLogsRead");
  });

  it("CLI, stack name and console steps use the Bedrock role", () => {
    const cli = cloudFormationCli({ ...o, region: "eu-west-1", module: "llm" });
    assert.match(cli, /--stack-name sightline-bedrock-read-only/);
    assert.match(cli, /--template-file sightline-bedrock-read-only-role\.yaml/);
    assert.doesNotMatch(cli, /EnableBedrock=/);
    // One parameter per line, so the block stays readable without sideways scrolling.
    assert.match(cli, /--parameter-overrides 'ExternalId=sl-abc' [^'']*\n +'ScannerPrincipalArn=/);
    const steps = JSON.stringify(consoleSteps(o, "llm"));
    assert.ok(steps.includes("SightlineBedrockReadOnly"));
    assert.ok(!steps.includes("SightlineReadOnly "));
    const url = launchStackUrl({ templateUrl: "https://example-bucket.s3.amazonaws.com/bedrock.yaml", region: "us-east-1", externalId: "sl-abc", module: "llm", enableBedrock: false });
    assert.match(url ?? "", /stackName=sightline-bedrock-read-only/);
    assert.doesNotMatch(url ?? "", /EnableBedrock/);
  });
});
