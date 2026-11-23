import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PALETTE } from "@/lib/exports/render-pdf";
import { resolveShare } from "@/lib/exports/shares";
import { formatMoney, formatUnitMoney, metricLabel, sourceLabel, type ReportSection, type Section } from "@/lib/exports/snapshot";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const metadata: Metadata = {
  title: "Shared dashboard",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const css = (c: [number, number, number]) => `rgb(${c.map((v) => Math.round(v * 255)).join(",")})`;
const pct = (v: number, t: number) => (t ? `${((v / t) * 100).toFixed(1)}%` : "-");

function Chart({ s }: { s: ReportSection }) {
  const { dates, series } = s.chart;
  if (!dates.length || !series.length) return null;
  const W = 720;
  const H = 160;
  const stacks = dates.map((_, j) => series.reduce((sum, se) => sum + Math.max(0, se.values[j] ?? 0), 0));
  const max = Math.max(...stacks, 0);
  const slot = W / dates.length;
  const bar = Math.max(0.8, slot * 0.78);
  return (
    <figure className="share-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Daily ${metricLabel(s.metric).toLowerCase()} cost, ${s.start} to ${s.end}; peak ${formatMoney(max, s.currency)}`} preserveAspectRatio="none">
        {max > 0 &&
          dates.map((d, j) => {
            let base = H;
            return series.map((se, i) => {
              const h = (Math.max(0, se.values[j] ?? 0) / max) * H;
              if (h <= 0) return null;
              base -= h;
              return <rect key={`${d}-${i}`} x={j * slot + (slot - bar) / 2} y={base} width={bar} height={h} fill={css(PALETTE[Math.min(i, PALETTE.length - 1)]!)} />;
            });
          })}
      </svg>
      <figcaption className="small muted">
        {dates[0]} to {dates[dates.length - 1]} · peak day {formatMoney(max, s.currency)}
        <span className="share-legend">
          {series.map((se, i) => (
            <span key={se.name}>
              <i style={{ background: css(PALETTE[Math.min(i, PALETTE.length - 1)]!) }} /> {se.name}
            </span>
          ))}
        </span>
      </figcaption>
    </figure>
  );
}

function SectionView({ s }: { s: Section }) {
  if (s.kind === "error")
    return (
      <section className="panel">
        <h2 className="panel-title">{s.title}</h2>
        <p className="muted">{s.message}</p>
      </section>
    );
  if (s.kind === "report")
    return (
      <section className="panel">
        <h2 className="panel-title">{s.title}</h2>
        <p className="small muted">
          {s.rangeLabel}: {s.start} to {s.end} (end exclusive) · {metricLabel(s.metric)} cost · grouped by {s.groupBy} · {sourceLabel(s.source)}
        </p>
        {s.description && <p className="small">{s.description}</p>}
        <p>
          <strong>Total {formatMoney(s.total, s.currency)}</strong>
        </p>
        {s.forecast && (
          <p className="small">
            Month-end forecast for {s.forecast.month}: {formatMoney(s.forecast.monthEnd, s.currency)} (80% range {formatMoney(s.forecast.low, s.currency)} to {formatMoney(s.forecast.high, s.currency)}; {formatMoney(s.forecast.actualToDate, s.currency)} actual to date).
          </p>
        )}
        <Chart s={s} />
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr><th>Group</th><th className="num">Cost</th><th className="num">Share</th></tr>
            </thead>
            <tbody>
              {s.groups.map((g) => (
                <tr key={g.group}><td>{g.group}</td><td className="num">{formatMoney(g.total, s.currency)}</td><td className="num">{pct(g.total, s.total)}</td></tr>
              ))}
              <tr><td><strong>Total</strong></td><td className="num"><strong>{formatMoney(s.total, s.currency)}</strong></td><td className="num">{s.total ? "100.0%" : "-"}</td></tr>
            </tbody>
          </table>
        </div>
        {s.notes?.length ? (
          <ul className="small">
            {s.notes.map((n, i) => <li key={i}>{n.date}: {n.text}</li>)}
          </ul>
        ) : null}
        {s.warnings.slice(0, 5).map((w, i) => <p key={i} className="small muted">Note: {w}</p>)}
      </section>
    );
  if (s.kind === "gross-margin")
    return (
      <section className="panel">
        <h2 className="panel-title">{s.title}</h2>
        <p className="small muted">Last 30 days: {s.start} to {s.end} (end exclusive) · revenue − unblended cost · {s.scope} · {sourceLabel(s.source)}</p>
        <p>
          <strong>Gross margin {formatMoney(s.total.margin, s.currency)}{s.total.marginPct === null ? "" : ` (${s.total.marginPct.toFixed(1)}%)`}</strong>
          <span className="small muted"> on {formatMoney(s.total.revenue, s.currency)} revenue, {formatMoney(s.total.cost, s.currency)} cost</span>
        </p>
        {s.missingDays > 0 && <p className="small muted">{s.missingDays} day(s) had cost but no revenue value and are left out.</p>}
        {s.demoPoints && <p className="small muted">Sample revenue values.</p>}
      </section>
    );
  if (s.kind === "unit-cost")
    return (
      <section className="panel">
        <h2 className="panel-title">{s.title}</h2>
        <p className="small muted">Last 30 days: {s.start} to {s.end} (end exclusive) · unblended cost per {s.unit} · {sourceLabel(s.source)}</p>
        <p>
          <strong>{s.total.unitCost === null ? `No ${s.unit} values in this window.` : `${formatUnitMoney(s.total.unitCost, s.currency)} per ${s.unit}`}</strong>
          {s.total.unitCost !== null && <span className="small muted"> ({formatMoney(s.total.cost, s.currency)} over {s.total.value.toLocaleString("en-US")} {s.unit}s)</span>}
        </p>
        {s.missingDays > 0 && <p className="small muted">{s.missingDays} day(s) had cost but no {s.unit} value and are left out.</p>}
        {s.demoPoints && <p className="small muted">Sample {s.unit} values.</p>}
      </section>
    );
  return (
    <section className="panel">
      <h2 className="panel-title">{s.title}</h2>
      <p className="small muted">Last month: {s.start} to {s.end} (end exclusive) · teams from virtual tag &quot;{s.vtagKey}&quot; · {sourceLabel(s.source)}</p>
      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr><th>Team</th><th className="num">Direct</th><th className="num">Shared</th><th className="num">Total</th></tr>
          </thead>
          <tbody>
            {s.lines.map((l) => (
              <tr key={l.team}><td>{l.team}</td><td className="num">{formatMoney(l.direct, s.currency)}</td><td className="num">{formatMoney(l.shared, s.currency)}</td><td className="num">{formatMoney(l.total, s.currency)}</td></tr>
            ))}
            {s.unassigned.map((u) => (
              <tr key={`u-${u.value}`}><td>Unassigned: {u.value}</td><td className="num">{formatMoney(u.cost, s.currency)}</td><td className="num">-</td><td className="num">{formatMoney(u.cost, s.currency)}</td></tr>
            ))}
            <tr><td><strong>Total</strong></td><td /><td /><td className="num"><strong>{formatMoney(s.total, s.currency)}</strong></td></tr>
          </tbody>
        </table>
      </div>
      {!s.reconciled && <p className="small">Lines do not reconcile to the total; check the showback policy.</p>}
    </section>
  );
}

/** Public, read-only view of a dashboard snapshot behind a share link. */
export default async function SharedDashboardPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const hit = await resolveShare(token);
  if (!hit) notFound();
  const { snapshot: snap, share } = hit;
  return (
    <main id="main" className="share-page">
      <header className="page-head">
        <p className="small muted">Shared from Sightline · read-only</p>
        <h1>{snap.title}</h1>
        <p className="small muted">
          Snapshot generated {snap.generatedAt.slice(0, 16).replace("T", " ")} UTC; figures do not update. Link expires {share.expiresAt.slice(0, 10)}.{" "}
          <a href={`/api/share/${encodeURIComponent(token)}/pdf`} rel="noreferrer">Download PDF</a>
        </p>
      </header>
      {snap.demo && <div className="demo-banner">Contains Sightline sample data, not a real bill.</div>}
      {!snap.sections.length && <p className="muted">This dashboard has no widgets.</p>}
      {snap.sections.map((s, i) => <SectionView key={i} s={s} />)}
    </main>
  );
}
