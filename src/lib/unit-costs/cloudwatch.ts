/** Read daily values of a CloudWatch metric (GetMetricData, read-only). */
import { CloudWatchClient, GetMetricDataCommand } from "@aws-sdk/client-cloudwatch";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import type { CloudWatchMetricRef, Points } from "./unit-costs";
import { awsConfig } from "@/lib/aws/endpoint";

export interface CwLike {
  send(cmd: unknown): Promise<unknown>;
}

export async function fetchCloudWatchDaily(ref: CloudWatchMetricRef, range: { start: string; end: string }, opts: { credentials?: AwsCredentialProvider; client?: CwLike; maxPages?: number } = {}): Promise<Points> {
  const client: CwLike = opts.client ?? new CloudWatchClient(awsConfig({ region: ref.region, ...(opts.credentials ? { credentials: opts.credentials } : {}) }));
  const out: Points = {};
  let token: string | undefined;
  let pages = 0;
  do {
    const res = (await client.send(
      new GetMetricDataCommand({
        StartTime: new Date(`${range.start}T00:00:00Z`),
        EndTime: new Date(`${range.end}T00:00:00Z`),
        ScanBy: "TimestampAscending",
        NextToken: token,
        MetricDataQueries: [
          {
            Id: "m1",
            ReturnData: true,
            MetricStat: {
              Metric: { Namespace: ref.namespace, MetricName: ref.metricName, Dimensions: ref.dimensions.map((d) => ({ Name: d.name, Value: d.value })) },
              Period: 86400,
              Stat: ref.stat,
            },
          },
        ],
      })
    )) as { MetricDataResults?: { Timestamps?: Date[]; Values?: number[] }[]; NextToken?: string };
    for (const r of res.MetricDataResults ?? []) {
      (r.Timestamps ?? []).forEach((t, i) => {
        const v = r.Values?.[i];
        if (typeof v === "number" && Number.isFinite(v)) out[new Date(t).toISOString().slice(0, 10)] = v;
      });
    }
    token = res.NextToken;
    pages++;
  } while (token && pages < (opts.maxPages ?? 10));
  return out;
}
