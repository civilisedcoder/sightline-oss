import { money } from "./format";

/** Horizontal bar breakdown (pure CSS). */
export function Bars({
  title,
  rows,
  currency,
  empty = "Nothing to show",
}: {
  title: string;
  rows: { label: string; sublabel?: string; total: number }[];
  currency: string;
  empty?: string;
}) {
  const max = Math.max(0, ...rows.map((r) => r.total));
  return (
    <section className="panel" aria-label={title}>
      <h3 className="panel-title">{title}</h3>
      {rows.length === 0 || max === 0 ? (
        <p className="muted small">{empty}</p>
      ) : (
        <ul className="bars">
          {rows.map((r) => (
            <li key={r.label}>
              <div className="bar-head">
                <span>
                  {r.label}
                  {r.sublabel && <span className="muted small"> · {r.sublabel}</span>}
                </span>
                <strong>{money(r.total, currency)}</strong>
              </div>
              <div className="bar-track" aria-hidden="true">
                <div className="bar-fill" style={{ width: r.total > 0 ? `${Math.max(3, (r.total / max) * 100)}%` : "0%" }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
