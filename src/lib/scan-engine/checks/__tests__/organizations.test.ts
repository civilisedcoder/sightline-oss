// Classic-check totals: AI spend (which adds its own opportunities) is covered in src/lib/ai-spend/__tests__.
process.env.SIGHTLINE_AI_SOURCES = "off";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  ListAccountsCommand,
  ListAccountsForParentCommand,
  ListChildrenCommand,
} from "@aws-sdk/client-organizations";
import type { AssumeRoleCommand } from "@aws-sdk/client-sts";
import {
  GetCostAndUsageCommand,
  GetCostAndUsageWithResourcesCommand,
} from "@aws-sdk/client-cost-explorer";
import {
  InvalidAccountError,
  isActiveAccount,
  listActiveAccounts,
  listActiveAccountsInOus,
  parseAccountList,
  parseOuList,
  selectAccounts,
} from "@/lib/connect/organizations";
import {
  arnPartition,
  assumeMemberRole,
  memberRoleArn,
  redactSecret,
} from "@/lib/connect/assume-role";
import { fetchOrgBillingAttribution } from "@/lib/billing";
import {
  accountConcurrency,
  executeOrgScanPlan,
  MAX_PARALLEL_REGION_SCANS,
  perAccountRegionConcurrency,
  type AccountPlan,
} from "../../org-runner";
import { executeScanPlan, runScan } from "../../runner";
import { summariseByAccount } from "../../cost-opportunity";
import { organizationStatus } from "../../scan-status";
import { findingsToCsv, opportunitiesToCsv } from "@/lib/export/findings-export";
import type { AwsCredentialProvider, Check, Finding, ScanContext } from "../../types";
import type { CostOpportunity } from "../../cost-opportunity";

const A = "111111111111";
const B = "222222222222";
const C = "333333333333";
const D = "444444444444";

function acct(id: string, name: string, state = "ACTIVE") {
  return { Id: id, Name: name, State: state, Email: `${name}@example.com` };
}

function denied(message = "not authorized") {
  return Object.assign(new Error(`AccessDeniedException: ${message}`), {
    name: "AccessDeniedException",
  });
}

