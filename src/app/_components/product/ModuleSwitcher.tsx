"use client";

import Link from "next/link";
import { ACTIVE_MODULES, type ModuleId } from "@/lib/modules/registry";

/**
 * Top-level module switcher (Overview · AWS · LLM). Links in the app; buttons
 * in the demo (pass onSelect).
 */
export function ModuleSwitcher({
  current,
  onSelect,
}: {
  current: ModuleId | "home";
  onSelect?: (id: ModuleId | "home") => void;
}) {
  const items: { id: ModuleId | "home"; label: string; href: string; icon: string }[] = [
    { id: "home", label: "Home", href: "/app", icon: "◈" },
    ...ACTIVE_MODULES.map((m) => ({ id: m.id, label: m.shortName, href: m.overviewPath, icon: m.icon })),
  ];
  return (
    <nav className="module-switcher" aria-label="Modules">
      {items.map((it) => {
        const active = it.id === current;
        const cls = active ? "module-tab active" : "module-tab";
        const inner = (
          <>
            <span aria-hidden="true">{it.icon}</span>
            {it.label}
          </>
        );
        return onSelect ? (
          <button key={it.id} type="button" className={cls} aria-pressed={active} onClick={() => onSelect(it.id)}>
            {inner}
          </button>
        ) : (
          <Link key={it.id} href={it.href} className={cls} aria-current={active ? "page" : undefined}>
            {inner}
          </Link>
        );
      })}
    </nav>
  );
}
