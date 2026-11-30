/**
 * Contract test for the public v1 API: the OpenAPI document is valid 3.1, the
 * checked-in docs/openapi.json is current, every Community operation has typed
 * schemas, and the real handlers accept the documented examples and answer with
 * bodies that match the documented response schemas. A field removed or renamed
 * in a handler (or in the schema) fails here, so the spec cannot drift.
 */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { before, describe, it } from "node:test";
import { Validator } from "@seriousme/openapi-schema-validator";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { cookieFor, freshStores, req } from "@/lib/platform/__tests__/helpers";
import { fixtureScan } from "@/lib/store/__tests__/helpers";
import { POST as createKey } from "@/app/api/admin/api-keys/route";
import { API_SCOPES } from "@/lib/public-api/keys";
import { isEnterpriseOp, openApiDocument, V1_OPERATIONS } from "@/lib/public-api/openapi";
import { EXAMPLES, OP_SCHEMAS, SCHEMAS } from "@/lib/public-api/openapi-schemas";
import { getScanStore } from "@/lib/store";
import { communitySpec, OPENAPI_FILE } from "../../../../scripts/generate-openapi";

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({ $id: "sightline", components: { schemas: SCHEMAS } });
/** Compile a schema whose $refs point at #/components/schemas/… */
const compile = (schema: object) => ajv.compile({ ...JSON.parse(JSON.stringify(schema).replaceAll('"#/components/', '"sightline#/components/')) });
const check = (schema: object, value: unknown, what: string) => {
  const v = compile(schema);
  assert.ok(v(value), `${what}: ${ajv.errorsText(v.errors)}\n${JSON.stringify(value).slice(0, 600)}`);
};

const communityOps = V1_OPERATIONS.filter((o) => !isEnterpriseOp(o.path));

