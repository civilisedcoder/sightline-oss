"use client";

import { useEffect, useState } from "react";

interface Link {
  issueKey: string;
  url: string;
}

let linksPromise: Promise<Record<string, Link>> | null = null;
function loadLinks(): Promise<Record<string, Link>> {
  linksPromise ??= fetch("/api/jira/issues", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : { links: {} }))
    .then((j: { links?: Record<string, Link> }) => j.links ?? {})
    .catch(() => ({}));
  return linksPromise;
}

/**
 * "Create Jira ticket": a person must click and then confirm. Shows the
 * linked issue instead when one exists (no duplicates).
 */
export function JiraButton({ kind, id }: { kind: "finding" | "opportunity"; id: string }) {
  const key = `${kind}:${id}`;
  const [link, setLink] = useState<Link | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void loadLinks().then((l) => live && setLink(l[key] ?? null));
    return () => {
      live = false;
    };
  }, [key]);
  if (link)
    return (
      <a className="button small" href={link.url} target="_blank" rel="noreferrer">
        Open {link.issueKey}
      </a>
    );
  const create = async () => {
    if (!window.confirm("Create a Jira ticket for this item? It will be visible to everyone with access to the Jira project.")) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/jira/issues", { method: "POST", headers: { "Content-Type": "application/json", "x-sightline-confirm": "create-ticket" }, body: JSON.stringify({ kind, id }) });
      const j = (await res.json()) as { link?: Link; error?: string };
      if (!res.ok || !j.link) throw new Error(j.error ?? `Failed (${res.status})`);
      linksPromise = null;
      setLink(j.link);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="jira-action">
      <button type="button" className="button small" disabled={busy} onClick={() => void create()}>
        {busy ? "Creating…" : "Create Jira ticket"}
      </button>
      {error && (
        <span className="small notice-inline" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
