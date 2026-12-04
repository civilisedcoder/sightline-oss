import type { NextConfig } from "next";
import { legacyRedirects } from "./src/lib/modules/redirects";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The container image (Dockerfile) builds a self-contained server; `npm start` keeps the normal layout.
  ...(process.env.SIGHTLINE_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  // Pre-module routes (/findings, /ai-spend, …) move into /aws/* and /llm/*.
  async redirects() {
    return [
      ...legacyRedirects(),
      // Removed marketing pages: product and pricing live on the SignalCost website; docs stay here.
      { source: "/demo", destination: "/docs", permanent: false },
      { source: "/demo/:path*", destination: "/docs", permanent: false },
      { source: "/pricing", destination: "/docs", permanent: false },
      { source: "/product", destination: "/docs", permanent: false },
    ];
  },
  // Share links carry their token in the URL: never leak it in Referer, never cache or index.
  async headers() {
    return [
      {
        source: "/share/:token",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
    ];
  },
};

export default nextConfig;
