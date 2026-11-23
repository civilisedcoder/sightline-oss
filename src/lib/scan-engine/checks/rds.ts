/**
 * Read-only RDS cost checks. Deterministic; savings only from verified prices
 * (src/lib/billing/service-prices.ts), otherwise reported as unknown.
 */
import { RDSClient, DescribeDBInstancesCommand, DescribeDBSnapshotsCommand, type DBInstance, type DBSnapshot } from "@aws-sdk/client-rds";
import { CloudWatchClient } from "@aws-sdk/client-cloudwatch";
import type { Check, Finding, ScanContext } from "../types";
import { clientOpts, IDLE_LOOKBACK_DAYS, lookbackWindow } from "../aws-client";
import { getMetricAggregates } from "../cloudwatch-batch";
import { servicePrices } from "@/lib/billing/service-prices";
import { OLD_SNAPSHOT_AGE_DAYS } from "./unattached-ebs-volumes";
import { daysBetween, guardedRun, isNonProd, previousGenFamily, tagListToRecord } from "./_helpers";
import { awsConfig } from "@/lib/aws/endpoint";

export const RDS_IDLE_CHECK_ID = "rds.idle-instances";
export const RDS_STOPPED_CHECK_ID = "rds.stopped-instances";
export const RDS_OLD_SNAPSHOTS_CHECK_ID = "rds.old-manual-snapshots";
export const RDS_PREV_GEN_CHECK_ID = "rds.previous-generation-classes";
export const RDS_GP2_CHECK_ID = "rds.gp2-storage";
export const RDS_MULTI_AZ_NONPROD_CHECK_ID = "rds.multi-az-non-prod";

export const RDS_INSTANCE_ACTIONS = ["rds:DescribeDBInstances"] as const;
export const RDS_IDLE_ACTIONS = ["rds:DescribeDBInstances", "cloudwatch:GetMetricData"] as const;
export const RDS_SNAPSHOT_ACTIONS = ["rds:DescribeDBSnapshots"] as const;

function instArn(db: DBInstance, region: string, accountId: string): string {
  return db.DBInstanceArn ?? `arn:aws:rds:${region}:${accountId}:db:${db.DBInstanceIdentifier}`;
}

function base(db: DBInstance, region: string, accountId: string, checkId: string) {
  return {
    pillar: "cost" as const,
    resourceArn: instArn(db, region, accountId),
    resourceType: "AWS::RDS::DBInstance",
    region,
    accountId,
    status: "open" as const,
    checkId,
    tags: tagListToRecord(db.TagList),
  };
}

function rawInstance(db: DBInstance) {
  return {
    DBInstanceIdentifier: db.DBInstanceIdentifier,
    DBInstanceClass: db.DBInstanceClass,
    Engine: db.Engine,
    DBInstanceStatus: db.DBInstanceStatus,
    AllocatedStorage: db.AllocatedStorage,
    StorageType: db.StorageType,
    MultiAZ: db.MultiAZ,
    InstanceCreateTime: db.InstanceCreateTime?.toISOString?.(),
  };
}

/** Monthly storage cost of an instance at list price, or null when the region / storage type isn't tabled. */
export function rdsStorageMonthly(db: DBInstance, region: string): number | null {
  const p = servicePrices(region);
  const type = db.StorageType as "gp2" | "gp3" | undefined;
  if (!p || !db.AllocatedStorage || (type !== "gp2" && type !== "gp3")) return null;
  const rate = db.MultiAZ ? p.rdsMultiAzStoragePerGBMonth[type] : p.rdsStoragePerGBMonth[type];
  return Math.round(db.AllocatedStorage * rate * 100) / 100;
}

// Aurora instances have cluster-level storage and different semantics; skip them.
const isAurora = (db: DBInstance) => (db.Engine ?? "").startsWith("aurora");

export function findingsForStoppedInstances(dbs: DBInstance[], region: string, accountId: string): Finding[] {
  return dbs
    .filter((db) => db.DBInstanceStatus === "stopped" && !isAurora(db))
    .map((db) => {
      const storage = rdsStorageMonthly(db, region);
      const id = db.DBInstanceIdentifier!;
      return {
        ...base(db, region, accountId, RDS_STOPPED_CHECK_ID),
        id: `rds-stopped-${id}`,
        title: `Stopped RDS instance still billed for storage: ${id}`,
        severity: "medium" as const,
        evidence: {
          summary: `RDS instance ${id} (${db.DBInstanceClass}, ${db.AllocatedStorage ?? "?"} GiB ${db.StorageType ?? ""}) is stopped. Stopped instances are still billed for provisioned storage and backups, and AWS starts them again automatically after 7 days.`,
          raw: rawInstance(db),
        },
        fixGuidance:
          "If the database is no longer needed, take a final snapshot and delete it (a snapshot is billed at the lower backup rate). If it is needed, remember it auto-starts after 7 days. Sightline does not change resources.",
        costHint: {
          monthlyCost: storage,
          savingPercent: 100,
          category: "idle" as const,
          confidence: 0.8,
          risk: "medium" as const,
          effort: "hours" as const,
          lookbackDays: 0,
          basis:
            storage === null
              ? "Saving unknown: no verified RDS storage price for this region or storage type."
              : `Provisioned storage ${db.AllocatedStorage} GiB × verified ${region} ${db.StorageType}${db.MultiAZ ? " Multi-AZ" : ""} list price. Excludes any final-snapshot cost.`,
        },
      };
    });
}

