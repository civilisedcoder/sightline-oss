/** Read existing AWS Budgets (budgets:ViewBudget via DescribeBudgets). Read-only. */
import { BudgetsClient, DescribeBudgetsCommand } from "@aws-sdk/client-budgets";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { awsConfig } from "@/lib/aws/endpoint";

export interface AwsBudgetView {
  name: string;
  type: string;
  timeUnit: string;
  limit: number | null;
  actual: number | null;
  forecast: number | null;
  currency: string;
  percentUsed: number | null;
  forecastPercent: number | null;
}

export interface BudgetsLike {
  send(cmd: unknown): Promise<unknown>;
}

const num = (v?: string) => (v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

export function mapAwsBudget(b: {
  BudgetName?: string;
  BudgetType?: string;
  TimeUnit?: string;
  BudgetLimit?: { Amount?: string; Unit?: string };
  CalculatedSpend?: { ActualSpend?: { Amount?: string; Unit?: string }; ForecastedSpend?: { Amount?: string } };
}): AwsBudgetView {
  const limit = num(b.BudgetLimit?.Amount);
  const actual = num(b.CalculatedSpend?.ActualSpend?.Amount);
  const forecast = num(b.CalculatedSpend?.ForecastedSpend?.Amount);
  const pc = (x: number | null) => (x !== null && limit ? Math.round((x / limit) * 1000) / 10 : null);
  return {
    name: b.BudgetName ?? "(unnamed)",
    type: b.BudgetType ?? "COST",
    timeUnit: b.TimeUnit ?? "MONTHLY",
    limit,
    actual,
    forecast,
    currency: b.BudgetLimit?.Unit ?? b.CalculatedSpend?.ActualSpend?.Unit ?? "USD",
    percentUsed: pc(actual),
    forecastPercent: pc(forecast),
  };
}

export async function fetchAwsBudgets(opts: { accountId: string; credentials?: AwsCredentialProvider; client?: BudgetsLike }): Promise<AwsBudgetView[]> {
  const client: BudgetsLike = opts.client ?? new BudgetsClient(awsConfig(opts.credentials ? { region: "us-east-1", credentials: opts.credentials } : { region: "us-east-1" }));
  const out: AwsBudgetView[] = [];
  let token: string | undefined;
  let pages = 0;
  do {
    const res = (await client.send(new DescribeBudgetsCommand({ AccountId: opts.accountId, NextToken: token, MaxResults: 100 }))) as { Budgets?: Parameters<typeof mapAwsBudget>[0][]; NextToken?: string };
    for (const b of res.Budgets ?? []) out.push(mapAwsBudget(b));
    token = res.NextToken;
    pages++;
  } while (token && pages < 10);
  return out;
}
