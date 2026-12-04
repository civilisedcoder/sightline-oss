import { Logo } from "@/app/_components/product/Logo";
import { ThemeToggle } from "@/app/_components/product/ThemeToggle";
import Link from "next/link";

/** Centred product sign-in shell for first-run setup and login. */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="auth-shell">
      <header className="auth-top">
        <Logo />
        <ThemeToggle />
      </header>
      <main id="main" className="auth-main">
        {children}
      </main>
      <footer className="auth-foot muted small">
        <Link href="/docs">Documentation</Link> · <Link href="/docs/api/explorer">API explorer</Link>
      </footer>
    </div>
  );
}