describe("account discovery (organizations:ListAccounts)", () => {
  it("follows NextToken across pages and keeps ACTIVE accounts only, sorted", async () => {
    const tokens: (string | undefined)[] = [];
    const client = {
      send: async (cmd: ListAccountsCommand) => {
        assert.ok(cmd instanceof ListAccountsCommand);
        tokens.push(cmd.input.NextToken);
        if (!cmd.input.NextToken) {
          return { Accounts: [acct(C, "c"), acct(A, "a", "SUSPENDED")], NextToken: "p2" };
        }
        if (cmd.input.NextToken === "p2") {
          return {
            Accounts: [acct(B, "b"), { Id: D, Name: "d", Status: "ACTIVE" }, acct("123", "bad-id")],
            NextToken: "p3",
          };
        }
        return { Accounts: [acct(A, "a-dup", "PENDING_CLOSURE")] };
      },
    };
    const accounts = await listActiveAccounts(client as never);
    assert.deepEqual(tokens, [undefined, "p2", "p3"]);
    assert.deepEqual(accounts, [
      { accountId: B, accountName: "b" },
      { accountId: C, accountName: "c" },
      { accountId: D, accountName: "d" },
    ]);
    // Emails are never carried into Sightline's model.
    assert.ok(accounts.every((a) => !("email" in a)));
  });

  it("prefers State over the deprecated Status", () => {
    assert.equal(isActiveAccount({ State: "SUSPENDED", Status: "ACTIVE" } as never), false);
    assert.equal(isActiveAccount({ Status: "ACTIVE" } as never), true);
  });

  it("walks nested OUs with ListChildren + ListAccountsForParent (paginated)", async () => {
    const calls: string[] = [];
    const client = {
      send: async (cmd: ListAccountsForParentCommand | ListChildrenCommand) => {
        if (cmd instanceof ListAccountsForParentCommand) {
          calls.push(`accounts:${cmd.input.ParentId}:${cmd.input.NextToken ?? ""}`);
          if (cmd.input.ParentId === "ou-root-aaaaaaaa") {
            return cmd.input.NextToken
              ? { Accounts: [acct(B, "b")] }
              : { Accounts: [acct(A, "a")], NextToken: "t" };
          }
          return { Accounts: [acct(C, "c"), acct(D, "d", "SUSPENDED")] };
        }
        calls.push(`children:${cmd.input.ParentId}`);
        assert.equal(cmd.input.ChildType, "ORGANIZATIONAL_UNIT");
        return cmd.input.ParentId === "ou-root-aaaaaaaa"
          ? { Children: [{ Id: "ou-root-bbbbbbbb", Type: "ORGANIZATIONAL_UNIT" }] }
          : { Children: [] };
      },
    };
    const accounts = await listActiveAccountsInOus(client as never, ["ou-root-aaaaaaaa"]);
    assert.deepEqual(accounts.map((a) => a.accountId), [A, B, C]);
    assert.ok(calls.includes("accounts:ou-root-aaaaaaaa:t"));
    assert.ok(calls.includes("children:ou-root-bbbbbbbb"));
  });

  it("validates account and OU ids", () => {
    assert.deepEqual(parseAccountList(`${A}, ${B} ${A}`), [A, B]);
    assert.equal(parseAccountList(""), undefined);
    assert.throws(() => parseAccountList(["12345"]), InvalidAccountError);
    assert.deepEqual(parseOuList("ou-ab12-cdef3456,r-ab12"), ["ou-ab12-cdef3456", "r-ab12"]);
    assert.throws(() => parseOuList("ou-nope"), InvalidAccountError);
  });
});

describe("account selection (include / exclude / explicit)", () => {
  const discovered = [A, B, C].map((accountId) => ({ accountId, accountName: `n${accountId[0]}` }));

  it("defaults to every discovered ACTIVE account", () => {
    assert.deepEqual(selectAccounts({ discovered }).accounts.map((a) => a.accountId), [A, B, C]);
  });

  it("applies include then exclude", () => {
    const sel = selectAccounts({ discovered, include: [C, A], exclude: [A] });
    assert.deepEqual(sel.accounts.map((a) => a.accountId), [C]);
    assert.deepEqual(sel.notFound, []);
  });

  it("explicit accounts win over include; unknown ids are reported, not scanned", () => {
    const sel = selectAccounts({ discovered, explicit: [B, D], include: [A] });
    assert.deepEqual(sel.accounts, [{ accountId: B, accountName: "n2" }]);
    assert.deepEqual(sel.notFound, [D]);
  });

  it("trusts explicit ids when discovery is unavailable", () => {
    const sel = selectAccounts({ explicit: [D, A], exclude: [A] });
    assert.deepEqual(sel.accounts, [{ accountId: D }]);
  });
});

