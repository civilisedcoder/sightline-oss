"use client";

import type { CostQueryResult } from "@/lib/cost-data/types";
import { money } from "./format";

export const PALETTE = ["#4f7cff", "#22b07d", "#f2a93b", "#e5546b", "#8b6cf6", "#2bb3c0", "#d9733f", "#6f8f2f", "#c45ab3", "#7a8699", "#3d9cf5", "#b0a13a"];

export interface ChartForecastDay {
  date: string;
  cost: number;
  low: number;
  high: number;
}
export interface ChartAnnotation {
  id: string;
  date: string;
  text: string;
}

/**
 * Stacked daily bars per group (cost explorer, saved reports, dashboards).
 * Optional month-end forecast (outlined bars with an 80% whisker, after or on
 * top of the actual days) and dated annotations (dashed markers).
 */
export function StackedChart({ r, label = "group", forecast, annotations }: { r: CostQueryResult; label?: string; forecast?: ChartForecastDay[]; annotations?: ChartAnnotation[] }) {
  const colour = new Map(r.groups.map((g, i) => [g.group, PALETTE[i % PALETTE.length]!]));
  const byDate = new Map<string, { group: string; cost: number }[]>();
  for (const row of r.rows) byDate.set(row.date, [...(byDate.get(row.date) ?? []), row]);
  const fc = new Map((forecast ?? []).map((f) => [f.date, f]));
  const dates = [...r.dates, ...(forecast ?? []).map((f) => f.date).filter((d) => !r.dates.includes(d))];
  const dayTotals = dates.map((d) => (byDate.get(d) ?? []).reduce((s, x) => s + Math.max(0, x.cost), 0));
  const max = Math.max(0, ...dayTotals, ...(forecast ?? []).map((f) => f.high));
  const W = 720;
  const H = 220;
  const bw = W / Math.max(1, dates.length);
  const yOf = (v: number) => H - (max > 0 ? (Math.max(0, v) / max) * (H - 4) : 0);
  const notes = (annotations ?? []).filter((a) => dates.includes(a.date));
  const last = dates[dates.length - 1];
  return (
    <figure className="cost-chart">
      <svg viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label={`Daily cost by ${label}, ${dates[0]} to ${last}${forecast?.length ? `, with a forecast from ${forecast[0]!.date}` : ""}${notes.length ? `, ${notes.length} note(s)` : ""}`}>
        {dates.map((d, i) => {
          let y = H;
          const f = fc.get(d);
          return (
            <g key={d}>
              {(byDate.get(d) ?? []).map((x) => {
                const h = max > 0 ? (Math.max(0, x.cost) / max) * (H - 4) : 0;
                y -= h;
                return (
                  <rect key={x.group} x={i * bw + 1} y={y} width={Math.max(1, bw - 2)} height={h} fill={colour.get(x.group) ?? "#999"}>
                    <title>{`${d} · ${x.group}: ${money(x.cost, r.currency)}`}</title>
                  </rect>
                );
              })}
              {f && (
                <g className="forecast-bar">
                  <rect x={i * bw + 1} y={yOf(f.cost)} width={Math.max(1, bw - 2)} height={H - yOf(f.cost)} fill="none" stroke="currentColor" strokeOpacity="0.55" strokeDasharray="3 2">
                    <title>{`${d} · forecast ${money(f.cost, r.currency)} (80%: ${money(f.low, r.currency)} to ${money(f.high, r.currency)})`}</title>
                  </rect>
                  {f.high > f.low && <line x1={i * bw + bw / 2} x2={i * bw + bw / 2} y1={yOf(f.high)} y2={yOf(f.low)} stroke="currentColor" strokeOpacity="0.45" />}
                </g>
              )}
              {(i === 0 || i === dates.length - 1 || i % Math.ceil(dates.length / 6) === 0) && (
                <text x={i * bw + bw / 2} y={H + 14} fontSize="10" textAnchor="middle" fill="currentColor" opacity="0.6">
                  {d.slice(5)}
                </text>
              )}
            </g>
          );
        })}
        {notes.map((a) => {
          const x = dates.indexOf(a.date) * bw + bw / 2;
          return (
            <g key={a.id} className="annotation-marker">
              <line x1={x} x2={x} y1={8} y2={H} stroke="#e5546b" strokeDasharray="4 3" />
              <circle cx={x} cy={6} r={4} fill="#e5546b">
                <title>{`${a.date}: ${a.text}`}</title>
              </circle>
            </g>
          );
        })}
      </svg>
      <figcaption className="cost-legend">
        {r.groups.map((g) => (
          <span key={g.group} className="chip">
            <span className="swatch" style={{ background: colour.get(g.group) }} aria-hidden="true" />
            {g.group}
          </span>
        ))}
        {forecast?.length ? (
          <span className="chip">
            <span className="swatch swatch-forecast" aria-hidden="true" />
            Forecast
          </span>
        ) : null}
        {notes.length ? (
          <span className="chip">
            <span className="swatch" style={{ background: "#e5546b" }} aria-hidden="true" />
            Note
          </span>
        ) : null}
      </figcaption>
    </figure>
  );
}

/** Simple line chart for a daily series (unit costs). Gaps (null) break the line. */
export function LineChart({ points, label, format }: { points: { x: string; y: number | null }[]; label: string; format: (n: number) => string }) {
  const W = 720;
  const H = 180;
  const ys = points.map((p) => p.y).filter((y): y is number => y !== null);
  const max = Math.max(0, ...ys);
  const min = Math.min(max, ...ys);
  const span = max - min || max || 1;
  const step = W / Math.max(1, points.length - 1);
  const segs: string[] = [];
  let cur = "";
  points.forEach((p, i) => {
    if (p.y === null) {
      if (cur) segs.push(cur);
      cur = "";
      return;
    }
    const y = H - 6 - ((p.y - min) / span) * (H - 12);
    cur += `${cur ? "L" : "M"}${(i * step).toFixed(1)},${y.toFixed(1)}`;
  });
  if (cur) segs.push(cur);
  return (
    <figure className="cost-chart">
      <svg viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label={`${label}, ${points[0]?.x ?? ""} to ${points[points.length - 1]?.x ?? ""}; range ${ys.length ? `${format(min)} to ${format(max)}` : "no data"}`}>
        {segs.map((d, i) => (
          <path key={i} d={d} fill="none" stroke="#4f7cff" strokeWidth="2" />
        ))}
        {points.map((p, i) =>
          p.y === null ? null : (
            <circle key={p.x} cx={i * step} cy={H - 6 - ((p.y - min) / span) * (H - 12)} r="2.5" fill="#4f7cff">
              <title>{`${p.x}: ${format(p.y)}`}</title>
            </circle>
          )
        )}
        {points.map((p, i) =>
          i === 0 || i === points.length - 1 || i % Math.ceil(points.length / 6) === 0 ? (
            <text key={`t${p.x}`} x={i * step} y={H + 14} fontSize="10" textAnchor="middle" fill="currentColor" opacity="0.6">
              {p.x.slice(5)}
            </text>
          ) : null
        )}
      </svg>
    </figure>
  );
}