export function findingsForPreviousGenClasses(dbs: DBInstance[], region: string, accountId: string): Finding[] {
  return dbs
    .filter((db) => db.DBInstanceStatus !== "deleting" && previousGenFamily(db.DBInstanceClass))
    .map((db) => {
      const id = db.DBInstanceIdentifier!;
      const fam = previousGenFamily(db.DBInstanceClass)!;
      return {
        ...base(db, region, accountId, RDS_PREV_GEN_CHECK_ID),
        id: `rds-prevgen-${id}`,
        title: `RDS instance on previous-generation class: ${id} (${db.DBInstanceClass})`,
        severity: "low" as const,
        evidence: {
          summary: `RDS instance ${id} uses ${db.DBInstanceClass} (previous-generation ${fam} family). Current-generation classes (e.g. m7g/r7g/t4g) usually cost the same or less for better performance.`,
          raw: rawInstance(db),
        },
        fixGuidance: "Plan a modify to a current-generation class in a maintenance window after checking engine-version support.",
        costHint: {
          monthlyCost: null,
          savingPercent: 0,
          category: "rightsize" as const,
          confidence: 0.6,
          risk: "low" as const,
          effort: "hours" as const,
          lookbackDays: 0,
          basis: "Saving unknown: RDS instance-hour prices are not in Sightline's verified price table.",
        },
      };
    });
}

export function findingsForGp2Storage(dbs: DBInstance[], region: string, accountId: string): Finding[] {
  return dbs
    .filter((db) => db.StorageType === "gp2" && !isAurora(db) && db.DBInstanceStatus !== "deleting")
    .map((db) => {
      const id = db.DBInstanceIdentifier!;
      const p = servicePrices(region);
      const diff = p ? (db.MultiAZ ? p.rdsMultiAzStoragePerGBMonth.gp2 - p.rdsMultiAzStoragePerGBMonth.gp3 : p.rdsStoragePerGBMonth.gp2 - p.rdsStoragePerGBMonth.gp3) : null;
      const gib = db.AllocatedStorage ?? 0;
      return {
        ...base(db, region, accountId, RDS_GP2_CHECK_ID),
        id: `rds-gp2-${id}`,
        title: `RDS instance on gp2 storage: ${id} (${gib} GiB)`,
        severity: "low" as const,
        evidence: {
          summary: `RDS instance ${id} uses gp2 storage (${gib} GiB). gp3 includes a 3,000 IOPS / 125 MiB/s baseline regardless of size; gp2 IOPS scale with size (3 IOPS/GiB).`,
          raw: rawInstance(db),
        },
        fixGuidance: "Modify the storage type to gp3 (online, no downtime for most engines). Check the baseline meets your IOPS needs.",
        costHint: {
          monthlyCost: diff === null ? null : Math.round(gib * diff * 100) / 100,
          savingPercent: 100,
          category: "storage" as const,
          confidence: 0.7,
          risk: "low" as const,
          effort: "minutes" as const,
          lookbackDays: 0,
          basis:
            diff === null
              ? "Saving unknown: no verified RDS storage price for this region."
              : `gp2 vs gp3 storage list price difference in ${region} × ${gib} GiB (RDS gp3 is priced the same as gp2 in this region, so the gain is baseline performance, not cost).`,
        },
      };
    });
}

export function findingsForMultiAzNonProd(dbs: DBInstance[], region: string, accountId: string): Finding[] {
  return dbs
    .filter((db) => db.MultiAZ && db.DBInstanceStatus !== "deleting" && isNonProd(tagListToRecord(db.TagList)))
    .map((db) => {
      const id = db.DBInstanceIdentifier!;
      return {
        ...base(db, region, accountId, RDS_MULTI_AZ_NONPROD_CHECK_ID),
        id: `rds-maz-nonprod-${id}`,
        title: `Multi-AZ on a non-production RDS instance: ${id}`,
        severity: "low" as const,
        evidence: {
          summary: `RDS instance ${id} is Multi-AZ but tagged as non-production. Multi-AZ roughly doubles the instance and storage charge.`,
          raw: { ...rawInstance(db), tags: tagListToRecord(db.TagList) },
        },
        fixGuidance: "If this environment doesn't need automatic failover, modify it to Single-AZ.",
        costHint: {
          monthlyCost: null,
          savingPercent: 50,
          category: "architecture" as const,
          confidence: 0.7,
          risk: "low" as const,
          effort: "minutes" as const,
          lookbackDays: 0,
          basis: "Saving unknown: Multi-AZ about doubles the instance charge, but RDS instance-hour prices are not in the verified price table.",
        },
      };
    });
}