describe("OpenAPI contract", () => {
  it("is a valid OpenAPI 3.1 document, with and without Enterprise operations", async () => {
    for (const enterprise of [false, true]) {
      // JSON copy: the validator must not touch the shared schema objects.
      const res = await new Validator().validate(JSON.parse(JSON.stringify(openApiDocument("https://sl.example", { enterprise }))));
      assert.ok(res.valid, `enterprise=${enterprise}: ${JSON.stringify(res)}`);
    }
  });

  it("docs/openapi.json is the current Community contract (npx tsx scripts/generate-openapi.ts)", () => {
    assert.equal(readFileSync(OPENAPI_FILE, "utf8"), communitySpec());
    const doc = JSON.parse(communitySpec()) as { paths: Record<string, Record<string, { "x-sightline-edition"?: string }>>; servers?: unknown };
    assert.equal(doc.servers, undefined, "no deployment URL in the checked-in file");
    const ops = Object.values(doc.paths).flatMap((m) => Object.values(m));
    assert.equal(ops.length, communityOps.length);
    assert.ok(ops.every((o) => !o["x-sightline-edition"]), "no Enterprise operations in the Community contract");
  });

  it("every Community operation has typed schemas and every typed entry is a real operation", () => {
    const keys = new Set(V1_OPERATIONS.map((o) => `${o.method} ${o.path}`));
    for (const k of Object.keys(OP_SCHEMAS)) assert.ok(keys.has(k), `${k} is not a v1 operation`);
    for (const o of communityOps) {
      const t = OP_SCHEMAS[`${o.method} ${o.path}`];
      assert.ok(t, `${o.method} ${o.path} needs an OP_SCHEMAS entry`);
      if (o.body) assert.ok(t.request, `${o.method} ${o.path} needs a request schema`);
    }
  });

  it("every component schema compiles and the request examples match their schemas", () => {
    for (const name of Object.keys(SCHEMAS)) compile({ $ref: `#/components/schemas/${name}` });
    for (const o of communityOps.filter((x) => x.body)) {
      const t = OP_SCHEMAS[`${o.method} ${o.path}`]!;
      const ex = EXAMPLES[o.path.endsWith("/points") ? "unit-metrics-points" : o.path.split("/")[3]!];
      assert.ok(ex, `${o.method} ${o.path} needs an example`);
      check({ $ref: `#/components/schemas/${t.request}` }, ex, `example for ${o.method} ${o.path}`);
    }
  });

  describe("handlers answer with the documented shapes", () => {
    let key = "";
    const ids: Record<string, string> = {};
    const call = async (method: string, path: string, body?: unknown) => {
      const mod = (await import(`@/app${path.split("?")[0]}/route`)) as Record<string, (r: Request) => Promise<Response>>;
      const url = `http://localhost${path.replace(/\[id\]/, () => ids[path.split("/")[3]!] ?? "missing")}`;
      const res = await mod[method.toUpperCase()]!(new Request(url, { method: method.toUpperCase(), headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
      return { status: res.status, body: (await res.json()) as unknown };
    };
    const expectOp = async (method: string, path: string, body?: unknown) => {
      const op = V1_OPERATIONS.find((o) => o.method === method && o.path === path)!;
      const r = await call(method, path, body);
      assert.equal(r.status, op.status ?? 200, `${method} ${path}: ${JSON.stringify(r.body)}`);
      check(OP_SCHEMAS[`${method} ${path}`]!.response, r.body, `${method} ${path} response`);
      return r.body as Record<string, { id?: string }>;
    };
    const example = (root: string): object => {
      const ex = structuredClone(EXAMPLES[root]) as Record<string, unknown>;
      if (root === "dashboards") ex.widgets = [{ kind: "report", reportId: ids.reports }];
      if (root === "notification-rules") ex.channelIds = [ids["notification-channels"]];
      return ex;
    };
    const roots = ["reports", "virtual-tags", "budgets", "notification-channels", "notification-rules", "custom-providers", "unit-metrics", "dashboards"];

    before(async () => {
      freshStores();
      await getScanStore().saveScan(await fixtureScan({ runId: "r1", startedAt: new Date().toISOString() }));
      const r = await createKey(req("/api/admin/api-keys", { method: "POST", cookie: await cookieFor("admin"), body: { name: "contract", scopes: [...API_SCOPES] } }));
      key = ((await r.json()) as { key: string }).key;
    });

    it("create (POST) with the documented examples", async () => {
      for (const root of roots) {
        const out = await expectOp("post", `/api/v1/${root}`, example(root));
        ids[root] = Object.values(out)[0]!.id!;
        assert.ok(ids[root], root);
      }
      await expectOp("post", "/api/v1/filters/validate", EXAMPLES.filters);
      await expectOp("post", "/api/v1/unit-metrics/[id]/points", EXAMPLES["unit-metrics-points"]);
    });

    it("every Community GET", async () => {
      for (const o of communityOps.filter((x) => x.method === "get")) {
        if (o.path === "/api/v1/filters/validate") {
          const r = await call("get", `${o.path}?filter=${encodeURIComponent("costs.service = 'AmazonEC2'")}`);
          assert.equal(r.status, 200);
          check(OP_SCHEMAS["get /api/v1/filters/validate"]!.response, r.body, "GET filters/validate");
          continue;
        }
        await expectOp("get", o.path);
      }
    });

    it("update (PUT) with the documented examples", async () => {
      for (const root of roots) await expectOp("put", `/api/v1/${root}/[id]`, example(root));
    });

    it("errors use the Error schema", async () => {
      const saved = ids.reports!;
      ids.reports = "rep-nope";
      const r = await call("get", "/api/v1/reports/[id]");
      ids.reports = saved;
      assert.equal(r.status, 404);
      check({ $ref: "#/components/schemas/Error" }, r.body, "404 body");
      const bad = await call("post", "/api/v1/filters/validate", { filter: "costs.nope = 1" });
      assert.equal(bad.status, 400);
      check({ $ref: "#/components/schemas/FilterValidation" }, bad.body, "invalid filter");
      check({ $ref: "#/components/schemas/Error" }, bad.body, "invalid filter as Error");
    });

    it("delete (DELETE)", async () => {
      await expectOp("delete", "/api/v1/unit-metrics/[id]/points");
      for (const root of ["dashboards", "notification-rules", ...roots.filter((r) => r !== "dashboards" && r !== "notification-rules")]) await expectOp("delete", `/api/v1/${root}/[id]`);
    });
  });
});
