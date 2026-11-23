import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cookieFor, freshStores, req } from "@/lib/platform/__tests__/helpers";
import { mergeNotificationConfig } from "@/lib/notify/channels";
import { runnerFor } from "@/lib/allocation/service";
import { GET as annList, POST as annAdd } from "@/app/api/reports/[id]/annotations/route";
import { DELETE as annDelete } from "@/app/api/reports/[id]/annotations/[annotationId]/route";
import { GET as reportGet } from "@/app/api/reports/[id]/route";
import { addAnnotation, annotationsInRange, deleteAnnotation, listAnnotations, parseAnnotation, MAX_ANNOTATIONS_PER_REPORT } from "../annotations";
import { groupByFolder, parseFolder, parseReport, type SavedReport } from "../reports";
import { reportEvent, runScheduledReports } from "../send";
import { deleteReport, saveReport } from "../store";
import type { CostQueryResult } from "@/lib/cost-data/types";

const demoRun = runnerFor({ demo: true } as never);

describe("report folders", () => {
  it("normalises and validates folder paths", () => {
    assert.equal(parseFolder(undefined), undefined);
    assert.equal(parseFolder("   "), undefined);
    assert.equal(parseFolder(" Finance /  Monthly  close "), "Finance/Monthly close");
    assert.equal(parseFolder("R&D (EU)"), "R&D (EU)");
    assert.equal(parseFolder("Équipe données"), "Équipe données", "unicode letters are fine");
    assert.throws(() => parseFolder("a//b"), /empty level/);
    assert.throws(() => parseFolder("/a"), /empty level/);
    assert.throws(() => parseFolder("a/b/c/d"), /3 levels/);
    assert.throws(() => parseFolder("<script>"), /letters/);
    assert.throws(() => parseFolder("x".repeat(81)), /80/);
    assert.throws(() => parseFolder(5), /text/);
  });
  it("groups reports by folder, no-folder last, names sorted", () => {
    const r = (name: string, folder?: string) => ({ id: name, name, folder }) as SavedReport;
    const g = groupByFolder([r("b"), r("z", "Teams"), r("a", "Finance"), r("a"), r("c", "Teams")]);
    assert.deepEqual(g.map(([f, list]) => [f, list.map((x) => x.name)]), [["Finance", ["a"]], ["Teams", ["c", "z"]], ["", ["a", "b"]]]);
  });
  it("round-trips folder and forecast on a saved report, and an edit keeps them when sent", async () => {
    const { platform } = freshStores();
    const rep = await saveReport({ name: "EC2", params: "groupBy=service", range: { kind: "month-to-date" }, folder: "Teams/Payments", forecast: true }, "t", undefined, platform);
    assert.equal(rep.folder, "Teams/Payments");
    assert.equal(rep.forecast, true);
    const moved = await saveReport({ ...rep, folder: "" }, "t", rep.id, platform);
    assert.equal(moved.folder, undefined, "an empty folder moves the report out of folders");
    assert.equal(moved.forecast, true);
    assert.throws(() => parseReport({ name: "R", params: "groupBy=service", range: { kind: "month-to-date" }, forecast: "yes" }, "t", new Set()), /true or false/);
  });
});

describe("report annotations", () => {
  const now = new Date("2026-10-20T09:00:00Z");
  it("validates dates and cleans text", () => {
    const a = parseAnnotation({ date: "2026-10-12", text: "  Migrated\n\tto   Graviton " }, "rep-1", "ed", now);
    assert.equal(a.text, "Migrated to Graviton");
    assert.match(a.id, /^ann-[a-z0-9]+$/);
    assert.throws(() => parseAnnotation({ date: "2026-02-30", text: "x" }, "rep-1", "ed"), /real/);
    assert.throws(() => parseAnnotation({ date: "12/10/2026", text: "x" }, "rep-1", "ed"), /real/);
    assert.throws(() => parseAnnotation({ date: "2026-10-12", text: "   " }, "rep-1", "ed"), /required/);
    assert.throws(() => parseAnnotation({ date: "2026-10-12", text: "x".repeat(281) }, "rep-1", "ed"), /280/);
  });
  it("lists per report by date, filters by range, caps per report, deletes only on its own report", async () => {
    const { platform } = freshStores();
    const b = await addAnnotation("rep-a", { date: "2026-10-15", text: "B" }, "ed", platform);
    await addAnnotation("rep-a", { date: "2026-10-01", text: "A" }, "ed", platform);
    await addAnnotation("rep-b", { date: "2026-10-05", text: "other report" }, "ed", platform);
    const list = await listAnnotations("rep-a", platform);
    assert.deepEqual(list.map((x) => x.text), ["A", "B"]);
    assert.deepEqual(annotationsInRange(list, "2026-10-02", "2026-10-16").map((x) => x.text), ["B"]);
    assert.deepEqual(annotationsInRange(list, "2026-10-02", "2026-10-15").map((x) => x.text), [], "end is exclusive");
    assert.equal(await deleteAnnotation("rep-b", b.id, platform), undefined, "wrong report");
    assert.equal((await deleteAnnotation("rep-a", b.id, platform))?.id, b.id);
    for (let i = 0; i < MAX_ANNOTATIONS_PER_REPORT - 1; i++) await addAnnotation("rep-a", { date: "2026-10-02", text: `n${i}` }, "ed", platform);
    await assert.rejects(() => addAnnotation("rep-a", { date: "2026-10-02", text: "one too many" }, "ed", platform), /At most/);
  });
  it("deleting a report deletes its notes", async () => {
    const { platform } = freshStores();
    const rep = await saveReport({ name: "R", params: "groupBy=service", range: { kind: "last-days", days: 30 } }, "t", undefined, platform);
    await addAnnotation(rep.id, { date: "2026-10-12", text: "x" }, "ed", platform);
    await addAnnotation("rep-keep", { date: "2026-10-12", text: "y" }, "ed", platform);
    await deleteReport(rep.id, platform);
    assert.equal((await listAnnotations(rep.id, platform)).length, 0);
    assert.equal((await listAnnotations("rep-keep", platform)).length, 1);
  });
});

