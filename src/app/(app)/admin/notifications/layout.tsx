import type { Metadata } from "next";
import { PAGE_TITLES } from "@/lib/page-titles";

export const metadata: Metadata = { title: PAGE_TITLES["/admin/notifications"] };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
