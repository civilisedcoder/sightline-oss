import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { describe, it } from "node:test";
import { cookieFor, freshStores, req } from "@/lib/platform/__tests__/helpers";
import { runnerFor, type QueryRunner } from "@/lib/allocation/service";
import { savePolicy, saveVirtualTag } from "@/lib/allocation/store";
import { saveMetric } from "@/lib/unit-costs/store";
import { hasEe } from "@/lib/plugins/ee";
import { addAnnotation } from "@/lib/reports/annotations";
import { deleteReport, saveDashboard, saveReport } from "@/lib/reports/store";
import { encodeWinAnsi, fitText, PdfDocument, textWidth, wrapText } from "../pdf";
import { pdfFilename, snapshotToPdf } from "../render-pdf";
import { dashboardSnapshot, formatMoney, formatUnitMoney, OTHER, reportSnapshot, TABLE_GROUPS, type ReportSection } from "../snapshot";
import { createShare, listAllShares, listShares, MAX_ACTIVE_PER_DASHBOARD, refreshShare, resolveShare, revokeDashboardShares, revokeShare } from "../shares";
import { CostQueryError, type CostQueryResult } from "@/lib/cost-data/types";

const demoRun = runnerFor({ demo: true } as never);
const now = new Date("2026-10-20T09:00:00Z");

/** Text drawn in a PDF: inflate each content stream and collect the (...) Tj strings. */
function pdfText(buf: Buffer): string[] {
  const out: string[] = [];
  const s = buf.toString("latin1");
  const re = /(?<!end)stream\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const len = Number(/\/Length (\d+)/.exec(s.slice(s.lastIndexOf("<<", m.index), m.index))![1]);
    const body = inflateSync(buf.subarray(start, start + len)).toString("latin1");
    for (const t of body.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)) out.push(t[1]!.replace(/\\([()\\])/g, "$1"));
  }
  return out;
}

