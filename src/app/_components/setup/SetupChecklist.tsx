"use client";

import Link from "next/link";
import type { ChecklistItem } from "@/lib/setup/state";

/** Setup progress card (Home and module settings). */
export function SetupChecklist({
  items,
  module,
  title = "Setup progress",
  href = "/setup",
  onOpen,
  always = false,
}: {
  items: ChecklistItem[];
  module?: "aws" | "llm";
  title?: string;
  href?: string;
  onOpen?: () => void;
  /** Keep the "open guide" link even when everything is done (settings pages). */
  always?: boolean;
}) {
  const shown = module ? items.filter((i) => i.module === module) : items;
  if (shown.length === 0) return null;
  const done = shown.filter((i) => i.done).length;
  const pct = Math.round((done / shown.length) * 100);
  return (
    <section className="panel setup-card" aria-labelledby={`setup-card-${module ?? "all"}`} data-testid="setup-checklist">
      <div className="setup-card-head">
        <h2 className="panel-title" id={`setup-card-${module ?? "all"}`}>
          {title}
        </h2>
        <span className="muted small">
          {done} of {shown.length} done
        </span>
      </div>
      <div className="setup-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${title}: ${pct}%`}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <ul className="setup-checklist">
        {shown.map((i) => (
          <li key={i.id} className={i.done ? "done" : ""}>
            <span className="check-mark" aria-hidden="true">
              {i.done ? "✓" : "○"}
            </span>
            <span>
              {i.label}
              {i.optional && <span className="muted small"> (optional)</span>}
              <span className="sr-only">{i.done ? " (done)" : " (to do)"}</span>
            </span>
          </li>
        ))}
      </ul>
      {(done < shown.length || always) &&
        (onOpen ? (
          <button type="button" className="button small" onClick={onOpen}>
            {done < shown.length ? "Continue setup" : "Open setup guide"}
          </button>
        ) : (
          <Link href={href} className="button small">
            {done < shown.length ? "Continue setup" : "Open setup guide"}
          </Link>
        ))}
    </section>
  );
}
