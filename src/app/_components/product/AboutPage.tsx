"use client";

import Link from "next/link";
import { useState } from "react";
import { publishAbout, useAbout, type AboutInfo } from "./about-client";

const utc = (s?: string | null) => (s ? s.replace("T", " ").slice(0, 16) + " UTC" : "–");

function upgradeSteps(a: AboutInfo, version: string) {
  const image = a.update.latest?.image ?? a.update.image;
  const chart = a.update.latest?.helmChart ?? a.update.helmChart;
  const ee = a.update.channel === "enterprise";
  return [
    {
      title: "Docker Compose (published image)",
      body: `./scripts/upgrade.sh ${version}   # backs up Postgres, pins SIGHTLINE_IMAGE=${image}:${version} in .env, pulls, restarts\n# or by hand: set SIGHTLINE_IMAGE=${image}:${version} in .env, back up, then\ndocker compose pull sightline && docker compose up -d`,
    },
    {
      title: "Docker Compose (built from source)",
      body: `./scripts/upgrade.sh --source v${version}   # backs up, checks out the tag, rebuilds, restarts\n# or by hand:\ngit fetch --tags && git checkout v${version}\nSIGHTLINE_BUILD_SHA=$(git rev-parse --short HEAD) docker compose up -d --build`,
    },
    { title: "Helm", body: `helm upgrade sightline ${chart} --version ${version} -n sightline --reuse-values${ee ? ` --set image.repository=${image}` : ""}\nkubectl -n sightline rollout status deploy/sightline` },
    { title: "Kubernetes manifests", body: `kubectl -n sightline set image deployment/sightline sightline=${image}:${version}\nkubectl -n sightline rollout status deployment/sightline` },
  ];
}

export function AboutPage() {
  const a = useAbout();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!a) return <div className="page"><p className="muted">Loading…</p></div>;
  const admin = a.update.source !== undefined;
  const latest = a.update.latest;
  const e = a.edition;
  const check = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch("/api/admin/updates/check", { method: "POST" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.detail ?? j.error ?? `Request failed (${r.status})`);
      publishAbout(j as AboutInfo);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="page">
      <header className="page-head">
        <h1>About Sightline</h1>
      </header>
      <section className="panel">
        <h2 className="panel-title">Version and licence</h2>
        <dl className="about-grid">
          <dt>Version</dt>
          <dd className="mono">{a.build.version}</dd>
          <dt>Commit</dt>
          <dd className="mono">{a.build.commit ?? "not recorded"}</dd>
          <dt>Built</dt>
          <dd>{a.build.buildDate ? utc(a.build.buildDate) : "not recorded"}</dd>
          <dt>Edition</dt>
          <dd>{e.label}</dd>
          <dt>Licence</dt>
          <dd>{e.licence}</dd>
          {e.edition === "enterprise" && (
            <>
              {e.licensee && (
                <>
                  <dt>Licensed to</dt>
                  <dd>{e.licensee}</dd>
                </>
              )}
              {e.tier && (
                <>
                  <dt>Tier</dt>
                  <dd>{e.tier}</dd>
                </>
              )}
              <dt>Expires</dt>
              <dd>{e.expiresAt ? utc(e.expiresAt) : "–"}</dd>
              <dt>Seats</dt>
              <dd>{e.maxAccounts ? `${e.maxAccounts} AWS accounts` : "Unlimited"}</dd>
            </>
          )}
          {e.build === "enterprise" && e.edition !== "enterprise" && (
            <>
              <dt>Licence status</dt>
              <dd>{e.licenceState === "none" ? "No licence installed: Community features only." : `Licence ${e.licenceState}: Community features only.`}</dd>
            </>
          )}
          <dt>Prices in use</dt>
          <dd>
            <span className="mono">{a.pricing.version}</span> ({a.pricing.source === "synced" ? `AWS Price List as of ${a.pricing.asOf}` : `bundled with this build, ${a.pricing.asOf}`})
          </dd>
        </dl>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Updates</h2>
          {admin && a.update.enabled && (
            <button type="button" className="button" onClick={check} disabled={busy}>
              {busy ? "Checking…" : "Check now"}
            </button>
          )}
        </div>
        {err && <div className="notice error">{err}</div>}
        {!a.update.enabled ? (
          <p className="muted small">Update checks are off (SIGHTLINE_UPDATE_CHECK=off).</p>
        ) : latest ? (
          a.update.updateAvailable ? (
            <div className="notice">
              <strong>Sightline {latest.version} is available</strong> for the {a.update.channel === "enterprise" ? "Enterprise" : "Community"} edition
              {latest.publishedAt ? `, released ${latest.publishedAt.slice(0, 10)}` : ""}.{" "}
              <a href={latest.notesUrl} target="_blank" rel="noreferrer">
                Release notes
              </a>
            </div>
          ) : (
            <p className="small">You are on the latest {a.update.channel === "enterprise" ? "Enterprise" : "Community"} release ({latest.version}).</p>
          )
        ) : (
          <p className="muted small">No release information yet.</p>
        )}
        <p className="muted small">
          {a.update.channel === "enterprise" ? "Enterprise builds check the Sightline Enterprise release feed" : (
            <>
              Community builds check{" "}
              <a href={a.update.releasesUrl ?? "#"} target="_blank" rel="noreferrer">
                GitHub releases
              </a>
            </>
          )}{" "}
          about once a week (last checked {utc(a.update.checkedAt)}). The check is a plain download of the latest release; nothing about this installation is sent. Images: <code>{a.update.image}</code>.
        </p>
        {admin && a.update.error && <p className="muted small">Last check failed: {a.update.error}</p>}
        {admin && a.update.placeholder && <p className="muted small">SIGHTLINE_UPDATE_URL is not set: set it to the release feed URL from your Sightline Enterprise welcome pack.</p>}
      </section>

      {admin && (
        <section className="panel upgrade-steps">
          <h2 className="panel-title">How to upgrade{latest && a.update.updateAvailable ? ` to ${latest.version}` : ""}</h2>
          <p className="muted small">
            Back up the database first. Migrations run automatically when the new version starts; roll back by restoring the backup and the previous image tag. Full guide: <Link href="/docs/upgrading">Upgrading Sightline</Link>.
          </p>
          {upgradeSteps(a, latest?.version ?? a.build.version).map((s) => (
            <div key={s.title}>
              <h3 className="small">{s.title}</h3>
              <pre className="code-block">{s.body}</pre>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