describe("member role AssumeRole chaining", () => {
  it("builds member role ARNs (partition aware) and rejects bad input", () => {
    assert.equal(memberRoleArn(A, "SightlineReadOnly"), `arn:aws:iam::${A}:role/SightlineReadOnly`);
    assert.equal(arnPartition("arn:aws-us-gov:iam::1:role/x"), "aws-us-gov");
    assert.equal(
      memberRoleArn(A, "SightlineReadOnly", "aws-us-gov"),
      `arn:aws-us-gov:iam::${A}:role/SightlineReadOnly`
    );
    assert.throws(() => memberRoleArn("12", "x"));
    assert.throws(() => memberRoleArn(A, "bad/role"));
  });

  it("assumes the member role from the org session with the same ExternalId", async () => {
    const orgSession: AwsCredentialProvider = {
      accessKeyId: "ASIAORG",
      secretAccessKey: "org-secret",
      sessionToken: "org-token",
    };
    const seen: { credentials?: AwsCredentialProvider; input?: AssumeRoleCommand["input"] } = {};
    const res = await assumeMemberRole({
      roleArn: memberRoleArn(B, "SightlineReadOnly"),
      externalId: "ext-id-12345678",
      sourceCredentials: orgSession,
      region: "eu-west-1",
      stsFactory: ({ credentials }) => {
        seen.credentials = credentials;
        return {
          send: async (cmd: AssumeRoleCommand) => {
            seen.input = cmd.input;
            return {
              Credentials: {
                AccessKeyId: "ASIAMEMBER",
                SecretAccessKey: "member-secret",
                SessionToken: "member-token",
                Expiration: new Date("2030-01-01T00:00:00Z"),
              },
            };
          },
        } as never;
      },
    });
    assert.deepEqual(seen.credentials, orgSession, "chained from the org session, not ambient creds");
    assert.equal(seen.input?.RoleArn, `arn:aws:iam::${B}:role/SightlineReadOnly`);
    assert.equal(seen.input?.ExternalId, "ext-id-12345678");
    assert.equal(seen.input?.DurationSeconds, 3600, "role chaining caps sessions at 1h");
    assert.equal(res.accountId, B);
    assert.equal(res.credentials.accessKeyId, "ASIAMEMBER");
  });

  it("rejects short External IDs and masks secrets in messages", async () => {
    await assert.rejects(
      assumeMemberRole({ roleArn: memberRoleArn(A, "r"), externalId: "short", region: "us-east-1" }),
      /at least 8/
    );
    assert.equal(redactSecret("bad ExternalId super-secret-1234 here", "super-secret-1234"), "bad ExternalId ****1234 here");
  });
});

describe("concurrency settings", () => {
  const saved = process.env.SIGHTLINE_ACCOUNT_CONCURRENCY;
  after(() => {
    if (saved === undefined) delete process.env.SIGHTLINE_ACCOUNT_CONCURRENCY;
    else process.env.SIGHTLINE_ACCOUNT_CONCURRENCY = saved;
  });

  it("defaults to 3, honours SIGHTLINE_ACCOUNT_CONCURRENCY and clamps to 10", () => {
    delete process.env.SIGHTLINE_ACCOUNT_CONCURRENCY;
    assert.equal(accountConcurrency(), 3);
    process.env.SIGHTLINE_ACCOUNT_CONCURRENCY = "7";
    assert.equal(accountConcurrency(), 7);
    process.env.SIGHTLINE_ACCOUNT_CONCURRENCY = "50";
    assert.equal(accountConcurrency(), 10);
    assert.equal(accountConcurrency(0), 3);
    assert.equal(accountConcurrency(2), 2);
  });

  it("caps account × region parallelism", () => {
    assert.equal(perAccountRegionConcurrency(4, 3), 4);
    assert.equal(perAccountRegionConcurrency(10, 3), 4);
    assert.equal(perAccountRegionConcurrency(4, 10), 1);
    for (let a = 1; a <= 10; a++) {
      for (let r = 1; r <= 10; r++) {
        assert.ok(a * perAccountRegionConcurrency(r, a) <= Math.max(MAX_PARALLEL_REGION_SCANS, a));
      }
    }
  });
});

function testFinding(id: string, region: string, accountId: string, checkId: string): Finding {
  return {
    id,
    title: id,
    severity: "medium",
    pillar: "cost",
    region,
    accountId,
    evidence: "test",
    fixGuidance: "n/a",
    status: "open",
    checkId,
  };
}

