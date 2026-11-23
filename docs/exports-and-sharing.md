# PDF exports and dashboard share links

Sightline can export any saved report or dashboard as a PDF, and an admin can
publish a dashboard as a read-only link for people who don't have a Sightline
login (finance, leadership, a customer). Both are built on the same **export
snapshot**: the numbers behind each widget, worked out once and frozen as JSON.

## PDF export

- **Where:** "Download PDF" on a report (`/aws/reports?id=…`, respects the Demo
  data toggle) and on a dashboard (`/aws/dashboards?id=…`).
- **Who:** viewer and above (`GET /api/reports/<id>/pdf`,
  `GET /api/dashboards/<id>/pdf`; add `?demo=1` for sample data). Each download is
  in the audit log (`export.pdf`).
- **What's in it** (A4, one section per widget):
  - **Report:** name, range (start, end exclusive), metric, group-by and data
    source; the total; the month-end forecast and 80% range when the report has
    one; a daily stacked bar chart (top 5 groups plus "Other"); a table of the
    top 15 groups plus "Other" with cost and share, ending with the total; notes
    in range.
  - **Unit cost:** last 30 complete UTC days (the Unit costs page default), cost
    per unit overall and per month, and how many days had cost but no unit value.
  - **Showback:** last calendar month (the Showback page default), direct,
    shared and total per team plus unassigned values, and whether it reconciles.
  - Data-source warnings, and a banner when any section uses sample data.
- **Accuracy:** the table and chart are cut from the same cost query as the
  in-app view, so the rows and the "Other" line always add up to the total.
  Credits (negative costs) count in the totals and table but aren't drawn in the
  chart; the PDF says so when this applies.
- **Failures:** a widget that can't load (deleted report, no cost source
  connected) becomes a short message in its section; the rest still export.
  Internal error details are never written into the file.
- **Cost:** a report PDF runs the same queries as opening the report (one cost
  query, plus one for the forecast when enabled). A dashboard PDF runs one per
  widget. Cost Explorer bills about $0.01 per request; CUR/Athena bills by data
  scanned.
- **Implementation:** a small built-in PDF writer (`src/lib/exports/pdf.ts`) with
  the standard Helvetica fonts, so there is no new dependency and no headless
  browser. Text is WinAnsi; characters outside it become "?" (arrows and a few
  symbols get ASCII stand-ins).

## Share links (external dashboard sharing)

- **Who:** admin only. A link puts cost data outside Sightline's login, so it
  is treated like an integration setting (`GET/POST /api/dashboards/<id>/shares`,
  `PUT/DELETE /api/dashboards/<id>/shares/<shareId>`).
- **Create:** "Share outside Sightline" on a dashboard. Choose an expiry of
  1-90 days (default 30) and whether to include report notes (off by default,
  as notes are often internal). Sightline takes a snapshot and shows the link
  **once**: `https://<your Sightline>/share/<token>`. The token is 32 random
  bytes (base64url); only its SHA-256 hash is stored, so the link can't be
  recovered from the database or the share list.
- **View:** anyone with the link sees the snapshot at `/share/<token>` and can
  download it as a PDF (`/api/share/<token>/pdf`). No session is created and
  nothing else in Sightline is reachable. Responses send
  `Referrer-Policy: no-referrer` (the token is in the URL),
  `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store`.
- **No cost queries:** opening a link reads the stored snapshot. It never calls
  Cost Explorer or Athena, so link traffic can't run up query charges.
- **Freshness:** the page shows when the snapshot was generated. "Refresh"
  regenerates it behind the same link and expiry. Old snapshots don't update
  on their own.
- **Revoke:** takes effect at once and deletes the snapshot. Deleting a dashboard
  revokes all its links. Expired links stop working at `expiresAt`. Revoked and
  expired records stay in the list for 30 days and are then pruned, with their
  snapshots.
- **Limits:** up to 10 active links per dashboard; a snapshot can be up to 512 KB
  (about a year of daily data across a full dashboard).
- **Audit:** `share.created` (expiry, notes included, demo), `share.refreshed`,
  `share.revoked`, and dashboard deletion records how many links were revoked.
- **Deployment note:** a link only works for people who can reach your Sightline
  URL. In-account deployments behind a VPN or private ALB stay private to that
  network, which is often what you want. Set `SIGHTLINE_PUBLIC_URL` so links use
  your public hostname rather than the request's host.

## Scheduled PDF attachments

- **Where:** weekly/monthly scheduled report sends and **Send now**. The same A4
  PDF as "Download PDF" (same snapshot + renderer) is generated once per send.
- **Email only:** SMTP and SES attach `Sightline-<slug>-report.pdf`. SESv2 uses
  Simple content with `Attachments` when a PDF is present (plain Simple when not).
  Slack, Teams and generic webhooks stay text + link; they get one extra line
  ("PDF available in Sightline…") because incoming webhooks cannot attach files.
- **Opt-out:** `schedule.attachPdf: false` (default is on). No separate UI toggle.
- **Failures:** if PDF generation fails, the text email still goes out (error
  logged without secrets). If the PDF is over 8 MB, the attachment is skipped and
  the body notes that the file was too large — open the report link instead.
- **Audit:** a successful attach writes `export.pdf` with `via: "scheduled"`
  (same action as a manual download). Channel delivery still audits `notify.sent`
  / `report.sent` as before.

## Not yet

- Share links for single reports (share a one-widget dashboard instead), and
  password-protected or email-restricted links.
- Automatic snapshot refresh on a schedule.
- Non-Latin text in PDFs (needs an embedded font).
