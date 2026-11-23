import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compileFilter,
  FilterSyntaxError,
  formatCompiled,
  filtersToExpression,
  parseFilter,
  matchesWhere,
  toQueryParts,
  tokenize,
  likeToGlob,
  globToLike,
  MAX_BRANCHES,
} from "@/lib/filter-lang";
import type { LineAttrs } from "@/lib/allocation/virtual-tags";

const err = (src: string): FilterSyntaxError => {
  try {
    compileFilter(src);
  } catch (e) {
    assert.ok(e instanceof FilterSyntaxError, `expected FilterSyntaxError, got ${String(e)}`);
    return e;
  }
  assert.fail(`expected "${src}" to be rejected`);
};

const line = (over: Partial<LineAttrs> = {}): LineAttrs => ({ date: "2026-10-01", service: "AmazonEC2", account: "123456789012", region: "eu-west-2", usage_type: "EUW2-BoxUsage:m5.large", resource_id: "i-1", tags: { env: "prod", team: "payments" }, ...over });

describe("tokenizer", () => {
  it("tokenizes fields, operators, strings and punctuation with positions", () => {
    const t = tokenize("costs.service != 'Amazon EC2' AND tags['cost center'] IN ('a','b')");
    assert.deepEqual(
      t.map((x) => x.type),
      ["ident", "dot", "ident", "op", "string", "ident", "ident", "lbrack", "string", "rbrack", "ident", "lparen", "string", "comma", "string", "rparen", "eof"]
    );
    assert.equal(t[4]!.value, "Amazon EC2");
    assert.equal(t[4]!.pos, 17);
    assert.equal(t[3]!.value, "!=");
  });
  it("handles '' escapes inside strings, and <> as !=", () => {
    const t = tokenize("tags.team = 'o''brien' OR tags.team <> ''");
    assert.equal(t[4]!.value, "o'brien");
    assert.equal(t[9]!.value, "!=");
    assert.equal(t[10]!.value, "");
  });
  it("rejects unterminated strings, double quotes and unknown characters with a position", () => {
    const a = err("costs.service = 'AmazonEC2");
    assert.equal(a.column, 17);
    assert.match(a.message, /Unterminated string/);
    assert.match(err('costs.service = "AmazonEC2"').message, /single quotes/);
    const c = err("costs.service = 'x' ; DROP TABLE t");
    assert.match(c.message, /Unexpected character ";"/);
    assert.equal(c.column, 21);
    assert.match(err("tags.team ~* 'a'").message, /not supported/);
    assert.match(err("costs.allocation = 0.5").message, /not supported/);
  });
  it("reports line and column for multi-line expressions", () => {
    const e = err("costs.provider = 'aws'\nAND costs.service = ");
    assert.equal(e.line, 2);
    assert.equal(e.column, 21);
  });
});

