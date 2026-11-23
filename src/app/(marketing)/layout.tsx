import Link from "next/link";
import { Logo } from "@/app/_components/product/Logo";
import { ThemeToggle } from "@/app/_components/product/ThemeToggle";

/** Public marketing pages. No data fetching, no API calls. */
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="site-header">
        <div className="site-inner">
          <Link href="/" className="brand-link" aria-label="Sightline home">
            <Logo />
          </Link>
          <nav aria-label="Site" className="site-nav">
            <Link href="/product">Product</Link>
            <Link href="/docs">Docs</Link>
            <Link href="/#why">Why in-account</Link>
            <Link href="/pricing">Pricing</Link>

            <Link href="/demo">Live demo</Link>
          </nav>
          <div className="site-actions">
            <ThemeToggle />
            <Link href="/login" className="button small">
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
            <Link href="/product">Product</Link> · <Link href="/docs">Documentation</Link> · <Link href="/pricing">Pricing</Link> · <Link href="/demo">Demo</Link> · <Link href="/login">Sign in</Link>
          </span>
        </div>
      </footer>
    </>
  );
}
