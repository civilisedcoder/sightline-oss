/**
 * Batched CloudWatch metric sums via GetMetricData (read-only).
 *
 * Replaces per-resource GetMetricStatistics calls: up to 500 metric queries
 * per GetMetricData request, NextToken pagination handled here.
 *
 * Semantics intentionally match the previous GetMetricStatistics usage
 * (Statistics=["Sum"], same Period / StartTime / EndTime): the result for a
 * query is the sum of all returned datapoint values, and a metric with no
 * datapoints sums to 0. A query CloudWatch could not answer (StatusCode
 * InternalError / Forbidden) throws instead of silently reading as 0, so a
 * CloudWatch failure can never produce a false "idle" finding.
 */

import {
  CloudWatchClient,
  GetMetricDataCommand,
  type GetMetricDataCommandOutput,
  type MetricDataQuery,
} from "@aws-sdk/client-cloudwatch";

/** CloudWatch hard limit on MetricDataQueries per GetMetricData request. */
export const GET_METRIC_DATA_MAX_QUERIES = 500;

export interface MetricSumQuery {
  /** Caller key used to look the result up (e.g. "nat-123:BytesInFromSource"). */
  key: string;
  namespace: string;
  metricName: string;
  dimensions: { Name: string; Value: string }[];
  /** Seconds; idle checks use 86400 (daily) exactly as before. */
  period: number;
  /** CloudWatch statistic per period (default "Sum"). */
  stat?: "Sum" | "Average" | "Maximum";
}

/** Aggregate of one metric's datapoints over the window. */
export interface MetricAggregate {
  /** Sum of datapoint values (0 when none). */
  sum: number;
  /** Largest datapoint value (undefined when none). */
  max?: number;
  /** Mean of datapoint values (undefined when none). */
  mean?: number;
  /** Number of datapoints returned. */
  count: number;
}

type CloudWatchLike = Pick<CloudWatchClient, "send">;

export class MetricDataQueryError extends Error {
  constructor(
    message: string,
    public readonly statusCode: string,
    public readonly key: string
  ) {
    super(message);
    // Forbidden maps to an access-denied style error so checks fail closed
    // with a permission finding (see isAccessDenied).
    this.name = statusCode === "Forbidden" ? "AccessDenied" : "MetricDataQueryError";
  }
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

/**
 * Sum each metric over [start, end]. Returns a Map keyed by MetricSumQuery.key.
 * Every requested key is present in the result (0 when no datapoints).
 */
export async function getMetricSums(
  cw: CloudWatchLike,
  queries: readonly MetricSumQuery[],
  start: Date,
  end: Date,
  maxQueriesPerCall: number = GET_METRIC_DATA_MAX_QUERIES
): Promise<Map<string, number>> {
  const agg = await getMetricAggregates(cw, queries, start, end, maxQueriesPerCall);
  return new Map([...agg.entries()].map(([k, v]) => [k, v.sum]));
}

/**
 * Like getMetricSums, but keeps max / mean / datapoint count per key so
 * utilisation checks can tell "no data" (count 0) from "low usage".
 */
export async function getMetricAggregates(
  cw: CloudWatchLike,
  queries: readonly MetricSumQuery[],
  start: Date,
  end: Date,
  maxQueriesPerCall: number = GET_METRIC_DATA_MAX_QUERIES
): Promise<Map<string, MetricAggregate>> {
  const values = new Map<string, number[]>();
  const limit = Math.min(Math.max(1, maxQueriesPerCall), GET_METRIC_DATA_MAX_QUERIES);

  for (const q of queries) values.set(q.key, []);

  for (const batch of chunk(queries, limit)) {
    // GetMetricData ids must match ^[a-z][a-zA-Z0-9_]*$ and be unique per call.
    const idToKey = new Map<string, string>();
    const metricDataQueries: MetricDataQuery[] = batch.map((q, i) => {
      const id = `q${i}`;
      idToKey.set(id, q.key);
      return {
        Id: id,
        MetricStat: {
          Metric: {
            Namespace: q.namespace,
            MetricName: q.metricName,
            Dimensions: q.dimensions,
          },
          Period: q.period,
          Stat: q.stat ?? "Sum",
        },
        ReturnData: true,
      };
    });

    let nextToken: string | undefined;
    do {
      const res: GetMetricDataCommandOutput = await cw.send(
        new GetMetricDataCommand({
          MetricDataQueries: metricDataQueries,
          StartTime: start,
          EndTime: end,
          ScanBy: "TimestampAscending",
          NextToken: nextToken,
        })
      );
      for (const r of res.MetricDataResults ?? []) {
        const key = r.Id ? idToKey.get(r.Id) : undefined;
        if (!key) continue;
        if (r.StatusCode === "InternalError" || r.StatusCode === "Forbidden") {
          const detail = (r.Messages ?? [])
            .map((m) => `${m.Code ?? ""} ${m.Value ?? ""}`.trim())
            .filter(Boolean)
            .join("; ");
          throw new MetricDataQueryError(
            `GetMetricData query for ${key} returned ${r.StatusCode}${detail ? `: ${detail}` : ""}`,
            r.StatusCode,
            key
          );
        }
        values.get(key)!.push(...(r.Values ?? []).map((v) => v ?? 0));
      }
      nextToken = res.NextToken;
    } while (nextToken);
  }

  const out = new Map<string, MetricAggregate>();
  for (const [key, vs] of values) {
    const sum = vs.reduce((a, v) => a + v, 0);
    out.set(key, vs.length ? { sum, max: Math.max(...vs), mean: sum / vs.length, count: vs.length } : { sum: 0, count: 0 });
  }
  return out;
}
