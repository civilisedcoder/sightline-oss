import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAuthConfigured } from "@/lib/auth";
import { firstRunStatus } from "@/lib/auth/users";
import { FirstRunForm } from "./FirstRunForm";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata: Metadata = { title: "Set your admin password", robots: { index: false, follow: false } };

/** First-run: set the admin password. Once an admin exists this page only leads to /login. */
export default async function FirstRunPage() {
  const { needsSetup } = await firstRunStatus();
  if (!needsSetup) redirect("/login");
  return <FirstRunForm authConfigured={isAuthConfigured()} />;
}
