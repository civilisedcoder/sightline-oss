import type { NextConfig } from "next";
import { legacyRedirects } from "./src/lib/modules/redirects";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Pre-module routes (/findings, /ai-spend, …) move into /aws/* and /llm/*.
  async redirects() {
    return legacyRedirects();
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
