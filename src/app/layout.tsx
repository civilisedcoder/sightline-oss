import type { Metadata } from "next";
import { TITLE_TEMPLATE } from "@/lib/page-titles";
import "./globals.css";
import "./product.css";

export const metadata: Metadata = {
  title: { default: "Sightline — AI FinOps agent", template: TITLE_TEMPLATE },
  description:
    "Sightline is an AI FinOps agent you deploy in your own AWS account. It finds and verifies savings from real billing data, read-only.",
};

// Apply saved/OS theme before paint to avoid a flash.
const themeScript = `try{var t=localStorage.getItem("sightline-theme");if(!t){t=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"}document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
