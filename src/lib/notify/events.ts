/** Build notification events from deterministic results (no AI involved). */
import type { AnomalyResult } from "@/lib/anomalies/service";
import type { BudgetEvaluation, SightlineBudget } from "@/lib/budgets/budgets";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import type { NotifyEvent } from "./types";

const money = (n: number, c = "USD") => `${c === "USD" ? "$" : `${c} `}${n.toFixed(2)}`;

export function anomalyEvents(r: Pick<AnomalyResult, "sightline" | "aws">, base: string): NotifyEvent[] {
  return [...r.sightline, ...r.aws].map((a) => ({
    type: "anomaly" as const,
    key: `anomaly:${a.id}`,
    title: `Cost anomaly: ${a.group} (+${money(a.impact, a.currency)})`,
    summary: a.explanation,
    lines: [`Date: ${a.date}`, `Actual ${money(a.actual, a.currency)} vs expected ${money(a.expected, a.currency)}`, ...a.drivers.map((d) => `Driver ${d.group}: +${money(d.delta, a.currency)}`), `Source: ${a.source === "aws" ? "AWS Cost Anomaly Detection" : "Sightline detector"}`],
    severity: a.severity === "high" ? ("critical" as const) : ("warning" as const),
    amount: a.impact,
    anomalySeverity: a.severity,
    currency: a.currency,
    link: `${base}/aws/anomalies`,
  }));
}

export function budgetEvents(budgets: SightlineBudget[], evals: BudgetEvaluation[], base: string): NotifyEvent[] {
  const out: NotifyEvent[] = [];
  for (const e of evals) {
    const b = budgets.find((x) => x.id === e.budgetId);
    if (!b || e.status === "ok") continue;
    const type = e.status === "over" ? "budget.over" : e.status === "forecast-over" ? "budget.forecast-over" : "budget.threshold";
    const title =
      e.status === "over" ? `Budget exceeded: ${b.name}` : e.status === "forecast-over" ? `Budget forecast over: ${b.name}` : `Budget at ${Math.max(e.percentUsed, e.forecastPercent).toFixed(0)}%: ${b.name}`;
    out.push({
      type,
      key: `budget:${b.id}:${e.month}:${e.status}`,
      title,
      summary: `${money(e.actual, e.currency)} of ${money(b.amount, e.currency)} used (${e.percentUsed}%); forecast ${money(e.forecast, e.currency)} (${e.forecastPercent}%).`,
      lines: [e.basis, `Alert threshold: ${b.alertPercent}%`],
      severity: e.status === "over" ? "critical" : "warning",
      amount: e.forecast,
      currency: e.currency,
      link: `${base}/aws/budgets`,
    });
  }
  return out;
}

export function opportunityEvents(opps: CostOpportunity[], minSaving: number, base: string): NotifyEvent[] {
  return opps
    .filter((o) => o.status === "open" && !o.economics.savingUnknown && o.economics.estimatedMonthlySaving >= minSaving)
    .map((o) => ({
      type: "opportunity.high-value" as const,
      key: `opp:${o.id}`,
      title: `Saving opportunity: ${money(o.economics.estimatedMonthlySaving, o.economics.currency)}/month`,
      summary: o.recommendation.summary,
      lines: [`Resource: ${o.resource.id} (${o.resource.type}, ${o.resource.region}, account ${o.resource.accountId})`, `Confidence ${Math.round(o.analysis.confidence * 100)}%, risk ${o.analysis.risk}, effort ${o.analysis.effort}`],
      severity: "info" as const,
      amount: o.economics.estimatedMonthlySaving,
      currency: o.economics.currency,
      link: `${base}/aws/opportunities?id=${encodeURIComponent(o.id)}`,
    }));
}

/** ISO week label, e.g. 2026-W42 (dedupe key for the digest). */
export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const wk = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / 86_400_000 + 1) / 7);
  return `${y}-W${String(wk).padStart(2, "0")}`;
}

export function digestEvent(input: {
  now: Date;
  base: string;
  currency: string;
  opportunities: CostOpportunity[];
  budgets: SightlineBudget[];
  evaluations: BudgetEvaluation[];
  anomalies: Pick<AnomalyResult, "sightline" | "aws"> | null;
  monthlySpend?: number;
}): NotifyEvent {
  const open = input.opportunities.filter((o) => o.status === "open");
  const total = open.reduce((s, o) => s + o.economics.estimatedMonthlySaving, 0);
  const top = [...open].sort((a, b) => b.economics.estimatedMonthlySaving - a.economics.estimatedMonthlySaving).slice(0, 5);
  const anomalies = input.anomalies ? [...input.anomalies.sightline, ...input.anomalies.aws] : [];
  const atRisk = input.evaluations.filter((e) => e.status !== "ok");
  return {
    type: "digest.weekly",
    key: `digest:${isoWeek(input.now)}`,
    title: `Weekly FinOps digest (${isoWeek(input.now)})`,
    summary: `${open.length} open opportunities worth ${money(total, input.currency)}/month; ${anomalies.length} anomalies in the last 7 days; ${atRisk.length} of ${input.budgets.length} budgets need attention.`,
    lines: [
      ...(input.monthlySpend !== undefined ? [`Month-to-date spend: ${money(input.monthlySpend, input.currency)}`] : []),
      ...top.map((o) => `Top saving: ${o.recommendation.summary} (${money(o.economics.estimatedMonthlySaving, o.economics.currency)}/mo)`),
      ...anomalies.slice(0, 5).map((a) => `Anomaly ${a.date}: ${a.group} +${money(a.impact, a.currency)}`),
      ...atRisk.map((e) => {
        const b = input.budgets.find((x) => x.id === e.budgetId);
        return `Budget ${b?.name ?? e.budgetId}: ${e.status} (${e.percentUsed}% used, forecast ${e.forecastPercent}%)`;
      }),
    ],
    severity: "info",
    link: `${input.base}/app`,
  };
}

export function testEvent(base: string, channelName: string): NotifyEvent {
  return { type: "test", key: `test:${Date.now()}`, title: "Sightline test notification", summary: `If you can read this, the "${channelName}" channel works.`, lines: ["Sent from the Notifications page by an admin."], severity: "info", link: `${base}/admin/notifications` };
}