describe("executeOrgScanPlan (multi-account orchestration)", () => {
  function makeChecks(stats: { regionalInFlight: number; regionalPeak: number; globalRuns: string[] }) {
    const globalCheck: Check = {
      id: "test.global",
      name: "Global",
      pillar: "security",
      description: "",
      scope: "global",
      async run(ctx: ScanContext) {
        stats.globalRuns.push(ctx.accountId!);
        return [testFinding("iam-thing", "global", ctx.accountId!, "test.global")];
      },
    };
    const regional: Check = {
      id: "test.regional",
      name: "Regional",
      pillar: "cost",
      description: "",
      scope: "regional",
      async run(ctx: ScanContext) {
        stats.regionalInFlight++;
        stats.regionalPeak = Math.max(stats.regionalPeak, stats.regionalInFlight);
        await new Promise((r) => setTimeout(r, 5));
        stats.regionalInFlight--;
        assert.equal(ctx.credentials?.accessKeyId, `KEY-${ctx.accountId}`);
        return [testFinding("same-id", ctx.region, ctx.accountId!, "test.regional")];
      },
    };
    return [globalCheck, regional];
  }

  it("isolates a failing account, bounds concurrency and runs global checks once per account", async () => {
    const stats = { regionalInFlight: 0, regionalPeak: 0, globalRuns: [] as string[] };
    let accountsInFlight = 0;
    let accountsPeak = 0;
    const accounts = ["111111111111", "222222222222", "333333333333", "444444444444", "555555555555", "666666666666"].map(
      (accountId, i) => ({ accountId, accountName: `acct-${i}` })
    );
    const externalId = "very-secret-external-id";
    const accConc = 2;
    const regionConc = perAccountRegionConcurrency(10, accConc);
    const out = await executeOrgScanPlan({
      accounts,
      accountConcurrency: accConc,
      regionConcurrency: regionConc,
      homeRegion: "eu-west-1",
      checks: makeChecks(stats),
      credentialMode: "saas-assume-role",
      redact: (m) => redactSecret(m, externalId),
      roleArnFor: (a) => memberRoleArn(a.accountId, "SightlineReadOnly"),
      assumeAccount: async (a) => {
        accountsInFlight++;
        accountsPeak = Math.max(accountsPeak, accountsInFlight);
        await new Promise((r) => setTimeout(r, 2));
        accountsInFlight--;
        if (a.accountId === "333333333333") {
          throw denied(`sts:AssumeRole with ExternalId ${externalId} on arn:aws:iam::333333333333:role/SightlineReadOnly`);
        }
        return {
          credentials: { accessKeyId: `KEY-${a.accountId}`, secretAccessKey: "s", sessionToken: "t" },
          roleArn: memberRoleArn(a.accountId, "SightlineReadOnly"),
        };
      },
      resolveRegions: async () => ({
        regions: ["eu-west-1", "us-east-1", "eu-central-1", "ap-south-1", "us-west-2", "sa-east-1"],
        source: "request",
      }),
      executePlan: (plan: AccountPlan) => executeScanPlan(plan),
    });

    assert.ok(accountsPeak <= accConc, `accounts peak ${accountsPeak}`);
    assert.ok(stats.regionalPeak <= MAX_PARALLEL_REGION_SCANS, `region scans peak ${stats.regionalPeak}`);
    assert.ok(stats.regionalPeak <= accConc * regionConc);
    assert.deepEqual([...stats.globalRuns].sort(), accounts.map((a) => a.accountId).filter((id) => id !== "333333333333"));

    assert.deepEqual(out.accounts.map((a) => a.accountId), accounts.map((a) => a.accountId), "input order kept");
    const failed = out.accounts.find((a) => a.accountId === "333333333333")!;
    assert.equal(failed.status, "failed");
    assert.equal(failed.roleArn, "arn:aws:iam::333333333333:role/SightlineReadOnly");
    assert.match(failed.errors[0].message, /AssumeRole/);
    assert.ok(!failed.errors[0].message.includes(externalId), "External ID redacted");
    assert.ok(failed.errors[0].message.includes("****l-id"));
    assert.ok(out.accounts.filter((a) => a.accountId !== "333333333333").every((a) => a.status === "succeeded"));
    assert.equal(organizationStatus(out.accounts), "partial");

    const accountErrors = out.findings.filter((f) => f.checkId === "sightline.account");
    assert.equal(accountErrors.length, 1);
    assert.equal(accountErrors[0].id, "account-error-333333333333");
    assert.equal(accountErrors[0].accountName, "acct-2");
    assert.ok(!JSON.stringify(out.findings).includes(externalId));

    // Every finding carries its account; ids are unique across accounts.
    const ids = out.findings.map((f) => f.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const f of out.findings) {
      const a = accounts.find((x) => x.accountId === f.accountId)!;
      assert.equal(f.accountName, a.accountName);
    }
    const ok = out.accounts.find((a) => a.accountId === "111111111111")!;
    assert.equal(ok.regionStatuses.length, 6);
    assert.ok(ok.regionStatuses.every((r) => r.accountId === "111111111111"));
    assert.equal(out.memberCredentials.size, 5);
    assert.equal(out.memberCredentials.has("333333333333"), false);
  });

  it("marks the scan failed only when every account fails", () => {
    assert.equal(organizationStatus([{ status: "failed" }, { status: "failed" }]), "failed");
    assert.equal(organizationStatus([{ status: "succeeded" }]), "succeeded");
    assert.equal(organizationStatus([]), "failed");
  });
});