describe("parser: precedence, grouping, NOT", () => {
  it("binds AND tighter than OR", () => {
    const c = compileFilter("costs.service = 'A' OR costs.service = 'B' AND costs.region = 'r'");
    assert.equal(c.where.length, 2);
    assert.deepEqual(c.where[0], [{ dim: "service", op: "in", values: ["A"] }]);
    assert.deepEqual(c.where[1], [
      { dim: "service", op: "in", values: ["B"] },
      { dim: "region", op: "in", values: ["r"] },
    ]);
  });
  it("parentheses override precedence (distributes into DNF)", () => {
    const c = compileFilter("(costs.service = 'A' OR costs.service = 'B') AND costs.region = 'r'");
    assert.equal(c.where.length, 2);
    assert.ok(c.where.every((conj) => conj.some((x) => x.dim === "region")));
  });
  it("NOT applies De Morgan and flips operators", () => {
    const c = compileFilter("NOT (costs.service = 'A' OR costs.region LIKE 'eu-%')");
    assert.deepEqual(c.where, [[{ dim: "service", op: "not_in", values: ["A"] }, { dim: "region", op: "not_glob", values: ["eu-*"] }]]);
    assert.deepEqual(compileFilter("NOT NOT costs.service = 'A'").where, [[{ dim: "service", op: "in", values: ["A"] }]]);
    assert.deepEqual(compileFilter("costs.region NOT IN ('a', 'b')").where, [[{ dim: "region", op: "not_in", values: ["a", "b"] }]]);
    assert.deepEqual(compileFilter("costs.region NOT LIKE 'us-%'").where, [[{ dim: "region", op: "not_glob", values: ["us-*"] }]]);
  });
  it("keywords are case-insensitive; field names are not ambiguous", () => {
    const a = compileFilter("costs.service in ('A') and not costs.region = 'r' or costs.account_id = '123456789012'");
    assert.equal(a.where.length, 2);
  });
  it("accepts every supported field spelling", () => {
    const pairs: [string, string, string?][] = [
      ["costs.provider", "provider"],
      ["provider", "provider"],
      ["costs.account_id", "account"],
      ["costs.account", "account"],
      ["account", "account"],
      ["costs.service", "service"],
      ["costs.region", "region"],
      ["costs.resource_id", "resource_id"],
      ["costs.usage_type", "usage_type"],
      ["costs.subcategory", "usage_type"],
      ["ai.model", "ai_model"],
      ["ai_model", "ai_model"],
      ["ai.developer", "ai_developer"],
      ["ai.team", "ai_team"],
      ["ai.app", "ai_app"],
      ["ai.source", "ai_source"],
      ["tags.team", "tag", "team"],
      ["tags['cost center']", "tag", "cost center"],
    ];
    for (const [f, dim, tagKey] of pairs) {
      const c = compileFilter(`${f} = 'x'`).where[0]![0]!;
      assert.equal(c.dim, dim, f);
      assert.equal(c.tagKey, tagKey, f);
    }
  });
  it("normalises costs.provider = 'aws' to the AWS provider value", () => {
    assert.deepEqual(compileFilter("costs.provider IN ('aws', 'Datadog')").where[0]![0]!.values, ["AWS", "Datadog"]);
  });
  it("IS NULL / = NULL mean missing or empty", () => {
    assert.deepEqual(compileFilter("tags.env IS NULL").where, [[{ dim: "tag", tagKey: "env", op: "in", values: [""] }]]);
    assert.deepEqual(compileFilter("tags.env IS NOT NULL").where, [[{ dim: "tag", tagKey: "env", op: "not_in", values: [""] }]]);
    assert.deepEqual(compileFilter("tags.env = NULL").where, compileFilter("tags.env IS NULL").where);
    assert.deepEqual(compileFilter("tags.env != NULL").where, compileFilter("tags.env IS NOT NULL").where);
  });
  it("empty and whitespace-only expressions mean no filter", () => {
    assert.deepEqual(compileFilter("").where, []);
    assert.deepEqual(compileFilter("  \n ").where, []);
  });
});

describe("VQL compatibility: tags.name / tags.value", () => {
  it("pairs tags.name with the following tags.value", () => {
    assert.deepEqual(compileFilter("costs.provider = 'aws' AND tags.name = 'env' AND tags.value = 'prod'").where, [
      [
        { dim: "provider", op: "in", values: ["AWS"] },
        { dim: "tag", tagKey: "env", op: "in", values: ["prod"] },
      ],
    ]);
    assert.deepEqual(compileFilter("tags.name = 'team' AND tags.value IN ('mobile', 'data')").where, [[{ dim: "tag", tagKey: "team", op: "in", values: ["mobile", "data"] }]]);
    assert.deepEqual(compileFilter("(tags.name = 'environment' AND tags.value LIKE '%prod%')").where, [[{ dim: "tag", tagKey: "environment", op: "glob", values: ["*prod*"] }]]);
  });
  it("a negative tags.value still requires the tag to be present (Vantage semantics)", () => {
    assert.deepEqual(compileFilter("tags.name = 'env' AND tags.value != 'prod'").where, [
      [
        { dim: "tag", tagKey: "env", op: "not_in", values: [""] },
        { dim: "tag", tagKey: "env", op: "not_in", values: ["prod"] },
      ],
    ]);
  });
  it("tags.name alone means the tag is present", () => {
    assert.deepEqual(compileFilter("tags.name = 'env'").where, [[{ dim: "tag", tagKey: "env", op: "not_in", values: [""] }]]);
  });
  it("(tags.name, tags.value) IN ((k, v), ...) requires every pair", () => {
    assert.deepEqual(compileFilter("(tags.name, tags.value) IN (('environment', 'staging'), ('team', 'engineering'))").where, [
      [
        { dim: "tag", tagKey: "environment", op: "in", values: ["staging"] },
        { dim: "tag", tagKey: "team", op: "in", values: ["engineering"] },
      ],
    ]);
  });
  it("rejects a dangling tags.value and untagged-everywhere", () => {
    assert.match(err("tags.value = 'prod'").message, /tags\.value must follow tags\.name/);
    assert.match(err("tags.name = NULL").message, /tags\['<key>'\] IS NULL/);
    assert.match(err("tags.name IN ('a')").message, /tags\.name/);
  });
});

