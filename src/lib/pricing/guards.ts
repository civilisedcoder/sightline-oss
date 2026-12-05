/**
 * Sanity guards for a sync. A source (one offer file for one region, or the
 * feed) is rejected, and its last good prices kept, when:
 *  - more than `maxChangedPct` % of the prices it shares with the baseline
 *    moved by more than `changeThresholdPct` %, or
 *  - any single price moved more than 10x either way (a unit or parse error), or
 *  - a required SKU is missing, or more than `maxMissingPct` % of the
 *    baseline's SKUs disappeared.
 * The baseline is the last good synced value, else the bundled one.
 */
export interface GuardConfig {
  maxChangedPct: number;
  changeThresholdPct: number;
  maxMissingPct: number;
}

export const DEFAULT_GUARDS: GuardConfig = { maxChangedPct: 20, changeThresholdPct: 25, maxMissingPct: 20 };

export interface GuardOutcome {
  ok: boolean;
  reasons: string[];
  compared: number;
  changed: number;
  added: number;
  missing: number;
}

/** Minimum overlap before the changed-fraction rule applies (tiny sources are judged on the 10x rule only). */
const MIN_COMPARED = 5;

export function checkSource(
  next: Readonly<Record<string, number>>,
  baseline: Readonly<Record<string, number>>,
  cfg: GuardConfig,
  required: readonly string[] = []
): GuardOutcome {
  const reasons: string[] = [];
  let compared = 0;
  let changed = 0;
  let added = 0;
  const absurd: string[] = [];
  for (const [k, v] of Object.entries(next)) {
    const old = baseline[k];
    if (old === undefined) {
      added++;
      continue;
    }
    compared++;
    if (old > 0 && Math.abs(v - old) / old > cfg.changeThresholdPct / 100) changed++;
    if (old > 0 && (v / old > 10 || v / old < 0.1)) absurd.push(k);
  }
  const baseKeys = Object.keys(baseline);
  const missing = baseKeys.filter((k) => next[k] === undefined).length;
  if (absurd.length) reasons.push(`${absurd.length} price(s) changed more than 10x (e.g. ${absurd[0]})`);
  if (compared >= MIN_COMPARED && changed / compared > cfg.maxChangedPct / 100)
    reasons.push(`${changed} of ${compared} prices (${Math.round((changed / compared) * 100)}%) moved more than ${cfg.changeThresholdPct}% (limit ${cfg.maxChangedPct}%)`);
  const req = required.filter((k) => next[k] === undefined);
  if (req.length) reasons.push(`${req.length} required SKU(s) missing (e.g. ${req[0]})`);
  if (baseKeys.length >= MIN_COMPARED && missing / baseKeys.length > cfg.maxMissingPct / 100)
    reasons.push(`${missing} of ${baseKeys.length} known SKUs missing (limit ${cfg.maxMissingPct}%)`);
  if (!Object.keys(next).length) reasons.push("no prices parsed");
  return { ok: reasons.length === 0, reasons, compared, changed, added, missing };
}
