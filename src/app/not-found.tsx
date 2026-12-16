import Link from "next/link";
import { Logo } from "@/app/_components/product/Logo";

/** Branded 404 for unknown pages, missing docs pages and expired or invalid share links. */
export default function NotFound() {
  return (
    <main id="main" className="not-found">
      <div className="not-found-card">
        <Logo />
        <p className="not-found-code">404</p>
        <h1>Page not found</h1>
        <p className="muted">This page doesn&apos;t exist, or the link has expired or been revoked.</p>
        <div className="not-found-actions">
          <Link href="/app" className="button primary">
            Go to Overview
          </Link>
          <Link href="/docs" className="button">
            Documentation
          </Link>
        </div>
      </div>
    </main>
  );
}
