"use client";

import { useEffect, useState } from "react";

export interface AboutInfo {
  build: { version: string; commit?: string; buildDate?: string };
  edition: { build: "community" | "enterprise"; edition: "community" | "enterprise"; label: string; licence: string; licenceState: string; licensee?: string; tier?: string; expiresAt?: string; maxAccounts?: number; enabledFeatures: number };
  update: {
    enabled: boolean;
    channel: "community" | "enterprise";
    current: string;
    updateAvailable: boolean;
    latest: null | { version: string; publishedAt?: string; notesUrl: string; image: string; helmChart?: string };
    checkedAt: string | null;
    image: string;
    helmChart: string;
    releasesUrl: string | null;
    source?: string;
    error?: string | null;
    placeholder?: boolean;
  };
  pricing: { version: string; source: "synced" | "bundled"; asOf: string };
}

// One request per page load, shared by the sidebar, the update banner and the About page.
let cached: Promise<AboutInfo | null> | null = null;
const listeners = new Set<(a: AboutInfo | null) => void>();

export function loadAbout(force = false): Promise<AboutInfo | null> {
  if (!cached || force)
    cached = fetch("/api/about", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<AboutInfo>) : null))
      .catch(() => null);
  return cached;
}

export function publishAbout(a: AboutInfo | null) {
  cached = Promise.resolve(a);
  listeners.forEach((l) => l(a));
}

export function useAbout(): AboutInfo | null {
  const [a, setA] = useState<AboutInfo | null>(null);
  useEffect(() => {
    let live = true;
    void loadAbout().then((x) => live && setA(x));
    listeners.add(setA);
    return () => {
      live = false;
      listeners.delete(setA);
    };
  }, []);
  return a;
}

export const shortEdition = (a: AboutInfo) => (a.edition.edition === "enterprise" ? "Enterprise" : a.edition.build === "enterprise" ? "Enterprise (unlicensed)" : "Community");