function opp(accountId: string, saving: number, confidence = 0.9, accountName?: string): CostOpportunity {
  return {
    id: `opp-${accountId}-${saving}`,
    resource: { id: "r", type: "t", accountId, accountName, region: "eu-west-1", tags: {} },
    economics: {
      currentMonthlyCost: saving,
      estimatedMonthlySaving: saving,
      estimatedAnnualSaving: saving * 12,
      savingPercent: 100,
      currency: "GBP",
    },
    analysis: { category: "idle", confidence, risk: "low", effort: "minutes", lookbackDays: 0 },
    evidence: ["x"],
    recommendation: { summary: "s", reasoning: "r" },
    checkId: "ec2.unattached-ebs-volumes",
    status: "open",
  };
}

describe("byAccount cost summary", () => {
  it("sums per account, keeps zero-saving accounts and spend, sorted by saving", () => {
    const rows = summariseByAccount([opp(A, 10), opp(B, 30, 0.5), opp(A, 5.555, 0.9, "alpha")], {
      accounts: [{ accountId: A }, { accountId: B, accountName: "beta" }, { accountId: C, accountName: "gamma" }],
      spendByAccount: new Map([[A, 100.004], [C, 7]]),
    });
    assert.deepEqual(rows, [
      { accountId: B, accountName: "beta", opportunityCount: 1, potentialMonthlySaving: 30, highConfidenceMonthlySaving: 0 },
      { accountId: A, accountName: "alpha", opportunityCount: 2, potentialMonthlySaving: 15.56, highConfidenceMonthlySaving: 15.56, monthlySpend: 100 },
      { accountId: C, accountName: "gamma", opportunityCount: 0, potentialMonthlySaving: 0, highConfidenceMonthlySaving: 0, monthlySpend: 7 },
    ]);
  });
});

