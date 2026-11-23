/**
 * RI / Savings Plans: coverage, utilisation and purchase recommendations from
 * Cost Explorer (read-only Get* APIs), mapped deterministically into
 * CostOpportunity items with category "commitment". Sightline never buys.
 */
import {
  CostExplorerClient,
  GetReservationCoverageCommand,
  GetReservationPurchaseRecommendationCommand,
  GetReservationUtilizationCommand,
  GetSavingsPlansCoverageCommand,
  GetSavingsPlansPurchaseRecommendationCommand,
  GetSavingsPlansUtilizationCommand,
} from "@aws-sdk/client-cost-explorer";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import type { CommitmentDetail, CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import { awsConfig } from "@/lib/aws/endpoint";

export type Term = CommitmentDetail["term"];
export type Payment = CommitmentDetail["payment"];
export const TERMS: Term[] = ["ONE_YEAR", "THREE_YEARS"];
export const PAYMENTS: Payment[] = ["NO_UPFRONT", "PARTIAL_UPFRONT", "ALL_UPFRONT"];
export const SP_TYPES = ["COMPUTE_SP", "EC2_INSTANCE_SP"] as const;
/** Cost Explorer service names for RI recommendations. */
export const RI_SERVICES = [
  "Amazon Elastic Compute Cloud - Compute",
  "Amazon Relational Database Service",
  "Amazon ElastiCache",
  "Amazon OpenSearch Service",
  "Amazon Redshift",
] as const;

export const COMMITMENT_ACTIONS = [
  "ce:GetSavingsPlansPurchaseRecommendation",
  "ce:GetReservationPurchaseRecommendation",
  "ce:GetSavingsPlansCoverage",
  "ce:GetSavingsPlansUtilization",
  "ce:GetReservationCoverage",
  "ce:GetReservationUtilization",
] as const;

export interface CeLike {
  send(cmd: unknown): Promise<unknown>;
}

const n = (v?: string | number) => {
  const x = typeof v === "number" ? v : Number.parseFloat(v ?? "");
  return Number.isFinite(x) ? x : 0;
};
const r2 = (x: number) => Math.round(x * 100) / 100;
export const termMonths = (t: Term) => (t === "ONE_YEAR" ? 12 : 36);
export const termLabel = (t: Term) => (t === "ONE_YEAR" ? "1-year" : "3-year");
export const paymentLabel = (p: Payment) => ({ NO_UPFRONT: "no upfront", PARTIAL_UPFRONT: "partial upfront", ALL_UPFRONT: "all upfront" })[p];

/**
 * Break-even month m where cumulative cost with the commitment
 * (U + R·m) equals cumulative on-demand cost for the covered usage. With
 * monthly saving S and amortised upfront U/T: on-demand per month = R + U/T + S,
 * so m = U / (U/T + S). No upfront ⇒ 0 (saves from month one).
 */
export function breakEvenMonths(upfront: number, monthlySaving: number, term: Term): number {
  if (upfront <= 0) return 0;
  if (monthlySaving <= 0) return Infinity;
  return Math.round((upfront / (upfront / termMonths(term) + monthlySaving)) * 10) / 10;
}

function riskFor(term: Term, payment: Payment): CostOpportunity["analysis"]["risk"] {
  if (term === "THREE_YEARS" && payment === "ALL_UPFRONT") return "high";
  if (term === "THREE_YEARS" || payment !== "NO_UPFRONT") return "medium";
  return "low";
}

function opp(input: {
  id: string;
  title: string;
  accountId: string;
  region: string;
  resourceType: string;
  detail: CommitmentDetail;
  monthlySaving: number;
  savingPercent: number;
  currency: string;
  evidence: string;
}): CostOpportunity {
  const d = input.detail;
  const be = Number.isFinite(d.breakEvenMonths) ? `${d.breakEvenMonths} months` : "never at current usage";
  return {
    id: input.id,
    resource: { id: input.title, type: input.resourceType, accountId: input.accountId, region: input.region, tags: {} },
    economics: {
      currentMonthlyCost: r2(d.estimatedMonthlyOnDemandCost),
      estimatedMonthlySaving: r2(input.monthlySaving),
      estimatedAnnualSaving: r2(input.monthlySaving * 12),
      savingPercent: r2(input.savingPercent),
      currency: input.currency,
      basis: `AWS Cost Explorer recommendation over the last ${d.lookbackDays} days (${termLabel(d.term)}, ${paymentLabel(d.payment)}). Upfront ${r2(d.upfrontCost)}, recurring ${r2(d.recurringMonthlyCost)}/month, break-even ${be} (Sightline: U / (U/T + S)).`,
    },
    analysis: { category: "commitment", confidence: d.term === "THREE_YEARS" ? 0.6 : 0.75, risk: riskFor(d.term, d.payment), effort: "minutes", lookbackDays: d.lookbackDays },
    evidence: [{ summary: input.evidence, raw: { commitment: d } }],
    recommendation: {
      summary: input.title,
      reasoning: `Covers steady usage seen in the last ${d.lookbackDays} days. Saves about ${r2(input.monthlySaving)} ${input.currency}/month (${r2(input.savingPercent)}%) if usage stays at or above the commitment for the full ${termLabel(d.term)} term${d.estimatedUtilizationPercent !== undefined ? `; estimated utilisation ${r2(d.estimatedUtilizationPercent)}%` : ""}.`,
      implementation: "Review in the AWS Billing console (Savings Plans → Purchase, or Reservations → Purchase). Sightline only recommends; it never purchases commitments.",
    },
    checkId: d.kind === "savings-plan" ? "sightline.commitment.savings-plan" : "sightline.commitment.reserved-instance",
    status: "open",
    commitment: d,
  };
}

interface SpRecDetail {
  AccountId?: string;
  HourlyCommitmentToPurchase?: string;
  EstimatedMonthlySavingsAmount?: string;
  EstimatedSavingsPercentage?: string;
  EstimatedOnDemandCost?: string;
  UpfrontCost?: string;
  EstimatedAverageUtilization?: string;
  CurrencyCode?: string;
  SavingsPlansDetails?: { Region?: string; InstanceFamily?: string };
}

export function mapSavingsPlanRecommendations(
  res: { SavingsPlansPurchaseRecommendation?: { LookbackPeriodInDays?: string; SavingsPlansPurchaseRecommendationDetails?: SpRecDetail[] } },
  ctx: { type: string; term: Term; payment: Payment; source: CommitmentDetail["source"] }
): CostOpportunity[] {
  const lookback = ctx.source === "fixture" ? 30 : ({ SEVEN_DAYS: 7, THIRTY_DAYS: 30, SIXTY_DAYS: 60 } as Record<string, number>)[res.SavingsPlansPurchaseRecommendation?.LookbackPeriodInDays ?? "THIRTY_DAYS"] ?? 30;
  const months = termMonths(ctx.term);
  return (res.SavingsPlansPurchaseRecommendation?.SavingsPlansPurchaseRecommendationDetails ?? [])
    .map((d, i) => {
      const hourly = n(d.HourlyCommitmentToPurchase);
      const saving = n(d.EstimatedMonthlySavingsAmount);
      const upfront = n(d.UpfrontCost);
      // EstimatedOnDemandCost is for the lookback window; normalise to a month.
      const onDemandMonthly = (n(d.EstimatedOnDemandCost) / lookback) * 30;
      const commitmentMonthly = hourly * 730;
      const recurring = Math.max(0, commitmentMonthly - upfront / months);
      const family = d.SavingsPlansDetails?.InstanceFamily;
      const region = d.SavingsPlansDetails?.Region ?? "global";
      const label = ctx.type === "COMPUTE_SP" ? "Compute Savings Plan" : `EC2 Instance Savings Plan${family ? ` (${family}, ${region})` : ""}`;
      const detail: CommitmentDetail = {
        kind: "savings-plan",
        offering: ctx.type,
        term: ctx.term,
        payment: ctx.payment,
        upfrontCost: r2(upfront),
        recurringMonthlyCost: r2(recurring),
        hourlyCommitment: hourly,
        estimatedMonthlyOnDemandCost: r2(onDemandMonthly),
        estimatedUtilizationPercent: d.EstimatedAverageUtilization ? n(d.EstimatedAverageUtilization) : undefined,
        breakEvenMonths: breakEvenMonths(upfront, saving, ctx.term),
        lookbackDays: lookback,
        source: ctx.source,
      };
      return opp({
        id: `commit-sp-${ctx.type}-${family ?? "all"}-${region}-${d.AccountId ?? "payer"}-${ctx.term}-${ctx.payment}-${i}`.toLowerCase(),
        title: `Buy a ${label}: $${hourly.toFixed(3)}/hour, ${termLabel(ctx.term)}, ${paymentLabel(ctx.payment)}`,
        accountId: d.AccountId ?? "payer",
        region,
        resourceType: "savings-plan",
        detail,
        monthlySaving: saving,
        savingPercent: n(d.EstimatedSavingsPercentage),
        currency: d.CurrencyCode ?? "USD",
        evidence: `Cost Explorer: $${hourly.toFixed(3)}/h commitment, est. saving $${saving.toFixed(2)}/month (${n(d.EstimatedSavingsPercentage).toFixed(1)}%), on-demand equivalent ≈ $${onDemandMonthly.toFixed(2)}/month.`,
      });
    })
    .filter((o) => o.economics.estimatedMonthlySaving > 0);
}

interface RiRecDetail {
  AccountId?: string;
  InstanceDetails?: Record<string, { InstanceType?: string; InstanceClass?: string; NodeType?: string; Region?: string; Platform?: string; DatabaseEngine?: string } | undefined>;
  RecommendedNumberOfInstancesToPurchase?: string;
  UpfrontCost?: string;
  RecurringStandardMonthlyCost?: string;
  EstimatedMonthlySavingsAmount?: string;
  EstimatedMonthlySavingsPercentage?: string;
  EstimatedMonthlyOnDemandCost?: string;
  EstimatedBreakEvenInMonths?: string;
  AverageUtilization?: string;
  CurrencyCode?: string;
}

export function mapReservationRecommendations(
  res: { Recommendations?: { LookbackPeriodInDays?: string; RecommendationDetails?: RiRecDetail[] }[] },
  ctx: { service: string; term: Term; payment: Payment; source: CommitmentDetail["source"] }
): CostOpportunity[] {
  const out: CostOpportunity[] = [];
  for (const rec of res.Recommendations ?? []) {
    const lookback = ({ SEVEN_DAYS: 7, THIRTY_DAYS: 30, SIXTY_DAYS: 60 } as Record<string, number>)[rec.LookbackPeriodInDays ?? "THIRTY_DAYS"] ?? 30;
    for (const d of rec.RecommendationDetails ?? []) {
      const inst = Object.values(d.InstanceDetails ?? {}).find(Boolean) ?? {};
      const type = inst.InstanceType ?? inst.InstanceClass ?? inst.NodeType ?? "instance";
      const region = inst.Region ?? "global";
      const qty = n(d.RecommendedNumberOfInstancesToPurchase);
      const saving = n(d.EstimatedMonthlySavingsAmount);
      const upfront = n(d.UpfrontCost);
      const detail: CommitmentDetail = {
        kind: "reserved-instance",
        offering: ctx.service,
        term: ctx.term,
        payment: ctx.payment,
        upfrontCost: r2(upfront),
        recurringMonthlyCost: r2(n(d.RecurringStandardMonthlyCost)),
        quantity: qty,
        instanceType: type,
        estimatedMonthlyOnDemandCost: r2(n(d.EstimatedMonthlyOnDemandCost)),
        estimatedUtilizationPercent: d.AverageUtilization ? n(d.AverageUtilization) : undefined,
        breakEvenMonths: breakEvenMonths(upfront, saving, ctx.term),
        awsBreakEvenMonths: d.EstimatedBreakEvenInMonths ? n(d.EstimatedBreakEvenInMonths) : undefined,
        lookbackDays: lookback,
        source: ctx.source,
      };
      if (saving <= 0) continue;
      const short = ctx.service.replace(/^Amazon /, "").replace(" - Compute", "");
      out.push(
        opp({
          id: `commit-ri-${short}-${type}-${region}-${d.AccountId ?? "payer"}-${ctx.term}-${ctx.payment}`.toLowerCase().replace(/[^a-z0-9.-]+/g, "-"),
          title: `Reserve ${qty} × ${type} (${short}, ${region}), ${termLabel(ctx.term)}, ${paymentLabel(ctx.payment)}`,
          accountId: d.AccountId ?? "payer",
          region,
          resourceType: "reserved-instance",
          detail,
          monthlySaving: saving,
          savingPercent: n(d.EstimatedMonthlySavingsPercentage),
          currency: d.CurrencyCode ?? "USD",
          evidence: `Cost Explorer: ${qty} × ${type} in ${region}, est. saving $${saving.toFixed(2)}/month (${n(d.EstimatedMonthlySavingsPercentage).toFixed(1)}%), AWS break-even ${d.EstimatedBreakEvenInMonths ?? "n/a"} months.`,
        })
      );
    }
  }
  return out;
}

export interface CommitmentSummary {
  savingsPlans: { coveragePercent: number | null; utilizationPercent: number | null; onDemandCost: number | null; unusedCommitment: number | null; netSavings: number | null };
  reservations: { coveragePercent: number | null; utilizationPercent: number | null; netSavings: number | null };
}

export interface CommitmentResult {
  source: "cost-explorer" | "fixture";
  term: Term;
  payment: Payment;
  window: { start: string; end: string };
  summary: CommitmentSummary;
  opportunities: CostOpportunity[];
  warnings: string[];
}

const pctOrNull = (v?: string) => (v === undefined ? null : r2(n(v)));

export async function fetchCommitments(opts: { term: Term; payment: Payment; credentials?: AwsCredentialProvider; client?: CeLike; now?: Date }): Promise<CommitmentResult> {
  const client: CeLike = opts.client ?? new CostExplorerClient(awsConfig(opts.credentials ? { region: "us-east-1", credentials: opts.credentials } : { region: "us-east-1" }));
  const now = opts.now ?? new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString().slice(0, 10);
  const start = new Date(Date.parse(`${end}T00:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10);
  const TimePeriod = { Start: start, End: end };
  const warnings: string[] = [];
  const soft = async <T>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (err) {
      const name = (err as { name?: string }).name ?? "";
      if (name !== "DataUnavailableException") warnings.push(`${label}: ${(err instanceof Error ? err.message : String(err)).slice(0, 160)}`);
      return undefined;
    }
  };

  const spCov = (await soft("Savings Plans coverage", () => client.send(new GetSavingsPlansCoverageCommand({ TimePeriod, Granularity: "MONTHLY" })))) as
    | { SavingsPlansCoverages?: { Coverage?: { CoveragePercentage?: string; OnDemandCost?: string } }[] }
    | undefined;
  const spUtil = (await soft("Savings Plans utilisation", () => client.send(new GetSavingsPlansUtilizationCommand({ TimePeriod })))) as
    | { Total?: { Utilization?: { UtilizationPercentage?: string; UnusedCommitment?: string }; Savings?: { NetSavings?: string } } }
    | undefined;
  const riCov = (await soft("Reservation coverage", () => client.send(new GetReservationCoverageCommand({ TimePeriod })))) as
    | { Total?: { CoverageHours?: { CoverageHoursPercentage?: string } } }
    | undefined;
  const riUtil = (await soft("Reservation utilisation", () => client.send(new GetReservationUtilizationCommand({ TimePeriod })))) as
    | { Total?: { UtilizationPercentage?: string; NetRISavings?: string } }
    | undefined;
  const lastCov = spCov?.SavingsPlansCoverages?.at(-1)?.Coverage;

  const opportunities: CostOpportunity[] = [];
  for (const type of SP_TYPES) {
    const res = await soft(`${type} recommendation`, () =>
      client.send(new GetSavingsPlansPurchaseRecommendationCommand({ SavingsPlansType: type, TermInYears: opts.term, PaymentOption: opts.payment, LookbackPeriodInDays: "THIRTY_DAYS", AccountScope: "PAYER" }))
    );
    if (res) opportunities.push(...mapSavingsPlanRecommendations(res as never, { type, term: opts.term, payment: opts.payment, source: "cost-explorer" }));
  }
  for (const service of RI_SERVICES) {
    const res = await soft(`${service} RI recommendation`, () =>
      client.send(new GetReservationPurchaseRecommendationCommand({ Service: service, TermInYears: opts.term, PaymentOption: opts.payment, LookbackPeriodInDays: "THIRTY_DAYS", AccountScope: "PAYER" }))
    );
    if (res) opportunities.push(...mapReservationRecommendations(res as never, { service, term: opts.term, payment: opts.payment, source: "cost-explorer" }));
  }
  return {
    source: "cost-explorer",
    term: opts.term,
    payment: opts.payment,
    window: { start, end },
    summary: {
      savingsPlans: {
        coveragePercent: pctOrNull(lastCov?.CoveragePercentage),
        utilizationPercent: pctOrNull(spUtil?.Total?.Utilization?.UtilizationPercentage),
        onDemandCost: lastCov?.OnDemandCost ? r2(n(lastCov.OnDemandCost)) : null,
        unusedCommitment: spUtil?.Total?.Utilization?.UnusedCommitment ? r2(n(spUtil.Total.Utilization.UnusedCommitment)) : null,
        netSavings: spUtil?.Total?.Savings?.NetSavings ? r2(n(spUtil.Total.Savings.NetSavings)) : null,
      },
      reservations: {
        coveragePercent: pctOrNull(riCov?.Total?.CoverageHours?.CoverageHoursPercentage),
        utilizationPercent: pctOrNull(riUtil?.Total?.UtilizationPercentage),
        netSavings: riUtil?.Total?.NetRISavings ? r2(n(riUtil.Total.NetRISavings)) : null,
      },
    },
    opportunities: opportunities.sort((a, b) => b.economics.estimatedMonthlySaving - a.economics.estimatedMonthlySaving),
    warnings,
  };
}

/** Demo commitments: deterministic figures shaped like Cost Explorer responses. */
export function fixtureCommitments(term: Term, payment: Payment, now = new Date()): CommitmentResult {
  // Discount vs on-demand by term/payment (illustrative demo values, not prices).
  const disc = { ONE_YEAR: { NO_UPFRONT: 0.2, PARTIAL_UPFRONT: 0.24, ALL_UPFRONT: 0.26 }, THREE_YEARS: { NO_UPFRONT: 0.4, PARTIAL_UPFRONT: 0.45, ALL_UPFRONT: 0.48 } }[term][payment];
  const upFrac = { NO_UPFRONT: 0, PARTIAL_UPFRONT: 0.5, ALL_UPFRONT: 1 }[payment];
  const months = termMonths(term);
  const spOnDemandMonthly = 412.3;
  const spMonthlyCommit = spOnDemandMonthly * (1 - disc);
  const spUpfront = spMonthlyCommit * months * upFrac;
  const sp = mapSavingsPlanRecommendations(
    {
      SavingsPlansPurchaseRecommendation: {
        LookbackPeriodInDays: "THIRTY_DAYS",
        SavingsPlansPurchaseRecommendationDetails: [
          {
            AccountId: "123456789012",
            HourlyCommitmentToPurchase: (spMonthlyCommit / 730).toFixed(3),
            EstimatedMonthlySavingsAmount: (spOnDemandMonthly * disc).toFixed(2),
            EstimatedSavingsPercentage: (disc * 100).toFixed(1),
            EstimatedOnDemandCost: spOnDemandMonthly.toFixed(2),
            UpfrontCost: spUpfront.toFixed(2),
            EstimatedAverageUtilization: "97.5",
            CurrencyCode: "USD",
          },
        ],
      },
    },
    { type: "COMPUTE_SP", term, payment, source: "fixture" }
  );
  const riOnDemand = 118.26;
  const riSaving = riOnDemand * (disc + 0.05);
  const riUpfront = (riOnDemand - riSaving) * months * upFrac;
  const ri = mapReservationRecommendations(
    {
      Recommendations: [
        {
          LookbackPeriodInDays: "THIRTY_DAYS",
          RecommendationDetails: [
            {
              AccountId: "123456789012",
              InstanceDetails: { RDSInstanceDetails: { InstanceType: "db.t3.medium", Region: "eu-west-2", DatabaseEngine: "PostgreSQL" } },
              RecommendedNumberOfInstancesToPurchase: "2",
              UpfrontCost: riUpfront.toFixed(2),
              RecurringStandardMonthlyCost: ((riOnDemand - riSaving) * (1 - upFrac)).toFixed(2),
              EstimatedMonthlySavingsAmount: riSaving.toFixed(2),
              EstimatedMonthlySavingsPercentage: (((disc + 0.05) * 100) as number).toFixed(1),
              EstimatedMonthlyOnDemandCost: riOnDemand.toFixed(2),
              AverageUtilization: "100",
              CurrencyCode: "USD",
            },
          ],
        },
      ],
    },
    { service: "Amazon Relational Database Service", term, payment, source: "fixture" }
  );
  for (const o of [...sp, ...ri]) o.evidence = [{ summary: `Demo data. ${typeof o.evidence[0] === "string" ? o.evidence[0] : o.evidence[0]!.summary}`, raw: { commitment: o.commitment } }];
  const end = now.toISOString().slice(0, 10);
  return {
    source: "fixture",
    term,
    payment,
    window: { start: new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10), end },
    summary: {
      savingsPlans: { coveragePercent: 38.2, utilizationPercent: 99.1, onDemandCost: 412.3, unusedCommitment: 1.86, netSavings: 61.4 },
      reservations: { coveragePercent: 0, utilizationPercent: null, netSavings: null },
    },
    opportunities: [...sp, ...ri].sort((a, b) => b.economics.estimatedMonthlySaving - a.economics.estimatedMonthlySaving),
    warnings: ["Demo data: illustrative commitment recommendations, not your account."],
  };
}
