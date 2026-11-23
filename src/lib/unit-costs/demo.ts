import type { Points } from "./unit-costs";

/** Deterministic demo business volume (orders/day, weekday-heavy) for the demo mode. */
export function demoUnitPoints(dates: string[]): Points {
  const out: Points = {};
  dates.forEach((d, i) => {
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    out[d] = Math.round((wd === 0 || wd === 6 ? 900 : 1400) * (1 + ((i * 5) % 9) / 100));
  });
  return out;
}
