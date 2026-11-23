/**
 * Read-only: CloudWatch log groups with no retention ("never expire").
 * Saving comes from stored GB at the verified Logs storage price
 * (src/lib/billing/service-prices.ts) and the share of data older than the
 * suggested retention, assuming steady ingestion since the group was created.
 * That assumption is why confidence is lower for young or small groups.
 */
import { logsApi, type LogGroupInfo as LogGroup, type LogsApi } from "../logs-api";
import type { Check, Finding } from "../types";
import { isAccessDenied } from "../aws-client";
import type { AwsCredentialProvider } from "../types";
import { servicePrices } from "@/lib/billing/service-prices";
import { daysBetween, guardedRun } from "./_helpers";

let logsApiFactory: (region: string, credentials?: AwsCredentialProvider) => LogsApi = logsApi;
/** Test hook: inject a fake Logs API. */
export function setLogsApiForTests(f: ((region: string, credentials?: AwsCredentialProvider) => LogsApi) | undefined) {
  logsApiFactory = f ?? logsApi;
}

export const LOG_RETENTION_CHECK_ID = "logs.never-expire-log-groups";
export const LOG_RETENTION_ACTIONS = ["logs:DescribeLogGroups", "logs:ListTagsForResource"] as const;
export const SUGGESTED_RETENTION_DAYS = 30;
const GIB = 1024 ** 3;
/** Tags are read for at most this many flagged groups per region (mapping to IaC uses them). */
const MAX_TAG_LOOKUPS = 100;

export function logRetentionEstimate(storedBytes: number, ageDays: number, region: string, retentionDays = SUGGESTED_RETENTION_DAYS) {
  const price = servicePrices(region)?.logsStoragePerGBMonth;
  const gb = storedBytes / GIB;
  const share = ageDays > retentionDays ? 1 - retentionDays / ageDays : 0;
  const confidence = ageDays >= 180 && gb >= 1 ? 0.75 : 0.55;
  return { price, gb, share, confidence, current: price === undefined ? null : Math.round(gb * price * 100) / 100 };
}

export function findingsForNeverExpireLogGroups(groups: LogGroup[], region: string, accountId: string, tags: Map<string, Record<string, string>> = new Map(), now = new Date()): Finding[] {
  const out: Finding[] = [];
  for (const g of groups) {
    if (!g.logGroupName || g.retentionInDays !== undefined || !g.storedBytes || !g.creationTime) continue;
    const age = daysBetween(new Date(g.creationTime), now);
    const e = logRetentionEstimate(g.storedBytes, age, region);
    if (e.share <= 0) continue; // nothing is older than the suggested retention yet
    const name = g.logGroupName;
    out.push({
      id: `logs-never-${name.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80)}`,
      title: `Log group never expires: ${name} (${e.gb.toFixed(1)} GB stored)`,
      severity: "low",
      pillar: "cost",
      resourceArn: `arn:aws:logs:${region}:${accountId}:log-group:${name}`,
      resourceType: "AWS::Logs::LogGroup",
      region,
      accountId,
      tags: tags.get(name) ?? {},
      status: "open",
      checkId: LOG_RETENTION_CHECK_ID,
      evidence: {
        summary: `Log group ${name} has no retention (never expire), stores ${e.gb.toFixed(2)} GB and is ${age} days old. With ${SUGGESTED_RETENTION_DAYS}-day retention, about ${Math.round(e.share * 100)}% of the stored data would be deleted, assuming steady ingestion.`,
        raw: {
          logGroupName: name,
          storedBytes: g.storedBytes,
          retentionInDays: null,
          logGroupClass: g.logGroupClass,
          CreatedAt: new Date(g.creationTime).toISOString(),
          ageDays: age,
          suggestedRetentionDays: SUGGESTED_RETENTION_DAYS,
        },
      },
      fixGuidance: `Set a retention period (for example ${SUGGESTED_RETENTION_DAYS} days). Deleted log events can't be recovered: confirm audit or compliance needs first and export to S3 if they need keeping.`,
      costHint: {
        monthlyCost: e.current,
        savingPercent: Math.round(e.share * 1_000_000) / 10_000,
        category: "storage",
        confidence: e.confidence,
        risk: "medium",
        effort: "minutes",
        lookbackDays: 0,
        basis:
          e.current === null
            ? `Saving unknown: no verified CloudWatch Logs storage price for ${region}.`
            : `${e.gb.toFixed(2)} GB stored × $${e.price}/GB-mo × ${Math.round(e.share * 100)}% older than ${SUGGESTED_RETENTION_DAYS} days (estimated as 1 − ${SUGGESTED_RETENTION_DAYS}/${age} days, steady ingestion assumed).`,
      },
    });
  }
  return out;
}

/** Demo log groups (fixture mode), built with the same estimate as live scans. */
export function demoLogRetentionFindings(region: string, accountId = "123456789012", now = new Date()): Finding[] {
  const day = 86_400_000;
  const groups: Record<string, LogGroup[]> = {
    "us-east-1": [
      { logGroupName: "/aws/lambda/orders-api", storedBytes: 820 * GIB, creationTime: now.getTime() - 410 * day },
      { logGroupName: "/acme/prod/audit", storedBytes: 64 * GIB, creationTime: now.getTime() - 900 * day },
      { logGroupName: "/aws/ecs/new-service", storedBytes: 0.4 * GIB, creationTime: now.getTime() - 45 * day },
    ],
    "eu-west-2": [{ logGroupName: "/acme/dev/app", storedBytes: 300 * GIB, creationTime: now.getTime() - 365 * day }],
  };
  const tags = new Map<string, Record<string, string>>([["/acme/dev/app", { "sightline:repo": "github.com/acme-corp/infra-live", Environment: "dev" }], ["/acme/prod/audit", { Environment: "prod" }]]);
  return findingsForNeverExpireLogGroups(groups[region] ?? [], region, accountId, tags, now);
}

export const logRetentionCheck: Check = {
  id: LOG_RETENTION_CHECK_ID,
  name: "Log groups without retention",
  pillar: "cost",
  scope: "regional",
  description: "CloudWatch log groups set to never expire, with the storage saving from a 30-day retention (read-only).",
  run(ctx) {
    if (ctx.useFixtures) return Promise.resolve(demoLogRetentionFindings(ctx.region, ctx.accountId ?? "123456789012"));
    return guardedRun(this, ctx, ["logs:DescribeLogGroups"], async (accountId) => {
      const logs = logsApiFactory(ctx.region, ctx.credentials);
      const groups: LogGroup[] = [];
      let token: string | undefined;
      let pages = 0;
      do {
        const page = await logs.describeLogGroups(token);
        groups.push(...page.logGroups);
        token = page.nextToken;
      } while (token && ++pages < 400);
      const flagged = findingsForNeverExpireLogGroups(groups, ctx.region, accountId);
      // Tags help map to IaC; a missing logs:ListTagsForResource permission only loses the tags.
      const tags = new Map<string, Record<string, string>>();
      for (const f of flagged.slice(0, MAX_TAG_LOOKUPS)) {
        try {
          tags.set(String((f.evidence as { raw: { logGroupName: string } }).raw.logGroupName), await logs.listTags(f.resourceArn!));
        } catch (err) {
          if (isAccessDenied(err)) break;
          throw err;
        }
      }
      return tags.size ? findingsForNeverExpireLogGroups(groups, ctx.region, accountId, tags) : flagged;
    });
  },
};
