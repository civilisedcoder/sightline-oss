import type { Finding, Severity } from "@/lib/scan-engine/types";
import { JiraButton } from "./JiraButton";
import { checkLabel, evidenceSummary } from "./format";

const ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];

export function FindingsList({ findings, empty, ticketable }: { findings: Finding[]; empty: string; ticketable?: boolean }) {
  if (findings.length === 0) return <div className="empty-state">{empty}</div>;
  const sorted = [...findings].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
  return (
    <ul className="finding-list">
      {sorted.map((f) => (
        <li key={f.id} className="finding">
          <div className="finding-head">
            <span className={`chip sev-${f.severity}`}>{f.severity}</span>
            <strong>{f.title}</strong>
          </div>
          {f.resourceArn && <div className="mono small muted">{f.resourceArn}</div>}
          <p className="small">{evidenceSummary(f.evidence)}</p>
          <p className="small fix-line">
            <strong>Fix:</strong> {f.fixGuidance}
          </p>
          <div className="muted small">
            {f.accountName ?? f.accountId} · {f.region} · {checkLabel(f.checkId)}
          </div>
          {ticketable && <JiraButton kind="finding" id={f.id} />}
        </li>
      ))}
    </ul>
  );
}
