"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PLATFORM_SIDEBAR_NAV, activeNavHref, moduleForPath } from "@/lib/modules/registry";
import { eeFeatureForPath } from "@/lib/licensing/features";
import { IS_ENTERPRISE_BUILD } from "@/app/_components/plugins/EeSlot";
import { Logo } from "./Logo";
import { ModuleSwitcher } from "./ModuleSwitcher";
import { ThemeToggle } from "./ThemeToggle";
import { shortEdition, useAbout } from "./about-client";

/** Enterprise pages (see EE_CATALOG) are only linked from builds that include ee/. */
const inThisBuild = (href: string) => IS_ENTERPRISE_BUILD || eeFeatureForPath(href) === null;

/** Sidebar for the authenticated app: module switcher, then the module's own nav. */
export function AppSidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const mod = moduleForPath(pathname);
  // Platform pages (/app, /setup, /ask, /account, /admin) belong to no module:
  // show the Home nav there so the sidebar is never empty below the switcher.
  const section = mod ?? PLATFORM_SIDEBAR_NAV;
  const activeHref = activeNavHref(section, pathname);
  const about = useAbout();
  // Phones and small tablets: the navigation is collapsed behind a Menu button so
  // the page content starts at the top instead of below a long stack of links.
  const [menuOpen, setMenuOpen] = useState(false);
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    setMenuOpen(false);
  }
  const [me, setMe] = useState<{ role: string; email?: string; via?: string } | null>(null);
  useEffect(() => {
    fetch("/api/auth/me", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(setMe)
      .catch(() => setMe(null));
  }, []);
  return (
    <aside className={menuOpen ? "sidebar menu-open" : "sidebar"}>
      <Link href="/app" className="sidebar-brand">
        <Logo />
      </Link>
      <button
        type="button"
        className="sidebar-menu-toggle"
        aria-expanded={menuOpen}
        aria-controls="sidebar-nav"
        onClick={() => setMenuOpen((o) => !o)}
      >
        <span aria-hidden="true">{menuOpen ? "✕" : "☰"}</span> {menuOpen ? "Close" : "Menu"}
      </button>
      <div className="sidebar-body" id="sidebar-nav">
      <ModuleSwitcher current={mod?.id ?? "home"} />
      <nav aria-label={`${section.name} navigation`}>
        <p className="side-heading">{section.name}</p>
        <ul>
          {section.nav
              .filter((item) => inThisBuild(item.href))
              .filter((item) => item.href !== "/admin" || me?.role === "admin")
              .filter((item) => item.href !== "/account" || me?.via === "password")
              .map((item) => {
              const active = item.href === activeHref;
              return (
                <li key={item.href}>
                  <Link href={item.href} className={active ? "side-link active" : "side-link"} aria-current={active ? "page" : undefined}>
                    <span className="side-icon" aria-hidden="true">
                      {item.icon}
                    </span>
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      <div className="sidebar-foot">
        {mod && inThisBuild("/ask") && (
          <Link href="/ask" className={pathname === "/ask" ? "side-link active" : "side-link"} aria-current={pathname === "/ask" ? "page" : undefined}>
            <span className="side-icon" aria-hidden="true">?</span>Ask Sightline
          </Link>
        )}
        <Link href="/docs" className="side-link">Documentation</Link>
        {mod && (
        <Link href="/setup?pick=1" className={pathname === "/setup" ? "side-link active" : "side-link"} aria-current={pathname === "/setup" ? "page" : undefined}>
          <span className="side-icon" aria-hidden="true">✚</span>Set up a module
        </Link>
        )}
        {mod && me?.role === "admin" && (
          <Link href="/admin" className={pathname.startsWith("/admin") ? "side-link active" : "side-link"} aria-current={pathname.startsWith("/admin") ? "page" : undefined}>
            <span className="side-icon" aria-hidden="true">⚙</span>Admin
          </Link>
        )}
        {mod && me?.via === "password" && (
          <Link href="/account" className={pathname === "/account" ? "side-link active" : "side-link"} aria-current={pathname === "/account" ? "page" : undefined}>
            <span className="side-icon" aria-hidden="true">☺</span>Your account
          </Link>
        )}
        {me && (
          <p className="muted small">
            {me.email ?? "Local admin"} · {me.role}
          </p>
        )}
        <button
          type="button"
          className="link-button small"
          onClick={() => {
            void fetch("/api/auth/logout", { method: "POST" }).finally(() => {
              router.push("/login");
              router.refresh();
            });
          }}
        >
          Log out
        </button>
        <ThemeToggle />
        {about && (
          <Link href="/about" className={pathname === "/about" ? "side-version active" : "side-version"} aria-current={pathname === "/about" ? "page" : undefined} title={`Sightline ${about.build.version}${about.build.commit ? ` (${about.build.commit})` : ""}, ${about.edition.label}`}>
            <span className="mono">v{about.build.version}</span> · {shortEdition(about)}
            {about.update.updateAvailable && about.update.latest && (
              <span className="update-badge" aria-label={`Update available: ${about.update.latest.version}`}>
                {about.update.latest.version} available
              </span>
            )}
          </Link>
        )}
      </div>
          </div>
</aside>
  );
}