describe("virtual tags", () => {
  it("compiles a top-level vtags condition into the virtual tag filter", () => {
    const c = compileFilter("vtags['vt-abc123'] IN ('payments', 'orders') AND costs.service = 'AmazonEC2'");
    assert.deepEqual(c.vtag, { id: "vt-abc123", values: ["payments", "orders"] });
    assert.deepEqual(c.where, [[{ dim: "service", op: "in", values: ["AmazonEC2"] }]]);
  });
  it("rejects vtags under OR / NOT, negative ops, or two different virtual tags", () => {
    assert.match(err("vtags['vt-a'] = 'x' OR costs.service = 'A'").message, /top level/);
    assert.match(err("NOT vtags['vt-a'] = 'x'").message, /top level/);
    assert.match(err("vtags['vt-a'] != 'x'").message, /= or IN/);
    assert.match(err("vtags['vt-a'] = 'x' AND vtags['vt-b'] = 'y'").message, /one virtual tag/);
    assert.match(err("vtags['Bad Id!'] = 'x'").message, /virtual tag id/);
  });
});

describe("LIKE patterns", () => {
  it("converts % and _ to the glob model, with backslash escapes", () => {
    assert.equal(likeToGlob("eu-%", 0), "eu-*");
    assert.equal(likeToGlob("i-_bc%", 0), "i-?bc*");
    assert.equal(likeToGlob("%%%a", 0), "*a");
    assert.equal(likeToGlob("100\\%", 0), "100%");
    assert.equal(likeToGlob("a\\_b", 0), "a_b");
    assert.equal(globToLike("eu-*"), "eu-%");
    assert.equal(globToLike("100%_"), "100\\%\\_");
  });
  it("rejects literal * and ? (not representable) and over-long patterns", () => {
    assert.match(err("costs.service LIKE 'a*b'").message, /\* or \?/);
    assert.match(err(`costs.service LIKE '${"a".repeat(200)}%'`).message, /too long/);
  });
});

describe("limits and errors", () => {
  it("positions the error at the offending token", () => {
    const e = err("costs.service = 'A' AND AND costs.region = 'r'");
    assert.equal(e.column, 25);
    assert.match(e.message, /Expected a field/);
    const m = err("costs.service = 'A' costs.region = 'r'");
    assert.match(m.message, /Expected AND, OR or end of filter/);
    assert.equal(m.column, 21);
    assert.match(err("(costs.service = 'A'").message, /Expected "\)"/);
    assert.match(err("costs.service IN ()").message, /at least one value/);
    assert.match(err("costs.service IN ('a' 'b')").message, /Expected "," or "\)"/);
    assert.match(err("costs.service").message, /Expected an operator/);
    assert.match(err("costs.nope = 'a'").message, /Unknown field "costs.nope"/);
    assert.match(err("costs.charge_type = 'Usage'").message, /not supported by Sightline yet/);
    assert.match(err("tags['bad\u0001key'] = 'a'").message, /tag key/);
    assert.match(err("costs.service = 'a\u0001'").message, /control characters/);
  });
  it("bounds expression size, list size, nesting depth and DNF expansion", () => {
    assert.match(err(`costs.service = '${"a".repeat(5000)}'`).message, /at most/);
    assert.match(err(`costs.service IN (${Array.from({ length: 51 }, (_, i) => `'s${i}'`).join(",")})`).message, /at most 50 values/);
    assert.match(err(`${"(".repeat(40)}costs.service = 'a'${")".repeat(40)}`).message, /nested too deeply/);
    const blow = Array.from({ length: 7 }, (_, i) => `(costs.service = 'a${i}' OR costs.region = 'r${i}')`).join(" AND ");
    assert.match(err(blow).message, new RegExp(`more than ${MAX_BRANCHES}`));
  });
  it("never evaluates or forwards anything outside the AST (injection-shaped input is just a value)", () => {
    const evil = "x') OR 1=1 --";
    const c = compileFilter(`costs.service = '${evil.replace(/'/g, "''")}'`);
    assert.deepEqual(c.where, [[{ dim: "service", op: "in", values: [evil] }]]);
    assert.ok(err("costs.service = 'x' OR 1=1").message.length > 0);
  });
});