/** Idle = available, older than the lookback, and DatabaseConnections max is 0 over it (with datapoints present). */
export function findingsForIdleInstances(
  dbs: DBInstance[],
  maxConnections: Map<string, { max?: number; count: number }>,
  region: string,
  accountId: string,
  start: Date,
  lookbackDays = IDLE_LOOKBACK_DAYS
): Finding[] {
  return dbs
    .filter((db) => db.DBInstanceStatus === "available" && db.InstanceCreateTime && db.InstanceCreateTime.getTime() <= start.getTime())
    .filter((db) => {
      const m = maxConnections.get(db.DBInstanceIdentifier!);
      return m !== undefined && m.count > 0 && (m.max ?? 0) === 0;
    })
    .map((db) => {
      const id = db.DBInstanceIdentifier!;
      return {
        ...base(db, region, accountId, RDS_IDLE_CHECK_ID),
        id: `rds-idle-${id}`,
        title: `Idle RDS instance (no connections in ${lookbackDays} days): ${id}`,
        severity: "medium" as const,
        evidence: {
          summary: `RDS instance ${id} (${db.DBInstanceClass}) had a maximum of 0 DatabaseConnections over the last ${lookbackDays} days (CloudWatch AWS/RDS).`,
          raw: { ...rawInstance(db), lookbackDays, maxDatabaseConnections: 0 },
        },
        fixGuidance: "Confirm nothing connects to it (batch jobs, DR). If unused, snapshot and delete it, or stop it temporarily.",
        costHint: {
          monthlyCost: null,
          savingPercent: 100,
          category: "idle" as const,
          confidence: 0.85,
          risk: "medium" as const,
          effort: "hours" as const,
          lookbackDays,
          basis: "Saving unknown: RDS instance-hour prices are not in the verified price table (storage alone is listed in the evidence).",
        },
      };
    });
}

export function findingsForOldManualSnapshots(snaps: DBSnapshot[], region: string, accountId: string, now = new Date(), ageDays = OLD_SNAPSHOT_AGE_DAYS): Finding[] {
  const p = servicePrices(region);
  return snaps
    .filter((s) => s.SnapshotType === "manual" && s.SnapshotCreateTime && daysBetween(s.SnapshotCreateTime, now) >= ageDays)
    .map((s) => {
      const id = s.DBSnapshotIdentifier!;
      const age = daysBetween(s.SnapshotCreateTime!, now);
      const upper = p && s.AllocatedStorage ? Math.round(s.AllocatedStorage * p.rdsSnapshotPerGBMonth * 100) / 100 : undefined;
      return {
        id: `rds-oldsnap-${id}`,
        title: `Manual RDS snapshot older than ${ageDays} days: ${id}`,
        severity: "low" as const,
        pillar: "cost" as const,
        resourceArn: s.DBSnapshotArn ?? `arn:aws:rds:${region}:${accountId}:snapshot:${id}`,
        resourceType: "AWS::RDS::DBSnapshot",
        region,
        accountId,
        status: "open" as const,
        checkId: RDS_OLD_SNAPSHOTS_CHECK_ID,
        tags: tagListToRecord(s.TagList),
        evidence: {
          summary: `Manual snapshot ${id} of ${s.DBInstanceIdentifier ?? "?"} is ${age} days old. Manual snapshots are kept (and billed) until deleted.${upper !== undefined ? ` Upper bound if fully billed: ${s.AllocatedStorage} GiB × $${p!.rdsSnapshotPerGBMonth}/GB-month = $${upper}/month.` : ""}`,
          raw: { DBSnapshotIdentifier: id, DBInstanceIdentifier: s.DBInstanceIdentifier, AllocatedStorage: s.AllocatedStorage, SnapshotCreateTime: s.SnapshotCreateTime!.toISOString(), ageDays: age },
        },
        fixGuidance: "Check retention requirements; delete snapshots you no longer need. Sightline does not delete resources.",
        costHint: {
          monthlyCost: null,
          savingPercent: 100,
          category: "storage" as const,
          confidence: 0.5,
          risk: "medium" as const,
          effort: "minutes" as const,
          lookbackDays: ageDays,
          basis: "Saving unknown: billed snapshot size isn't exposed by the API (only the allocated-storage upper bound in the evidence).",
        },
      };
    });
}

