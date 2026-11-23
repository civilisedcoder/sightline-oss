/**
 * Anomaly scan: one cost query for the grouped series, the deterministic
 * detector, a second query per top anomaly for drivers, plus AWS Cost Anomaly
 * Detection results when readable. Never fails on the AWS half.
 */
import { CostQueryError, type CostDimension, type CostQuery, type CostQueryResult } from "@/lib/cost-data/types";
import { isCostDimension } from "@/lib/cost-data/types";
import { TAG_KEY_RE } from "@/lib/cost-data/validate";
import { DEFAULT_DETECTOR, detectAnomalies, driverDimensionFor, explain, explainDrivers, type CostAnomaly, type DetectorOptions } from "./detector";

export interface AnomalyRequest {
  groupBy: CostDimension;
  tagKey?: string;
  /** Days of history to check (anomalies reported in the most recent ones). */
  recentDays: number;
  options: DetectorOptions;
  end: string;
}

export interface AnomalyResult {
  source: CostQueryResult["source"];
  currency: string;
  window: { start: string; end: string };
  options: DetectorOptions;
  sightline: CostAnomaly[];
  aws: CostAnomaly[];
  awsStatus: "ok" | "unavailable" | "skipped";
  warnings: string[];
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);

export function parseAnomalyRequest(p: URLSearchParams, now = new Date()): AnomalyRequest {
  const groupBy = p.get("groupBy") ?? "service";
  if (!isCostDimension(groupBy) || groupBy === "vtag") throw new CostQueryError("groupBy is not a supported dimension");
  const tagKey = p.get("tagKey")?.trim() || undefined;
  if (tagKey && !TAG_KEY_RE.test(tagKey)) throw new CostQueryError("tagKey is not a valid AWS tag key");
  if (groupBy === "tag" && !tagKey) throw new CostQueryError("tagKey is required to group by tag");
  const num = (k: string, def: number, min: number, max: number) => {
    const raw = p.get(k);
    if (raw === null || raw === "") return def;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) throw new CostQueryError(`${k} must be between ${min} and ${max}`);
    return n;
  };
  const options: DetectorOptions = {
    baselineDays: Math.round(num("baselineDays", DEFAULT_DETECTOR.baselineDays, 7, 60)),
    zThreshold: num("z", DEFAULT_DETECTOR.zThreshold, 1, 10),
    pctThreshold: num("pct", DEFAULT_DETECTOR.pctThreshold * 100, 5, 1000) / 100,
    minImpact: num("minImpact", DEFAULT_DETECTOR.minImpact, 0, 1_000_000),
    recentDays: Math.round(num("days", DEFAULT_DETECTOR.recentDays, 1, 90)),
    seasonality: ((): DetectorOptions["seasonality"] => {
      const v = p.get("seasonality") ?? "auto";
      if (v !== "auto" && v !== "weekly" && v !== "none") throw new CostQueryError("seasonality must be auto, weekly or none");
      return v;
    })(),
  };
  const end = day(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return { groupBy, tagKey, recentDays: options.recentDays, options, end };
}

export async function runAnomalyScan(
  req: AnomalyRequest,
  deps: { query: (q: CostQuery) => Promise<CostQueryResult>; awsAnomalies?: (start: string, end: string) => Promise<CostAnomaly[]>; hasCur: boolean; maxDriverQueries?: number }
): Promise<AnomalyResult> {
  const start = day(Date.parse(`${req.end}T00:00:00Z`) - (req.options.baselineDays + req.recentDays) * 86_400_000);
  const base: CostQuery = { start, end: req.end, groupBy: req.groupBy, tagKey: req.tagKey, filters: {}, metric: "unblended", limit: 50 };
  const series = await deps.query(base);
  const warnings = [...series.warnings];
  const found = detectAnomalies(series.rows.filter((r) => r.group !== "Other"), series.dates, { dimension: req.groupBy, currency: series.currency }, req.options);

  const driverDim = driverDimensionFor(req.groupBy, series.source === "cur" || deps.hasCur);
  const top = found.slice(0, deps.maxDriverQueries ?? 5);
  for (const a of top) {
    try {
      const filterDim: CostDimension = req.groupBy;
      const sub = await deps.query({
        ...base,
        groupBy: driverDim,
        filters: { [filterDim]: [a.group] },
        limit: 20,
      });
      a.drivers = explainDrivers(sub.rows, sub.dates, a.date, req.options.baselineDays);
      a.driverDimension = driverDim.replace("_", " ");
      a.explanation = explain(a, req.options.baselineDays);
    } catch (err) {
      if (!(err instanceof CostQueryError)) warnings.push(`Driver breakdown failed for ${a.group}.`);
    }
  }

  let aws: CostAnomaly[] = [];
  let awsStatus: AnomalyResult["awsStatus"] = "skipped";
  if (deps.awsAnomalies) {
    try {
      aws = await deps.awsAnomalies(start, req.end);
      awsStatus = "ok";
    } catch {
      awsStatus = "unavailable";
      warnings.push("AWS Cost Anomaly Detection results are unavailable (no monitor, or ce:GetAnomalies is not granted).");
    }
  }
  return { source: series.source, currency: series.currency, window: { start, end: req.end }, options: req.options, sightline: found, aws, awsStatus, warnings };
}

/** Demo AWS anomaly (matches the demo NAT incident). */
export function fixtureAwsAnomalies(end: string): CostAnomaly[] {
  const d = day(Date.parse(`${end}T00:00:00Z`) - 3 * 86_400_000);
  return [
    {
      id: "aws-demo-nat-surge",
      source: "aws",
      date: d,
      endDate: day(Date.parse(`${d}T00:00:00Z`) + 86_400_000),
      dimension: "AWS monitor",
      group: "Amazon Virtual Private Cloud",
      actual: 69.9,
      expected: 2.2,
      impact: 67.7,
      pct: 30.8,
      zScore: null,
      severity: "medium",
      currency: "USD",
      drivers: [],
      rootCauses: [{ service: "Amazon Virtual Private Cloud", region: "eu-west-1", account: "210987654321", usageType: "EU-NatGateway-Bytes" }],
      explanation: "AWS Cost Anomaly Detection flagged Amazon Virtual Private Cloud: $67.70 above expected. Root causes: Amazon Virtual Private Cloud / EU-NatGateway-Bytes / eu-west-1 / account 210987654321 (demo data).",
    },
  ];
}
