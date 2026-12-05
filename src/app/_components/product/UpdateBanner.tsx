"use client";

import Link from "next/link";
import { useState } from "react";
import { useAbout } from "./about-client";

const KEY = "sightline-update-dismissed";

/** Admin-only notice when a newer release is published for this edition. Dismissed per version. */
export function UpdateBanner() {
  const a = useAbout();
  // Read lazily: nothing renders before /api/about answers, so there is no hydration mismatch.
  const [dismissed, setDismissed] = useState<string | null>(() => {
    try {
      return typeof window === "undefined" ? null : localStorage.getItem(KEY);
    } catch {
      return null;
    }
  });
  const latest = a?.update.latest;
  // /api/about returns the update source only to admins.
  const admin = a?.update.source !== undefined;
  if (!admin || !a?.update.updateAvailable || !latest || dismissed === latest.version) return null;
  return (
    <div className="notice update-banner" role="status">
      <strong>Sightline {latest.version} is available</strong> (you run {a.build.version}
      {a.update.channel === "enterprise" ? ", Enterprise" : ""}). New image: <code>{latest.image}:{latest.version}</code>.{" "}
      <a href={latest.notesUrl} target="_blank" rel="noreferrer">
        Release notes
      </a>{" "}
      · <Link href="/about">Upgrade steps</Link> · <Link href="/docs/upgrading">Upgrading guide</Link>{" "}
      <button
        type="button"
        className="link-button small"
        onClick={() => {
          try {
            localStorage.setItem(KEY, latest.version);
          } catch {}
          setDismissed(latest.version);
        }}
      >
        Dismiss
      </button>
    </div>
  );
}
