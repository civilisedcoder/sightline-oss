"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  ["/admin/access", "Access & SSO"],
  ["/admin/users", "Users"],
  ["/admin/api-keys", "API keys"],
  ["/admin/notifications", "Notifications"],
  ["/admin/integrations", "Jira"],
  ["/admin/schedule", "Schedule"],
  ["/admin/pricing", "Pricing data"],
  ["/admin/audit", "Audit log"],
] as const;

export function AdminNav() {
  const path = usePathname();
  return (
    <nav className="admin-tabs" aria-label="Admin sections">
      {TABS.map(([href, label]) => (
        <Link key={href} href={href} className={path === href ? "tab active" : "tab"} aria-current={path === href ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