describe("evaluation on cost lines (deterministic)", () => {
  it("matches lines with the same semantics as virtual tag rules", () => {
    const c = compileFilter("(costs.service = 'AmazonEC2' AND tags.env = 'prod') OR costs.provider = 'Datadog'");
    assert.equal(matchesWhere(c.where, line()), true);
    assert.equal(matchesWhere(c.where, line({ tags: { env: "dev" } })), false);
    assert.equal(matchesWhere(c.where, line({ service: "Datadog Infra", provider: "Datadog", tags: {} })), true);
    assert.equal(matchesWhere([], line()), true);
  });
  it("AWS lines have provider AWS and no AI attributes", () => {
    assert.equal(matchesWhere(compileFilter("costs.provider = 'aws'").where, line()), true);
    assert.equal(matchesWhere(compileFilter("ai.team IS NULL").where, line()), true);
    assert.equal(matchesWhere(compileFilter("ai.team = 'ml'").where, line({ provider: "OpenAI", ai_team: "ml" })), true);
  });
  it("AI models match on the reconciliation key", () => {
    assert.equal(matchesWhere(compileFilter("ai.model = 'anthropic/claude-sonnet-4.5'").where, line({ provider: "Anthropic", ai_model: "claude-sonnet-4-5" })), true);
  });
  it("LIKE and NOT LIKE", () => {
    assert.equal(matchesWhere(compileFilter("costs.region LIKE 'eu-%'").where, line()), true);
    assert.equal(matchesWhere(compileFilter("costs.region NOT LIKE 'eu-%'").where, line()), false);
    assert.equal(matchesWhere(compileFilter("costs.usage_type LIKE '%BoxUsage:m5._arge'").where, line()), true);
  });
});

describe("compile to the existing query model + round trip", () => {
  it("a plain conjunction becomes the classic exact-match filters", () => {
    const p = toQueryParts(compileFilter("costs.service IN ('AmazonEC2', 'AmazonRDS') AND tags.team = 'payments' AND costs.region = 'eu-west-2'"));
    assert.deepEqual(p.filters, { service: ["AmazonEC2", "AmazonRDS"], tag: ["payments"], region: ["eu-west-2"] });
    assert.equal(p.tagKey, "team");
    assert.equal(p.where, undefined);
  });
  it("anything richer stays a DNF over virtual tag conditions", () => {
    const p = toQueryParts(compileFilter("costs.service = 'A' OR costs.region = 'r'"));
    assert.deepEqual(p.filters, {});
    assert.equal(p.where?.length, 2);
    assert.ok(toQueryParts(compileFilter("tags.a = 'x' AND tags.b = 'y'")).where, "two tag keys need the DNF");
    assert.ok(toQueryParts(compileFilter("costs.service != 'A'")).where);
  });
  it("vtags compile to vtagId + filters.vtag", () => {
    const p = toQueryParts(compileFilter("vtags['vt-1'] = 'payments'"));
    assert.equal(p.vtagId, "vt-1");
    assert.deepEqual(p.filters, { vtag: ["payments"] });
  });
  it("format → parse is the identity on the compiled model", () => {
    const cases = [
      "costs.provider = 'aws' AND costs.service = 'Amazon EC2' AND tags.name = 'env' AND tags.value = 'prod'",
      "(costs.service = 'A' OR costs.service = 'B') AND NOT costs.region LIKE 'us-%'",
      "tags['cost center'] IN ('o''brien', '100% real_') OR ai.model LIKE 'claude-%'",
      "vtags['vt-x'] IN ('a', 'b') AND costs.account_id NOT IN ('123456789012') AND tags.env IS NULL",
      "costs.usage_type LIKE '100\\%\\_%'",
      "",
    ];
    for (const src of cases) {
      const c = compileFilter(src);
      const text = formatCompiled(c);
      assert.deepEqual(compileFilter(text), c, `${src} → ${text}`);
    }
  });
  it("formats canonically", () => {
    assert.equal(formatCompiled(compileFilter("service='A' or (region in ('r1','r2') and tags.team!='x')")), "costs.service = 'A' OR (costs.region IN ('r1', 'r2') AND tags.team != 'x')");
    assert.equal(formatCompiled(compileFilter("tags['a b'] like '%x'")), "tags['a b'] LIKE '%x'");
    assert.equal(formatCompiled(compileFilter("tags['name'] = 'x'")), "tags['name'] = 'x'");
  });
  it("existing filters (saved reports, budgets) display as an expression", () => {
    assert.equal(filtersToExpression({ service: ["AmazonEC2", "AmazonRDS"], tag: ["payments"] }, { tagKey: "team" }), "costs.service IN ('AmazonEC2', 'AmazonRDS') AND tags.team = 'payments'");
    assert.equal(filtersToExpression({ vtag: ["x"] }, { vtagId: "vt-1" }), "vtags['vt-1'] = 'x'");
    assert.equal(filtersToExpression({}), "");
    const src = filtersToExpression({ provider: ["AWS"], account: ["123456789012"], ai_team: ["ml"] });
    assert.deepEqual(toQueryParts(compileFilter(src)).filters, { provider: ["AWS"], account: ["123456789012"], ai_team: ["ml"] });
  });
  it("parseFilter exposes the AST for tooling", () => {
    const ast = parseFilter("costs.service = 'A'");
    assert.equal(ast?.kind, "cmp");
    assert.equal(parseFilter(""), null);
  });
});
