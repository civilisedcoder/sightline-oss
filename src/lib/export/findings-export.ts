import type { CostOpportunity, Finding, ScanResult, Severity } from "@/lib/scan-engine";

export type SeverityCounts = Record<Severity, number>;

const SEVERITY_ORDER: Severity[] = [
  "critical",
  "high",
  "medium",
  "low",
  "info",
];

export function countBySeverity(findings: Finding[]): SeverityCounts {
  const counts: SeverityCounts = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  };
  for (const f of findings) {
    counts[f.severity] = (counts[f.severity] ?? 0) + 1;
  }
  return counts;
}

function evidenceText(evidence: Finding["evidence"]): string {
  if (typeof evidence === "string") return evidence;
  return evidence.summary;
}

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** Flatten findings to CSV (header + rows). */
export function findingsToCsv(findings: Finding[]): string {
  const headers = [
    "id",
    "title",
    "severity",
    "pillar",
    "status",
    "checkId",
    "region",
    "accountId",
    "accountName",
    "resourceType",
    "resourceArn",
    "evidence",
    "fixGuidance",
  ];
  const lines = [headers.join(",")];
  for (const f of findings) {
    lines.push(
      [
        f.id,
        f.title,
        f.severity,
        f.pillar,
        f.status,
        f.checkId,
        f.region,
        f.accountId,
        f.accountName ?? "",
        f.resourceType ?? "",
        f.resourceArn ?? "",
        evidenceText(f.evidence),
        f.fixGuidance,
      ]
        .map((v) => csvEscape(String(v)))
        .join(",")
    );
  }
  return lines.join("\n") + "\n";
}

/** Flatten cost opportunities to CSV (header + rows), including account. */
export function opportunitiesToCsv(opportunities: CostOpportunity[]): string {
  const headers = [
    "id",
    "accountId",
    "accountName",
    "region",
    "resourceId",
    "resourceType",
    "resourceArn",
    "checkId",
    "status",
    "category",
    "confidence",
    "currency",
    "currentMonthlyCost",
    "estimatedMonthlySaving",
    "estimatedAnnualSaving",
    "recommendation",
  ];
  const lines = [headers.join(",")];
  for (const o of opportunities) {
    lines.push(
      [
        o.id,
        o.resource.accountId,
        o.resource.accountName ?? "",
        o.resource.region,
        o.resource.id,
        o.resource.type,
        o.resource.arn ?? "",
        o.checkId,
        o.status,
        o.analysis.category,
        o.analysis.confidence,
        o.economics.currency,
        // Unknown savings export as blank cells, never as a misleading 0.00.
        o.economics.savingUnknown ? "" : o.economics.currentMonthlyCost.toFixed(2),
        o.economics.savingUnknown ? "" : o.economics.estimatedMonthlySaving.toFixed(2),
        o.economics.savingUnknown ? "" : o.economics.estimatedAnnualSaving.toFixed(2),
        o.recommendation.summary,
      ]
        .map((v) => csvEscape(String(v)))
        .join(",")
    );
  }
  return lines.join("\n") + "\n";
}

export function findingsToJsonExport(result: ScanResult): string {
  const severityCounts = countBySeverity(result.findings);
  return JSON.stringify(
    {
      ...result,
      severityCounts,
      severityOrder: SEVERITY_ORDER,
    },
    null,
    2
  );
}

export { SEVERITY_ORDER };
