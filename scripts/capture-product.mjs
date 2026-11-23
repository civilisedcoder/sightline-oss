/** Local production-build UI capture. Requires Playwright Core + Chromium outside the app.
 * Build first. Example: PLAYWRIGHT_MODULE=/path/to/playwright-core/index.mjs node scripts/capture-product.mjs
 * No browser profile, real credentials, account data, AWS or git-host calls. */
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
const { default: sharp } = await import("sharp");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright-core");
const home = await mkdtemp(path.join(tmpdir(), "sightline-public-docs-"));
const port = Number(process.env.CAPTURE_PORT ?? 3128);
const base = `http://127.0.0.1:${port}`;
const secret = randomBytes(32).toString("hex");
const headers = { authorization: `Bearer ${secret}`, "content-type": "application/json" };
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
 cwd: process.cwd(),
 env: { PATH: process.env.PATH, HOME: home, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", SIGHTLINE_API_SECRET: secret, SIGHTLINE_ENCRYPTION_KEY: randomBytes(32).toString("base64"), SIGHTLINE_PLATFORM_STORE: "memory", SIGHTLINE_SCAN_RUN_STORE: "memory", SIGHTLINE_LLM_STORE: "memory", SIGHTLINE_LLM_PROVIDER: "none", AWS_CONFIG_FILE: "/dev/null", AWS_SHARED_CREDENTIALS_FILE: "/dev/null", AWS_EC2_METADATA_DISABLED: "true", AWS_ACCESS_KEY_ID: "test", AWS_SECRET_ACCESS_KEY: "test", AWS_REGION: "us-east-1", SIGHTLINE_AWS_ENDPOINT: "http://127.0.0.1:9", SIGHTLINE_AWS_ENDPOINT_ALLOW_PROD: "1", HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost" },
 stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
server.stdout.on("data", (s) => { log += s; });
server.stderr.on("data", (s) => { log += s; });
let browser;
const checks = [];
const errors = [];
async function api(url, body) {
 const r = await fetch(base + url, { method: "POST", headers, body: JSON.stringify(body) });
 if (!r.ok) throw new Error(`${url}: ${r.status} ${await r.text()}`);
 return r.json();
}
try {
 await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Server startup timeout: " + log)), 30000);
  server.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Server exited ${code}: ${log}`)); });
  server.stdout.on("data", () => { if (log.includes("Ready")) { clearTimeout(timer); resolve(); } });
 });
 for (const route of ["/", "/product", "/pricing", "/docs", "/docs/user-guide", "/docs/developer-guide", "/docs/api", "/docs/configuration", "/docs/operations", "/docs/aws-connection", "/docs/organizations", "/docs/cur", "/docs/bedrock-invocation-logs", "/docs/exports-and-sharing", "/docs/terraform-provider", "/docs/terraform-provider-setup", "/docs/terraform-pr-cost", "/docs/floci", "/docs/feature-audit", "/demo", "/api/v1/openapi.json"]) {
  const r = await fetch(base + route, { redirect: "manual" });
  if (r.status !== 200) throw new Error(`Public ${route}: ${r.status}`);
  checks.push(`${route}: public 200`);
 }
 for (const [route, expected] of [["/aws", 307], ["/api/reports", 401], ["/api/v1/me", 401], ["/docs/not-published", 404]]) {
  const r = await fetch(base + route, { redirect: "manual" });
  if (r.status !== expected) throw new Error(`${route}: expected ${expected}, got ${r.status}`);
  checks.push(`${route}: ${expected}`);
 }
 await api("/api/scan", { forceFixtures: true, module: "llm", regions: ["us-east-1", "eu-west-2"] });
 const { report } = await api("/api/reports", { name: "Monthly service spend — sample", params: "groupBy=service&metric=amortized", range: { kind: "month-to-date" }, folder: "Finance/Monthly", forecast: true });
 await api(`/api/reports/${report.id}/annotations`, { date: new Date().toISOString().slice(0, 10), text: "Sample note: review this month's compute spend." });
 browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN ?? "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox", "--disable-background-networking", "--disable-component-update"] });
 const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1, extraHTTPHeaders: headers });
 await context.route("**/*", async (route) => {
  const url = new URL(route.request().url());
  if (url.origin !== base) return route.abort();
  // Reports default live; block that initial read until the built-in Demo data toggle is checked.
  if (url.pathname.startsWith("/api/reports/") && url.searchParams.get("run") === "1" && url.searchParams.get("demo") !== "1") return route.abort();
  return route.continue();
 });
 const page = await context.newPage();
 page.on("pageerror", (e) => errors.push(e.message));
 await page.addInitScript(() => { localStorage.setItem("sightline-theme", "light"); });
 await mkdir("public/screenshots", { recursive: true });
 const captures = [];
 async function shot(name, source) {
  await page.evaluate(async () => { await document.fonts.ready; });
  // Redaction only: remove all account identifiers/ARN text, including fixture IDs.
  await page.evaluate(() => {
   const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
   const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
   for (const n of nodes) if (!['SCRIPT', 'STYLE'].includes(n.parentElement?.tagName)) n.textContent = n.textContent.replace(/\b\d{12}\b/g, "••••••••••••").replace(/arn:aws[a-z-]*:[^\s]+/g, "[ARN redacted]");
  });
  const visible = await page.locator("body").innerText();
  if (/\b\d{12}\b|arn:aws[a-z-]*:|AKIA[A-Z0-9]{16}/.test(visible)) throw new Error(`Identifier redaction failed: ${name}`);
  const png = await page.screenshot({ fullPage: name !== "documentation-mobile", animations: "disabled" });
  await sharp(png).webp({ quality: 86 }).toFile(`public/screenshots/${name}.webp`);
  console.log(`Captured ${name}`);
  captures.push({ name, source, viewport: page.viewportSize() });
 }
 await page.goto(base + "/demo");
 await page.getByRole("button", { name: "AWS", exact: true }).click();
 await page.getByRole("heading", { name: "AWS overview", exact: true }).waitFor();
 await shot("aws-overview", "/demo → AWS overview");
 await page.getByRole("button", { name: "Opportunities", exact: true }).click();
 await shot("aws-opportunities", "/demo → AWS opportunities");
 await page.goto(base + "/llm");
 await page.getByRole("heading", { name: "AI spend", exact: true }).waitFor();
 await page.getByText("Sample AI spend.", { exact: false }).first().waitFor();
 await shot("ai-spend", "/llm after explicit forceFixtures module=llm scan (includes invocation logs)");
 await page.goto(base + "/aws/costs?demo=1");
 await page.getByText("Demo data: fixture CUR rows, not your account.", { exact: true }).waitFor();
 await shot("cost-explorer", "/aws/costs?demo=1");
 await page.goto(base + `/aws/reports?id=${report.id}`);
 await page.getByRole("checkbox", { name: "Demo data", exact: true }).check();
 await page.getByText("Demo data.", { exact: true }).waitFor();
 await page.getByText("How this is calculated", { exact: false }).first().waitFor();
 await shot("report-forecast", "/aws/reports (local sample report, built-in Demo data)");
 await page.goto(base + "/aws/iac");
 await page.getByRole("checkbox", { name: "Demo data", exact: true }).check();
 await page.getByText("acme-corp/infra-live", { exact: false }).first().waitFor();
 await shot("iac-agent", "/aws/iac → Demo data");
 await page.setViewportSize({ width: 390, height: 844 });
 await page.goto(base + "/demo");
 await page.getByRole("button", { name: "AWS", exact: true }).click();
 await shot("aws-overview-mobile", "/demo → AWS overview, mobile");
 for (const route of ["/product", "/pricing", "/docs", "/docs/user-guide", "/docs/api"]) {
  await page.goto(base + route);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  if (overflow) throw new Error(`Mobile overflow: ${route}`);
  checks.push(`${route}: 390px mobile, no page-level horizontal overflow`);
 }
 await shot("documentation-mobile", "/docs/api, mobile");
 for (const name of captures.map((c) => c.name)) {
  const r = await fetch(base + `/screenshots/${name}.webp`, { redirect: "manual" });
  if (r.status !== 200) throw new Error(`Screenshot not public: ${name}`);
 }
 if (errors.length) throw new Error("Browser errors: " + errors.join("; "));
 await writeFile("/tmp/sightline-docs-captures.json", JSON.stringify({ checks, captures, browserErrors: errors }, null, 2));
 console.log(JSON.stringify({ checks, captures, browserErrors: errors }, null, 2));
} finally {
 if (browser) await browser.close();
 server.kill("SIGTERM");
 await writeFile("/tmp/sightline-docs-capture-server.log", log);
 await rm(home, { recursive: true, force: true });
}