describe("org Cost Explorer (payer LINKED_ACCOUNT, per-account fallback)", () => {
  type Sent = { who: string; cmd: string; groupBy?: string; token?: string };

  function ceClient(who: string, sent: Sent[], behaviour: {
    linked?: Record<string, number>[] | Error;
    resources?: { id: string; amount: number }[] | Error;
    serviceTotal?: number | Error;
  }) {
    return {
      send: async (cmd: GetCostAndUsageCommand | GetCostAndUsageWithResourcesCommand) => {
        if (cmd instanceof GetCostAndUsageWithResourcesCommand) {
          sent.push({ who, cmd: "resources" });
          if (behaviour.resources instanceof Error) throw behaviour.resources;
          return {
            ResultsByTime: [
              {
                Groups: (behaviour.resources ?? []).map((r) => ({
                  Keys: [r.id],
                  Metrics: { UnblendedCost: { Amount: String(r.amount) } },
                })),
              },
            ],
          };
        }
        const groupBy = cmd.input.GroupBy?.[0]?.Key;
        sent.push({ who, cmd: "usage", groupBy, token: cmd.input.NextPageToken });
        if (groupBy === "LINKED_ACCOUNT") {
          if (behaviour.linked instanceof Error) throw behaviour.linked;
          const pages = behaviour.linked ?? [];
          const i = cmd.input.NextPageToken ? Number(cmd.input.NextPageToken) : 0;
          return {
            ResultsByTime: [
              {
                Groups: Object.entries(pages[i] ?? {}).map(([id, amount]) => ({
                  Keys: [id],
                  Metrics: { UnblendedCost: { Amount: String(amount) } },
                })),
              },
            ],
            NextPageToken: i + 1 < pages.length ? String(i + 1) : undefined,
          };
        }
        if (behaviour.serviceTotal instanceof Error) throw behaviour.serviceTotal;
        return { ResultsByTime: [{ Total: { UnblendedCost: { Amount: String(behaviour.serviceTotal ?? 0) } } }] };
      },
    };
  }

  const member = (id: string): AwsCredentialProvider => ({ accessKeyId: `KEY-${id}`, secretAccessKey: "s" });

  it("uses one payer query grouped by LINKED_ACCOUNT (paginated) when the payer sees the org", async () => {
    const sent: Sent[] = [];
    const res = await fetchOrgBillingAttribution({
      currency: "GBP",
      accountIds: [A, B, C],
      payerAccountId: "999999999999",
      memberCredentials: new Map([[A, member(A)], [B, member(B)]]),
      clientFor: (c) =>
        c
          ? ceClient(`member-${c.accessKeyId}`, sent, { serviceTotal: 1 })
          : ceClient("payer", sent, {
              linked: [{ [A]: 100, "999999999999": 5 }, { [B]: 50.5 }],
              resources: [{ id: "vol-0abc123", amount: 8 }],
            }),
    });
    assert.equal(res.billingSource, "payer-linked-account");
    assert.deepEqual([...res.spendByAccount.entries()].sort(), [[A, 100], [B, 50.5], [C, 0]]);
    assert.equal(res.monthlySpend, 150.5);
    assert.equal(res.byResourceId.get("vol-0abc123")?.monthlyCost, 8);
    assert.ok(sent.every((s) => s.who === "payer"), "no per-account fallback needed");
    assert.deepEqual(
      sent.filter((s) => s.groupBy === "LINKED_ACCOUNT").map((s) => s.token),
      [undefined, "1"]
    );
  });

  it("falls back to per-account queries when the payer query is denied", async () => {
    const sent: Sent[] = [];
    const res = await fetchOrgBillingAttribution({
      currency: "GBP",
      accountIds: [A, B, C],
      memberCredentials: new Map([[A, member(A)], [B, member(B)]]), // C: AssumeRole failed
      clientFor: (c) =>
        c
          ? ceClient(`member-${c.accessKeyId}`, sent, {
              serviceTotal: c.accessKeyId === `KEY-${A}` ? 42 : 7,
              resources: [{ id: `vol-0${c.accessKeyId === `KEY-${A}` ? "aaa" : "bbb"}`, amount: 3 }],
            })
          : ceClient("payer", sent, { linked: denied() }),
    });
    assert.equal(res.billingSource, "per-account");
    assert.deepEqual([...res.spendByAccount.entries()].sort(), [[A, 42], [B, 7]]);
    assert.equal(res.spendByAccount.has(C), false, "unknown spend is not invented");
    assert.equal(res.monthlySpend, 49);
    assert.ok(res.byResourceId.has("vol-0aaa") && res.byResourceId.has("vol-0bbb"));
    assert.match(res.warning ?? "", /LINKED_ACCOUNT\) denied/);
  });

  it("mixes payer and per-account data when the org role is not the payer", async () => {
    const sent: Sent[] = [];
    const res = await fetchOrgBillingAttribution({
      currency: "GBP",
      accountIds: [A, B],
      payerAccountId: A,
      memberCredentials: new Map([[B, member(B)]]),
      clientFor: (c) =>
        c ? ceClient("member", sent, { serviceTotal: 12 }) : ceClient("payer", sent, { linked: [{ [A]: 20 }] }),
    });
    assert.equal(res.billingSource, "mixed");
    assert.deepEqual([...res.spendByAccount.entries()].sort(), [[A, 20], [B, 12]]);
  });

  it("returns fixture spend per account in demo mode without calling AWS", async () => {
    const res = await fetchOrgBillingAttribution({
      currency: "GBP",
      accountIds: [A, B],
      memberCredentials: new Map(),
      forceFixtures: true,
      fixtureSpendByAccount: { [A]: 10, [B]: 2.5, [C]: 99 },
      clientFor: () => {
        throw new Error("must not call AWS");
      },
    });
    assert.equal(res.billingSource, "fixture");
    assert.equal(res.monthlySpend, 12.5);
  });
});

