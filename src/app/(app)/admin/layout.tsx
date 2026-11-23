import type { Metadata } from "next";
import { AdminNav } from "@/app/_components/admin/AdminNav";
import { PAGE_TITLES } from "@/lib/page-titles";

export const metadata: Metadata = { title: PAGE_TITLES["/admin"] };

/** Admin area (middleware and every admin API require the admin role). */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="page">
      <header className="page-head">
        <h1>Admin</h1>
        <p className="muted">Access, notifications, integrations, schedule and the audit log. Admin role required.</p>
      </header>
      <AdminNav />
      {children}
    </div>
  );
}