describe("annotation and report API routes", () => {
  it("viewers read, editors write; unknown reports are 404; GET run=1 returns forecast and notes", async () => {
    const { platform } = freshStores();
    const rep = await saveReport({ name: "R", params: "groupBy=service", range: { kind: "month-to-date" }, forecast: true }, "t", undefined, platform);
    const base = `/api/reports/${rep.id}/annotations`;
    const viewer = await cookieFor("viewer");
    const editor = await cookieFor("editor");
    assert.equal((await annAdd(req(base, { method: "POST", cookie: viewer, body: { date: "2026-10-12", text: "x" } }))).status, 403);
    const created = await annAdd(req(base, { method: "POST", cookie: editor, body: { date: "2026-10-12", text: "Scaled down staging" } }));
    assert.equal(created.status, 200);
    const { annotation } = (await created.json()) as { annotation: { id: string } };
    assert.equal((await annAdd(req(base, { method: "POST", cookie: editor, body: { date: "nope", text: "x" } }))).status, 400);
    assert.equal((await annAdd(req("/api/reports/rep-missing/annotations", { method: "POST", cookie: editor, body: { date: "2026-10-12", text: "x" } }))).status, 404);
    const listed = (await (await annList(req(base, { cookie: viewer }))).json()) as { annotations: { text: string }[] };
    assert.deepEqual(listed.annotations.map((a) => a.text), ["Scaled down staging"]);

    const run = (await (await reportGet(req(`/api/reports/${rep.id}?run=1&demo=1`, { cookie: viewer }))).json()) as { forecast?: { available: boolean }; annotations: unknown[] };
    assert.equal(run.forecast?.available, true);
    assert.equal(run.annotations.length, 1);

    assert.equal((await annDelete(req(`${base}/${annotation.id}`, { method: "DELETE", cookie: viewer }))).status, 403);
    assert.equal((await annDelete(req(`${base}/${annotation.id}`, { method: "DELETE", cookie: editor }))).status, 200);
    assert.equal((await annDelete(req(`${base}/${annotation.id}`, { method: "DELETE", cookie: editor }))).status, 404);
  });
});

describe("scheduled sends include forecast and notes", () => {
  const result = (start: string, end: string): CostQueryResult => ({
    source: "fixture",
    query: { start, end, groupBy: "service", filters: {}, metric: "unblended", limit: 10 },
    currency: "USD",
    rows: [],
    groups: [{ group: "AmazonEC2", total: 100 }],
    total: 100,
    dates: [],
    warnings: [],
  });
  it("adds the month-end forecast and only notes inside the range, latest four", () => {
    const rep = parseReport({ name: "R", params: "groupBy=service", range: { kind: "month-to-date" }, forecast: true }, "t", new Set());
    const notes = ["2026-09-30", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06"].map((date, i) => ({ id: `ann-${i}`, reportId: rep.id, date, text: `n${i}`, createdBy: "e", createdAt: "" }));
    const e = reportEvent(rep, result("2026-10-01", "2026-10-21"), "https://s", "k", ["c"], {
      forecast: { available: true, currency: "USD", month: "2026-10", actualToDate: 190, forecastRemaining: 120, monthEnd: 310, low: 300, high: 320, daily: [], method: "flat", historyDays: 28, basis: "" },
      annotations: notes,
    });
    assert.match(e.summary, /Month-end forecast \$310\.00 \(80% range \$300\.00 to \$320\.00\)/);
    assert.deepEqual(e.lines.slice(1), ["1 earlier note(s) in range; open the report to see all.", "Note 2026-10-03: n2", "Note 2026-10-04: n3", "Note 2026-10-05: n4", "Note 2026-10-06: n5"]);
    const plain = reportEvent(rep, result("2026-10-01", "2026-10-21"), "https://s", "k", ["c"], { forecast: { available: false, reason: "x" } });
    assert.doesNotMatch(plain.summary, /forecast/);
    assert.equal(plain.lines.length, 1);
  });
  it("the scheduled job sends the forecast line for a forecast report", async () => {
    const { platform } = freshStores();
    const cfg = await mergeNotificationConfig({ channels: [{ name: "S", kind: "slack", url: "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX" }] }, undefined);
    await platform.putConfig("notifications", cfg);
    const rep = await saveReport({ name: "MTD", params: "groupBy=service", range: { kind: "month-to-date" }, forecast: true, schedule: { frequency: "weekly", weekday: 2, channelIds: [cfg.channels[0]!.id] } }, "t", undefined, platform);
    await addAnnotation(rep.id, { date: "2026-10-12", text: "Scaled <down> staging" }, "ed", platform);
    const sent: string[] = [];
    const f = (async (_u: string | URL, init?: RequestInit) => {
      sent.push(String(init?.body));
      return new Response("ok");
    }) as typeof fetch;
    const s = await runScheduledReports({ run: demoRun, store: platform, send: { fetch: f }, now: new Date("2026-10-20T09:00:00Z"), base: "https://s" });
    assert.equal(s.sent, 1);
    assert.match(sent[0]!, /Month-end forecast/);
    assert.match(sent[0]!, /Note 2026-10-12: Scaled &lt;down&gt; staging/, "escaped for Slack");
  });
});