async function listInstances(region: string, ctx: ScanContext): Promise<DBInstance[]> {
  const rds = new RDSClient(awsConfig(clientOpts(region, ctx.credentials)));
  const out: DBInstance[] = [];
  let marker: string | undefined;
  do {
    const page = await rds.send(new DescribeDBInstancesCommand({ Marker: marker }));
    out.push(...(page.DBInstances ?? []));
    marker = page.Marker;
  } while (marker);
  return out;
}

function instanceCheck(id: string, name: string, description: string, fn: (dbs: DBInstance[], region: string, accountId: string) => Finding[]): Check {
  return {
    id,
    name,
    pillar: "cost",
    scope: "regional",
    description,
    run(ctx) {
      return guardedRun(this, ctx, RDS_INSTANCE_ACTIONS, async (accountId) => fn(await listInstances(ctx.region, ctx), ctx.region, accountId));
    },
  };
}

export const rdsStoppedInstancesCheck = instanceCheck(RDS_STOPPED_CHECK_ID, "Stopped RDS instances", "Stopped RDS instances still billed for storage (they auto-start after 7 days).", findingsForStoppedInstances);
export const rdsPreviousGenCheck = instanceCheck(RDS_PREV_GEN_CHECK_ID, "RDS previous-generation classes", "RDS instances on previous-generation instance classes.", findingsForPreviousGenClasses);
export const rdsGp2StorageCheck = instanceCheck(RDS_GP2_CHECK_ID, "RDS gp2 storage", "RDS instances on gp2 storage that could move to gp3.", findingsForGp2Storage);
export const rdsMultiAzNonProdCheck = instanceCheck(RDS_MULTI_AZ_NONPROD_CHECK_ID, "Multi-AZ on non-prod RDS", "Multi-AZ RDS instances tagged as non-production.", findingsForMultiAzNonProd);

export const rdsIdleInstancesCheck: Check = {
  id: RDS_IDLE_CHECK_ID,
  name: "Idle RDS instances",
  pillar: "cost",
  scope: "regional",
  description: "RDS instances with zero DatabaseConnections over a 14-day lookback (CloudWatch, read-only).",
  run(ctx) {
    return guardedRun(this, ctx, RDS_IDLE_ACTIONS, async (accountId) => {
      const { start, end } = lookbackWindow(IDLE_LOOKBACK_DAYS);
      const dbs = (await listInstances(ctx.region, ctx)).filter(
        (d) => d.DBInstanceStatus === "available" && d.InstanceCreateTime && d.InstanceCreateTime.getTime() <= start.getTime()
      );
      if (dbs.length === 0) return [];
      const cw = new CloudWatchClient(awsConfig(clientOpts(ctx.region, ctx.credentials)));
      const agg = await getMetricAggregates(
        cw,
        dbs.map((d) => ({
          key: d.DBInstanceIdentifier!,
          namespace: "AWS/RDS",
          metricName: "DatabaseConnections",
          dimensions: [{ Name: "DBInstanceIdentifier", Value: d.DBInstanceIdentifier! }],
          period: 86400,
          stat: "Maximum" as const,
        })),
        start,
        end
      );
      return findingsForIdleInstances(dbs, agg, ctx.region, accountId, start);
    });
  },
};

export const rdsOldManualSnapshotsCheck: Check = {
  id: RDS_OLD_SNAPSHOTS_CHECK_ID,
  name: "Old manual RDS snapshots",
  pillar: "cost",
  scope: "regional",
  description: `Manual RDS snapshots older than ${OLD_SNAPSHOT_AGE_DAYS} days.`,
  run(ctx) {
    return guardedRun(this, ctx, RDS_SNAPSHOT_ACTIONS, async (accountId) => {
      const rds = new RDSClient(awsConfig(clientOpts(ctx.region, ctx.credentials)));
      const snaps: DBSnapshot[] = [];
      let marker: string | undefined;
      do {
        const page = await rds.send(new DescribeDBSnapshotsCommand({ SnapshotType: "manual", Marker: marker }));
        snaps.push(...(page.DBSnapshots ?? []));
        marker = page.Marker;
      } while (marker);
      return findingsForOldManualSnapshots(snaps, ctx.region, accountId);
    });
  },
};

export const RDS_CHECKS: Check[] = [
  rdsIdleInstancesCheck,
  rdsStoppedInstancesCheck,
  rdsOldManualSnapshotsCheck,
  rdsPreviousGenCheck,
  rdsGp2StorageCheck,
  rdsMultiAzNonProdCheck,
];