/** Check the xref table: every object offset points at "<n> 0 obj". */
function assertValidPdf(buf: Buffer) {
  const s = buf.toString("latin1");
  assert.ok(s.startsWith("%PDF-1.4\n"));
  assert.ok(s.trimEnd().endsWith("%%EOF"));
  const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(s)![1]);
  assert.equal(s.slice(startxref, startxref + 4), "xref");
  const [, count] = /xref\n0 (\d+)\n/.exec(s.slice(startxref))!;
  const entries = s.slice(startxref).split("\n").slice(3, 2 + Number(count));
  entries.forEach((e, i) => {
    const off = Number(e.slice(0, 10));
    assert.equal(s.slice(off, off + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`, `object ${i + 1} offset`);
  });
  return s;
}

describe("PDF writer", () => {
  it("encodes WinAnsi, measures Helvetica, wraps and fits", () => {
    assert.deepEqual(encodeWinAnsi("A£€–é"), [65, 0xa3, 0x80, 0x96, 0xe9]);
    assert.deepEqual(encodeWinAnsi("日本"), [63, 63], "unmappable characters become ?");
    assert.deepEqual(encodeWinAnsi("AWS → Connect"), encodeWinAnsi("AWS -> Connect"), "arrows get an ASCII stand-in");
    assert.equal(textWidth("0123456789", 10), 55.6, "Helvetica digits are 556/1000 em");
    assert.equal(textWidth("W", 10, true), 9.44);
    assert.ok(textWidth(fitText("a long long group name", 40, 10), 10) <= 40);
    assert.match(fitText("a long long group name", 40, 10), /\.\.\.$/);
    assert.equal(fitText("ok", 40, 10), "ok");
    for (const line of wrapText("one two three four five six seven eight nine ten", 60, 10)) assert.ok(textWidth(line, 10) <= 60, line);
  });
  it("writes a valid multi-page file with escaped text and page footers", () => {
    const doc = new PdfDocument({ title: "T (1)", createdAt: now });
    doc.text(40, 40, "Cost (net) \\ back");
    doc.addPage();
    doc.text(40, 40, "Page two £5");
    const buf = doc.toBuffer((p, of) => `page ${p} of ${of}`);
    const s = assertValidPdf(buf);
    assert.match(s, /\/Count 2/);
    assert.match(s, /\/Title \(T \\\(1\\\)\)/);
    const text = pdfText(buf);
    assert.ok(text.includes("Cost (net) \\ back"));
    assert.ok(text.includes("Page two \\243" + "5"), "£ is the WinAnsi octal escape \\243");
    assert.ok(text.includes("page 2 of 2"));
  });
  it("safe filenames", () => {
    assert.equal(pdfFilename("Payments / Q4 (EU) £", "2026-10-20T09:00:00Z"), "payments-q4-eu-2026-10-20.pdf");
    assert.equal(pdfFilename("日本", "2026-10-20T09:00:00Z"), "sightline-export-2026-10-20.pdf");
  });
  it("money formatting", () => {
    assert.equal(formatMoney(1234.5, "USD"), "$1,234.50");
    assert.equal(formatMoney(-3, "GBP"), "-£3.00");
    assert.equal(formatMoney(10, "JPY"), "JPY 10.00");
    assert.equal(formatUnitMoney(0.000412345, "USD"), "$0.000412");
  });
});

describe("export snapshots", () => {
  it("a report snapshot reconciles: table rows and chart series both sum to the total", async () => {
    const { platform } = freshStores();
    const rep = await saveReport({ name: "By resource", params: "groupBy=usage_type", range: { kind: "last-days", days: 14 }, forecast: true }, "t", undefined, platform);
    await addAnnotation(rep.id, { date: "2026-10-15", text: "Graviton move" }, "ed", platform);
    const snap = await reportSnapshot(rep, demoRun, platform, now);
    const s = snap.sections[0] as ReportSection;
    assert.equal(snap.demo, true, "sample data is flagged");
    assert.equal(s.start, "2026-10-07");
    assert.equal(s.end, "2026-10-21");
    const tableSum = s.groups.reduce((a, g) => a + g.total, 0);
    assert.ok(Math.abs(tableSum - s.total) < 0.01 * s.groups.length, `table ${tableSum} vs total ${s.total}`);
    const chartSum = s.chart.series.reduce((a, se) => a + se.values.reduce((x, y) => x + y, 0), 0);
    assert.ok(Math.abs(chartSum - s.total) < 0.01, `chart ${chartSum} vs total ${s.total}`);
    assert.equal(s.chart.series[0]!.values.length, s.chart.dates.length);
    assert.ok(s.groups.length <= TABLE_GROUPS + 1);
    assert.ok(s.forecast && s.forecast.monthEnd >= s.forecast.actualToDate, "forecast included");
    assert.deepEqual(s.notes, [{ date: "2026-10-15", text: "Graviton move" }]);
    const hidden = (await reportSnapshot(rep, demoRun, platform, now, { notes: false })).sections[0] as ReportSection;
    assert.equal(hidden.notes, undefined);
  });

  it("groups past the table limit roll into Other, and chart series past 5 into one Other series", async () => {
    const { platform } = freshStores();
    const dates = ["2026-10-01", "2026-10-02"];
    const groups = Array.from({ length: 20 }, (_, i) => ({ group: `g${i}`, total: 20 - i }));
    const rows = groups.flatMap((g) => dates.map((date) => ({ date, group: g.group, cost: g.total / 2 })));
    const run: QueryRunner = async (q) => ({ source: "cost-explorer", query: q, currency: "USD", rows, groups, total: 210, dates, warnings: [] }) as CostQueryResult;
    const rep = await saveReport({ name: "R", params: "groupBy=service", range: { kind: "fixed", start: "2026-10-01", end: "2026-10-03" } }, "t", undefined, platform);
    const s = (await reportSnapshot(rep, run, platform, now)).sections[0] as ReportSection;
    assert.equal(s.groups.length, TABLE_GROUPS + 1);
    assert.deepEqual(s.groups.at(-1), { group: OTHER, total: 15 }, "5+4+3+2+1");
    assert.deepEqual(s.chart.series.map((x) => x.name), ["g0", "g1", "g2", "g3", "g4", OTHER]);
    assert.deepEqual(s.chart.series.at(-1)!.values, [60, 60], "(15+...+1) / 2 per day");
  });

  it("a dashboard snapshot covers reports, unit costs and showback; failures become error sections", async () => {
    const { platform } = freshStores();
    const rep = await saveReport({ name: "Monthly", params: "groupBy=service", range: { kind: "month-to-date" } }, "t", undefined, platform);
    const gone = await saveReport({ name: "Gone", params: "groupBy=service", range: { kind: "month-to-date" } }, "t", undefined, platform);
    const m = await saveMetric({ name: "Orders", unit: "order", source: "csv", scope: { filters: {} } }, "t", undefined, platform);
    const vt = await saveVirtualTag({ key: "Team", rules: [{ value: "payments", conditions: [{ dim: "tag", tagKey: "team", op: "in", values: ["payments"] }] }] }, "t", undefined, platform);
    const pol = await savePolicy({ name: "Teams", vtagId: vt.id, teams: [{ value: "payments" }], sharedPools: [] }, "t", undefined, platform);
    const d = await saveDashboard({ name: "Exec", widgets: [{ kind: "report", reportId: rep.id }, { kind: "report", reportId: gone.id }, { kind: "unit-cost", metricId: m.id }, { kind: "showback", policyId: pol.id }] }, "t", undefined, platform);
    // Deleted after the dashboard was loaded (deleteReport also drops it from the stored dashboard).
    await deleteReport(gone.id, platform);
    const snap = await dashboardSnapshot(d, demoRun, platform, now, { demo: true });
    assert.deepEqual(snap.sections.map((s) => s.kind), ["report", "error", "unit-cost", "showback"]);
    const unit = snap.sections[2]!;
    assert.ok(unit.kind === "unit-cost" && unit.demoPoints && unit.total.unitCost !== null && unit.start === "2026-09-20" && unit.end === "2026-10-20");
    const sb = snap.sections[3]!;
    assert.ok(sb.kind === "showback" && sb.reconciled && sb.start === "2026-09-01" && sb.end === "2026-10-01");
    assert.equal(snap.sections[1]!.kind === "error" && snap.sections[1]!.message, "This report was deleted.");

    const failing: QueryRunner = async () => {
      throw new Error("AccessDenied arn:aws:iam::secret");
    };
    const bad = await dashboardSnapshot(d, failing, platform, now);
    for (const s of bad.sections) {
      assert.equal(s.kind, "error");
      assert.doesNotMatch(JSON.stringify(s), /arn:aws|AccessDenied/, "internal errors are not exposed");
    }
    const userErr: QueryRunner = async () => {
      throw new CostQueryError("Connect CUR or Cost Explorer first");
    };
    const first = (await dashboardSnapshot(d, userErr, platform, now)).sections[0]!;
    assert.equal(first.kind === "error" && first.message, "Connect CUR or Cost Explorer first", "user-facing errors are kept");
    assert.equal(first.title, "Monthly", "failed sections keep the widget's name");

    const pdf = snapshotToPdf(snap);
    assertValidPdf(pdf);
    const text = pdfText(pdf).join("\n");
    for (const want of ["Exec", "Monthly", "Orders", "Teams", "This report was deleted.", "Contains Sightline sample data, not a real bill.", "page 1 of"]) assert.ok(text.includes(want), want);
  });
});

describe("gross margin widgets", () => {
  it("a revenue metric's dashboard widget exports as a gross margin section (snapshot + PDF); without ee/ it is a labelled section", async () => {
    const { platform } = freshStores();
    const m = await saveMetric({ name: "Revenue", kind: "revenue", currency: "USD", source: "csv" }, "t", undefined, platform);
    const d = await saveDashboard({ name: "Board", widgets: [{ kind: "unit-cost", metricId: m.id }] }, "t", undefined, platform);
    const snap = await dashboardSnapshot(d, demoRun, platform, now, { demo: true });
    const g = snap.sections[0]!;
    if (!(await hasEe())) {
      // The AGPL core alone: the widget becomes a labelled section, never a crash or made-up numbers.
      assert.ok(g.kind === "error" && /Sightline Enterprise/.test(g.message) && g.title === "Revenue");
      return;
    }
    assert.ok(g.kind === "gross-margin" && g.demoPoints && g.total.revenue > 0 && g.currency === "USD" && g.scope === "All costs");
    assert.equal(snap.demo, true);
    const text = pdfText(snapshotToPdf(snap)).join("\n");
    for (const want of ["Revenue", "Gross margin", "Margin %"]) assert.ok(text.includes(want), want);
    const gbp = await saveMetric({ name: "Revenue GBP", kind: "revenue", currency: "GBP", source: "csv" }, "t", undefined, platform);
    const d2 = await saveDashboard({ name: "Board 2", widgets: [{ kind: "unit-cost", metricId: gbp.id }] }, "t", undefined, platform);
    const bad = (await dashboardSnapshot(d2, demoRun, platform, now, { demo: true })).sections[0]!;
    assert.ok(bad.kind === "error" && /does not convert currencies/.test(bad.message), "a currency mismatch is shown, never mixed");
  });
});

describe("dashboard share links", () => {
  async function setup() {
    const { platform } = freshStores();
    const rep = await saveReport({ name: "Spend", params: "groupBy=service", range: { kind: "last-days", days: 7 } }, "t", undefined, platform);
    await addAnnotation(rep.id, { date: "2026-10-18", text: "internal note" }, "ed", platform);
    const d = await saveDashboard({ name: "Board pack", widgets: [{ kind: "report", reportId: rep.id }] }, "t", undefined, platform);
    return { platform, rep, d };
  }

  it("stores only a hash, resolves the token, hides notes by default, expires and revokes", async () => {
    const { platform, d } = await setup();
    const { share, token } = await createShare(d.id, {}, "admin@x", { run: demoRun, store: platform, now, demo: true });
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(share.status, "active");
    assert.equal(share.expiresAt, "2026-11-19T09:00:00.000Z", "30 days by default");
    assert.equal("tokenHash" in share, false);
    const raw = JSON.stringify(await listAllShares(platform));
    assert.equal(raw.includes(token), false, "token never stored");

    const hit = await resolveShare(token, platform, now);
    assert.ok(hit);
    assert.equal(hit.snapshot.title, "Board pack");
    assert.equal(JSON.stringify(hit.snapshot).includes("internal note"), false, "notes hidden unless asked");

    assert.equal(await resolveShare(token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"), platform, now), null, "wrong token");
    assert.equal(await resolveShare("../../etc", platform, now), null, "malformed token");
    assert.equal(await resolveShare(token, platform, new Date("2026-11-19T09:00:00Z")), null, "expired at expiresAt");

    // Refresh keeps the link and expiry; the snapshot time moves.
    const later = new Date("2026-10-21T09:00:00Z");
    const r = await refreshShare(share.id, d.id, { run: demoRun, store: platform, now: later, demo: true });
    assert.equal(r.refreshedAt, later.toISOString());
    assert.equal(r.expiresAt, share.expiresAt);
    assert.equal((await resolveShare(token, platform, later))!.snapshot.generatedAt, later.toISOString());

    const broken: QueryRunner = async () => {
      throw new CostQueryError("Athena workgroup missing");
    };
    await assert.rejects(() => refreshShare(share.id, d.id, { run: broken, store: platform, now: new Date("2026-10-22T09:00:00Z") }), /Nothing to share/);
    assert.equal((await resolveShare(token, platform, later))!.snapshot.generatedAt, later.toISOString(), "a failed refresh keeps the last good snapshot");

    await revokeShare(share.id, d.id, "admin@x", platform, later);
    assert.equal(await resolveShare(token, platform, later), null, "revoked");
    assert.equal(await platform.getConfig(`share-snap-${share.id}`), null, "snapshot wiped on revoke");
    await assert.rejects(() => refreshShare(share.id, d.id, { run: demoRun, store: platform, now: later }), /Only active links/);
    assert.equal((await listShares(d.id, platform, later))[0]!.status, "revoked");
  });

  it("validates options, caps active links, includes notes on request, and dies with the dashboard", async () => {
    const { platform, d } = await setup();
    await assert.rejects(() => createShare(d.id, { expiresInDays: 91 }, "a", { run: demoRun, store: platform, now }), /1-90/);
    await assert.rejects(() => createShare(d.id, { expiresInDays: 0 }, "a", { run: demoRun, store: platform, now }), /1-90/);
    await assert.rejects(() => createShare(d.id, { includeNotes: "yes" }, "a", { run: demoRun, store: platform, now }), /true or false/);
    await assert.rejects(() => createShare("dash-missing", {}, "a", { run: demoRun, store: platform, now }), /not found/);
    const broken: QueryRunner = async () => {
      throw new CostQueryError("No AWS account is connected yet.");
    };
    await assert.rejects(() => createShare(d.id, {}, "a", { run: broken, store: platform, now }), /Nothing to share: .*No AWS account is connected yet/);
    assert.equal((await listAllShares(platform)).length, 0, "no link is created from an all-error snapshot");
    const withNotes = await createShare(d.id, { includeNotes: true, expiresInDays: 1 }, "a", { run: demoRun, store: platform, now });
    assert.ok(JSON.stringify((await resolveShare(withNotes.token, platform, now))!.snapshot).includes("internal note"));
    for (let i = 1; i < MAX_ACTIVE_PER_DASHBOARD; i++) await createShare(d.id, {}, "a", { run: demoRun, store: platform, now });
    await assert.rejects(() => createShare(d.id, {}, "a", { run: demoRun, store: platform, now }), /At most 10 active/);
    // An expired link no longer counts towards the cap.
    const dayLater = new Date(now.getTime() + 86_400_000);
    await createShare(d.id, {}, "a", { run: demoRun, store: platform, now: dayLater });
    assert.equal(await revokeDashboardShares(d.id, "a", platform, dayLater), 11, "active and expired links are all revoked");
    assert.equal(await resolveShare(withNotes.token, platform, now), null);
  });

  it("prunes long-inactive links and their snapshots", async () => {
    const { platform, d } = await setup();
    const old = await createShare(d.id, { expiresInDays: 1 }, "a", { run: demoRun, store: platform, now });
    const muchLater = new Date(now.getTime() + 40 * 86_400_000);
    await createShare(d.id, {}, "a", { run: demoRun, store: platform, now: muchLater });
    const ids = (await listAllShares(platform)).map((s) => s.id);
    assert.equal(ids.includes(old.share.id), false);
    assert.equal(await platform.getConfig(`share-snap-${old.share.id}`), null);
  });
});

describe("export and share routes", () => {
  it("PDF downloads need viewer; share management needs admin; the public link needs only the token", async () => {
    freshStores();
    const viewer = await cookieFor("viewer");
    const editor = await cookieFor("editor");
    const admin = await cookieFor("admin");
    const { POST: createReport } = await import("@/app/api/reports/route");
    const { POST: createDash, GET: _l } = await import("@/app/api/dashboards/route");
    void _l;
    const rep = ((await (await createReport(req("/api/reports", { method: "POST", cookie: editor, body: { name: "Spend", params: "groupBy=service", range: { kind: "last-days", days: 7 } } }))).json()) as { report: { id: string } }).report;
    const dash = ((await (await createDash(req("/api/dashboards", { method: "POST", cookie: editor, body: { name: "Board", widgets: [{ kind: "report", reportId: rep.id }] } }))).json()) as { dashboard: { id: string } }).dashboard;

    const { GET: reportPdf } = await import("@/app/api/reports/[id]/pdf/route");
    const { GET: dashPdf } = await import("@/app/api/dashboards/[id]/pdf/route");
    assert.equal((await reportPdf(req(`/api/reports/${rep.id}/pdf?demo=1`))).status, 401);
    const rp = await reportPdf(req(`/api/reports/${rep.id}/pdf?demo=1`, { cookie: viewer }));
    assert.equal(rp.status, 200);
    assert.equal(rp.headers.get("content-type"), "application/pdf");
    assert.match(rp.headers.get("content-disposition")!, /^attachment; filename="spend-\d{4}-\d{2}-\d{2}\.pdf"$/);
    assertValidPdf(Buffer.from(await rp.arrayBuffer()));
    assert.equal((await reportPdf(req(`/api/reports/rep-missing/pdf`, { cookie: viewer }))).status, 404);
    const dp = await dashPdf(req(`/api/dashboards/${dash.id}/pdf?demo=1`, { cookie: viewer }));
    assert.equal(dp.status, 200);
    assert.ok(pdfText(Buffer.from(await dp.arrayBuffer())).includes("Board"));

    const { GET: listS, POST: createS } = await import("@/app/api/dashboards/[id]/shares/route");
    const { PUT: refreshS, DELETE: revokeS } = await import("@/app/api/dashboards/[id]/shares/[shareId]/route");
    assert.equal((await createS(req(`/api/dashboards/${dash.id}/shares?demo=1`, { method: "POST", cookie: editor, body: {} }))).status, 403, "editors cannot publish");
    assert.equal((await listS(req(`/api/dashboards/${dash.id}/shares`, { cookie: viewer }))).status, 403);
    const created = await createS(req(`/api/dashboards/${dash.id}/shares?demo=1`, { method: "POST", cookie: admin, body: { expiresInDays: 7 } }));
    assert.equal(created.status, 200);
    const { url, share } = (await created.json()) as { url: string; share: { id: string } };
    const token = url.split("/share/")[1]!;
    assert.match(url, /^http:\/\/localhost\/share\/[A-Za-z0-9_-]{43}$/);
    const listed = await (await listS(req(`/api/dashboards/${dash.id}/shares`, { cookie: admin }))).text();
    assert.equal(listed.includes(token), false, "the list never returns the token");
    assert.equal((await createS(req(`/api/dashboards/dash-nope/shares`, { method: "POST", cookie: admin, body: {} }))).status, 404);

    const { GET: publicPdf } = await import("@/app/api/share/[token]/pdf/route");
    const pub = await publicPdf(req(`/api/share/${token}/pdf`));
    assert.equal(pub.status, 200, "no session needed");
    assert.equal(pub.headers.get("referrer-policy"), "no-referrer");
    assert.equal((await publicPdf(req(`/api/share/${"x".repeat(43)}/pdf`))).status, 404);

    assert.equal((await refreshS(req(`/api/dashboards/${dash.id}/shares/${share.id}?demo=1`, { method: "PUT", cookie: admin }))).status, 200);
    assert.equal((await revokeS(req(`/api/dashboards/${dash.id}/shares/${share.id}`, { method: "DELETE", cookie: editor }))).status, 403);
    assert.equal((await revokeS(req(`/api/dashboards/${dash.id}/shares/${share.id}`, { method: "DELETE", cookie: admin }))).status, 200);
    assert.equal((await publicPdf(req(`/api/share/${token}/pdf`))).status, 404, "revoked link is gone");
    assert.equal((await revokeS(req(`/api/dashboards/${dash.id}/shares/shr-0000000000000000`, { method: "DELETE", cookie: admin }))).status, 404);

    // Deleting the dashboard revokes its remaining links.
    const again = (await (await createS(req(`/api/dashboards/${dash.id}/shares?demo=1`, { method: "POST", cookie: admin, body: {} }))).json()) as { url: string };
    const { DELETE: delDash } = await import("@/app/api/dashboards/[id]/route");
    assert.equal((await delDash(req(`/api/dashboards/${dash.id}`, { method: "DELETE", cookie: editor }))).status, 200);
    assert.equal((await publicPdf(req(`/api/share/${again.url.split("/share/")[1]}/pdf`))).status, 404);
  });
});