describe("organization fixture scan (no AWS credentials)", () => {
  const savedEnv: Record<string, string | undefined> = {};
  before(() => {
    for (const k of ["SIGHTLINE_SCAN_RUN_STORE", "SIGHTLINE_REGIONS", "SIGHTLINE_CURRENCY", "SIGHTLINE_ACCOUNT_CONCURRENCY"]) {
      savedEnv[k] = process.env[k];
    }
    process.env.SIGHTLINE_SCAN_RUN_STORE = "memory";
    delete process.env.SIGHTLINE_REGIONS;
    delete process.env.SIGHTLINE_ACCOUNT_CONCURRENCY;
    process.env.SIGHTLINE_CURRENCY = "GBP";
  });
  after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("scans 3 member accounts × 2 regions with one failing AssumeRole", async () => {
    const res = await runScan({ forceFixtures: true, scope: "organization" });
    assert.equal(res.scope, "organization");
    assert.equal(res.mode, "fixture");
    assert.deepEqual(res.regions, ["us-east-1", "us-west-2"]);
    const run = res.scanRun;
    assert.equal(run.scope, "organization");
    assert.equal(run.status, "partial");
    assert.equal(run.accounts!.length, 3);
    assert.equal(run.accountConcurrency, 3);
    assert.deepEqual(
      run.accounts!.map((a) => [a.accountName, a.status, a.regions.length]),
      [["acme-prod", "succeeded", 2], ["acme-staging", "succeeded", 2], ["acme-sandbox", "failed", 0]]
    );
    assert.deepEqual(
      [run.counts.accountsSucceeded, run.counts.accountsPartial, run.counts.accountsFailed],
      [2, 0, 1]
    );
    assert.equal(run.regionStatuses.length, 4, "account × region statuses");
    assert.ok(run.regionStatuses.every((r) => r.accountId));
    assert.ok(res.findings.some((f) => f.id === "account-error-456789012345"));
    assert.equal(run.organization?.memberRoleName, "SightlineReadOnly");
    assert.equal(run.organization?.billingSource, "fixture");

    // Every finding / opportunity carries account id + name.
    assert.ok(res.findings.every((f) => /^\d{12}$/.test(f.accountId) && f.accountName));
    assert.ok(res.opportunities.every((o) => o.resource.accountName));

    const s = res.costSummary!;
    assert.equal(s.currency, "GBP");
    assert.equal(s.potentialMonthlySaving, 141.53);
    assert.equal(s.highConfidenceMonthlySaving, 139.03);
    assert.equal(s.monthlySpend, 1749.15);
    assert.deepEqual(
      s.byAccount.map((a) => [a.accountName, a.potentialMonthlySaving, a.monthlySpend]),
      [["acme-prod", 92.93, 1240.3], ["acme-staging", 48.6, 412.75], ["acme-sandbox", 0, 96.1]]
    );
    const byAccountSum = s.byAccount.reduce((x, a) => x + a.potentialMonthlySaving, 0);
    assert.equal(Math.round(byAccountSum * 100), Math.round(s.potentialMonthlySaving * 100));
    const byRegionSum = s.byRegion.reduce((x, r) => x + r.potentialMonthlySaving, 0);
    assert.equal(Math.round(byRegionSum * 100), Math.round(s.potentialMonthlySaving * 100));
    const perAccountRun = run.accounts!.reduce((x, a) => x + a.potentialMonthlySaving, 0);
    assert.equal(Math.round(perAccountRun * 100), Math.round(s.potentialMonthlySaving * 100));
  });

  it("honours include / exclude, explicit accounts and region lists", async () => {
    const excl = await runScan({ forceFixtures: true, scope: "organization", excludeAccounts: "456789012345" });
    assert.equal(excl.scanRun.status, "succeeded");
    assert.deepEqual(excl.accounts?.map((a) => a.accountId), ["210987654321", "345678901234"]);

    const inc = await runScan({
      forceFixtures: true,
      scope: "organization",
      includeAccounts: ["345678901234"],
      regions: ["us-east-1"],
    });
    assert.deepEqual(inc.accounts?.map((a) => a.accountName), ["acme-staging"]);
    assert.ok(inc.opportunities.every((o) => o.resource.region === "us-east-1" && o.resource.accountId === "345678901234"));
    assert.equal(inc.costSummary!.potentialMonthlySaving, 44.95);

    const explicit = await runScan({ forceFixtures: true, scope: "organization", accounts: ["210987654321", "999999999999"] });
    assert.equal(explicit.scanRun.organization?.accountSource, "request");
    const missing = explicit.scanRun.accounts!.find((a) => a.accountId === "999999999999")!;
    assert.equal(missing.status, "failed");
    assert.match(missing.errors[0].message, /not an ACTIVE account/);
    assert.match(explicit.scanRun.organization?.warning ?? "", /999999999999/);

    await assert.rejects(runScan({ forceFixtures: true, scope: "organization", accounts: "12345" }), InvalidAccountError);
    await assert.rejects(runScan({ forceFixtures: true, scope: "organization", memberRoleName: "a/b" }), InvalidAccountError);
  });

  it("keeps single-account scans unchanged (scope=account, one account entry)", async () => {
    const res = await runScan({ forceFixtures: true });
    assert.equal(res.scope, "account");
    assert.equal(res.scanRun.scope, "account");
    assert.equal(res.scanRun.accounts!.length, 1);
    assert.equal(res.scanRun.organization, undefined);
    assert.ok(res.scanRun.regionStatuses.every((r) => r.accountId === undefined));
    assert.ok(res.findings.every((f) => f.accountName === undefined));
    assert.equal(res.costSummary!.byAccount.length, 1);
    assert.equal(res.costSummary!.byAccount[0].potentialMonthlySaving, res.costSummary!.potentialMonthlySaving);
  });

  it("exports include the account", async () => {
    const res = await runScan({ forceFixtures: true, scope: "organization" });
    const csv = findingsToCsv(res.findings);
    assert.match(csv.split("\n")[0], /,accountId,accountName,/);
    assert.ok(csv.includes(",210987654321,acme-prod,"));
    const oppCsv = opportunitiesToCsv(res.opportunities);
    assert.match(oppCsv.split("\n")[0], /^id,accountId,accountName,region,/);
    assert.ok(oppCsv.includes(",345678901234,acme-staging,"));
  });
});
