/** Regenerate checked-in reference without calling AWS, git hosts or customer APIs. */
import fs from "node:fs";
import { V1_OPERATIONS } from "../src/lib/public-api/openapi";
import { API_SCOPES } from "../src/lib/public-api/keys";
import { API_POLICY } from "../src/lib/auth/rbac";
import { EE_CATALOG, eeFeatureForPath } from "../src/lib/licensing/features";

/** Marks operations owned by a Sightline Enterprise feature (they answer 404 without ee/, 402 without a licence). */
const edition = (path: string) => { const f = eeFeatureForPath(path.replace("[id]", "x")); return f ? ` **Sightline Enterprise** (${EE_CATALOG[f].name}).` : ""; };

const bodies: Record<string, object> = {
 reports: { name: "Service spend", params: "groupBy=service&metric=amortized", filter: "costs.provider = 'aws' AND tags.env != 'dev'", range: { kind: "month-to-date" }, chart: "stacked", folder: "Finance", forecast: true },
 "virtual-tags": { key: "Team", defaultValue: "(unallocated)", backfill: true, rules: [{ value: "Compute", conditions: [{ dim: "service", op: "in", values: ["AmazonEC2"] }] }] },
 budgets: { name: "AWS monthly", amount: 1000, alertPercent: 80, scope: { kind: "total", values: [] } },
 dashboards: { name: "FinOps overview", widgets: [{ kind: "report", reportId: "rep-example" }] },
 "notification-channels": { name: "FinOps webhook", kind: "webhook", enabled: true, url: "https://hooks.example.com/sightline", signingSecret: "change-me-at-least-16-chars" },
 "custom-providers": { name: "Datadog", currency: "USD", description: "Monthly FOCUS export" },
 "unit-metrics": { name: "Orders", unit: "order", source: "api", scope: { filters: { service: ["AmazonEC2", "AmazonRDS"] } } },
 "unit-metrics-points": { points: [{ date: "2026-10-01", value: 1200 }, { date: "2026-10-02", value: 1350 }] },
 ask: { question: "What did we spend last month by service, compared with the month before?" },
 filters: { filter: "costs.provider = 'aws' AND (costs.service IN ('AmazonEC2', 'AmazonRDS') OR tags.team LIKE 'pay%')" },
 "notification-rules": { event: "anomaly", channelIds: ["00000000-0000-4000-8000-000000000001"], minAmount: 50, severities: ["medium", "high"] },
};
let generated = "\n### Scopes\n\n" + API_SCOPES.map((s) => `- \`${s}\``).join("\n") + "\n\n";
generated += '### GET /api/v1/openapi.json\n\nPublic OpenAPI 3.1 metadata, no key required.\n\n```sh\ncurl --fail-with-body "$SIGHTLINE_HOST/api/v1/openapi.json"\n```\n\n';
for (const op of V1_OPERATIONS) {
 const endpoint = op.path.replace("[id]", "<id>");
 const points = op.path.endsWith("/points");
 const llm = op.path.startsWith("/api/v1/llm-usage") ? `?start=2026-10-01&end=2026-10-31${op.path.endsWith("/llm-usage") ? "&groupBy=team" : ""}` : "";
 const query = llm ? llm : op.path.endsWith("/filters/validate") && op.method === "get" ? `?filter=${encodeURIComponent("costs.service = 'AmazonEC2' AND tags.env IS NOT NULL")}` : op.path.endsWith("/imports") && op.method === "delete" ? "?month=2026-10" : points && op.method === "post" ? "?mode=merge" : op.csv ? "?dryRun=1" : "";
 const url = op.path.replace("[id]", op.path.includes("virtual-tags") ? "vt-example" : op.path.includes("budgets") ? "b-example" : op.path.includes("dashboards") ? "dash-example" : op.path.includes("notification-rules") || op.path.includes("notification-channels") ? "00000000-0000-4000-8000-0000000000aa" : op.path.includes("custom-providers") ? "cp-a1b2c3d4" : op.path.includes("unit-metrics") ? "um-a1b2c3d4" : "rep-example") + query;
 generated += `### ${op.method.toUpperCase()} ${endpoint}\n\n${op.summary} Scope: \`${op.scope ?? "any valid key"}\`. Success: ${op.status ?? 200}.${edition(op.path)}\n\n`;
 if (op.params?.length) generated += op.params.map((p) => `- \`${p.name}\`: ${p.description} Schema: \`${JSON.stringify(p.schema)}\`.`).join("\n") + "\n\n";
 const root = op.path.split("/")[3];
 const cmd = [`curl --fail-with-body -X ${op.method.toUpperCase()} "$SIGHTLINE_HOST${url}"`, '  -H "Authorization: Bearer $SIGHTLINE_API_KEY"'];
 if (op.csv && !op.body) cmd.push("  -H 'Content-Type: text/csv'", "  --data-binary @costs.csv");
 if (op.body) cmd.push("  -H 'Content-Type: application/json'", `  -d '${JSON.stringify(bodies[points ? `${root}-points` : root!]).replace(/'/g, "\\u0027")}'`);
 if (op.csv && op.body) generated += "```sh\n" + cmd.join(" \\\n") + "\n```\n\nOr as CSV (`date,value` lines, header optional):\n\n";
 if (op.csv && op.body) cmd.splice(2, cmd.length - 2, "  -H 'Content-Type: text/csv'", "  --data-binary @orders.csv");
 generated += "```sh\n" + cmd.join(" \\\n") + "\n```\n\n";
}
generated += '## Session API inventory (not the public v1 contract)\n\nThese UI/internal routes are listed for completeness from the RBAC table, not promised as stable external integrations. Their request bodies are in the corresponding route files. Prefer v1/MCP for supported automation. The requirement is the minimum role or a special token type; confirmation, ownership and MFA checks can additionally apply. The bootstrap API secret acts as admin except where an explicit signed-in user is required.\n\n| Route | Methods and minimum access |\n|---|---|\n';
for (const [route, methods] of Object.entries(API_POLICY)) {
 if (route.startsWith("/api/v1/") || route === "/api/mcp") continue;
 generated += `| \`${route}\`${edition(route) ? " (Enterprise)" : ""} | ${Object.entries(methods).map(([m, role]) => `${m}: ${role}`).join("; ")} |\n`;
}
const file = "docs/api-reference.md";
const marker = "<!-- GENERATED-API -->";
const before = fs.readFileSync(file, "utf8").split(marker)[0];
const next = before + marker + "\n" + generated;
if (process.argv.includes("--check")) {
 if (fs.readFileSync(file, "utf8") !== next) { console.error("API reference is stale; regenerate it"); process.exitCode = 1; }
} else fs.writeFileSync(file, next);
