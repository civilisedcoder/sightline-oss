import Link from "next/link";
import { Logo } from "@/app/_components/product/Logo";
import { ThemeToggle } from "@/app/_components/product/ThemeToggle";

/** Public documentation pages (docs and the API explorer). No data fetching, no API calls. */
export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="site-header">
        <div className="site-inner">
          <Link href="/docs" className="brand-link" aria-label="Sightline documentation">
            <Logo />
          </Link>
          <nav aria-label="Documentation" className="site-nav">
            <Link href="/docs">Docs</Link>
            <Link href="/docs/api">API reference</Link>
            <Link href="/docs/api/explorer">API explorer</Link>
          </nav>
          <div className="site-actions">
            <ThemeToggle />
            <Link href="/" className="button small">
              Sign in
            </Link>
          </div>
        </div>
      </header>
      {children}
      <footer className="site-footer">
        <div className="site-inner">
          <Logo size={18} />
          <span className="muted small">AI FinOps agent for AWS · read-only · runs in your account</span>
          <span className="muted small">
            <Link href="/docs">Documentation</Link> · <Link href="/docs/api/explorer">API explorer</Link> · <Link href="/">Sign in</Link>
          </span>
        </div>
      </footer>
    </>
  );
}
