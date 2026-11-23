"use client";

import Link from "next/link";
import { getModule } from "@/lib/modules/registry";
import type { SetupOverview } from "./types";

/** /setup: pick which module to set up. Each guide is independent. */
export function SetupPicker({
  overview,
  onToggle,
  onOpen,
  busy = false,
}: {
  overview: SetupOverview;
  onToggle?: (id: "aws" | "llm", enabled: boolean) => void;
  /** Demo: open the walkthrough instead of navigating. */
  onOpen?: (id: "aws" | "llm") => void;
  busy?: boolean;
}) {
  return (
    <div className="module-grid setup-picker">
      {overview.modules.map((m) => {
        const mod = getModule(m.id)!;
        const done = m.checklist.filter((i) => i.done).length;
        const label = m.completed ? "Set up" : m.enabled ? "In progress" : "Not set up";
        const cta = m.completed ? "Review guide" : m.enabled ? "Continue guide" : `Set up ${mod.shortName}`;
        return (
          <article key={m.id} className={`module-card${m.enabled ? " selected" : ""}`} data-testid={`setup-${m.id}`}>
            <div className="module-card-head">
              <span className="module-icon" aria-hidden="true">
                {mod.icon}
              </span>
              <h2 className="h3">{mod.name}</h2>
              <span className={`badge${m.completed ? " ok" : ""}`}>{label}</span>
            </div>
            <p className="muted small">{mod.tagline}</p>
            <p className="small">
              {done} of {m.checklist.length} steps done{m.id === "llm" ? " · works without the AWS module" : ""}
            </p>
            <div className="wizard-row wrap">
              {onOpen ? (
                <button type="button" className="button primary small" onClick={() => onOpen(m.id)}>
                  {cta}
                </button>
              ) : (
                <Link className="button primary small" href={m.href}>
                  {cta}
                </Link>
              )}
              {onToggle && m.enabled && (
                <button type="button" className="link-button small" disabled={busy} onClick={() => onToggle(m.id, false)}>
                  Disable {mod.shortName}
                </button>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
