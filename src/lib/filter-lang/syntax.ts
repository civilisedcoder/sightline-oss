/**
 * Sightline filter language: a small, VQL-compatible expression language for
 * cost filters, e.g.
 *
 *   costs.provider = 'aws' AND costs.service IN ('AmazonEC2', 'AmazonRDS')
 *     AND (tags.name = 'env' AND tags.value = 'prod')
 *
 * Pipeline: tokenize → parse (recursive descent, positioned errors) → compile
 * to the existing filter model: an OR of AND-groups of virtual tag conditions
 * (VtagCondition: in / not_in / glob / not_glob over the same dimensions),
 * plus at most one top-level virtual tag filter. That model already compiles
 * to parameterised Athena SQL, Cost Explorer filters and an in-memory
 * evaluator, so no second query engine exists. Nothing here touches SQL:
 * values only ever leave as data.
 *
 * This file has no runtime imports from allocation/ (virtual-tags.ts imports
 * it to accept rule filters).
 */
import type { VtagCondition, VtagDim } from "@/lib/allocation/virtual-tags";
import { CostQueryError } from "@/lib/cost-data/types";

export const MAX_EXPRESSION_CHARS = 4000;
export const MAX_LIST_VALUES = 50;
export const MAX_VALUE_CHARS = 256;
export const MAX_PATTERN_CHARS = 128;
export const MAX_DEPTH = 32;
/** OR branches after expansion to OR-of-ANDs. */
export const MAX_BRANCHES = 64;
/** Conditions in one AND group. */
export const MAX_GROUP_CONDITIONS = 50;

const TAG_KEY_RE = /^[\p{L}\p{N} +\-=._:/@]{1,128}$/u;
const VTAG_ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** A syntax or validation error with its position in the expression. */
export class FilterSyntaxError extends CostQueryError {
  /** 0-based offset into the expression. */
  readonly position: number;
  /** 1-based line and column. */
  readonly line: number;
  readonly column: number;
  readonly detail: string;
  constructor(detail: string, position: number, src: string) {
    const before = src.slice(0, position);
    const line = before.split("\n").length;
    const column = position - (before.lastIndexOf("\n") + 1) + 1;
    const where = src.includes("\n") ? `line ${line}, column ${column}` : `column ${column}`;
    super(`Invalid filter: ${detail} (${where})`, 400);
    this.position = position;
    this.line = line;
    this.column = column;
    this.detail = detail;
  }
}

// ---------------------------------------------------------------------------
// Tokenizer

export type TokenType = "ident" | "dot" | "lbrack" | "rbrack" | "lparen" | "rparen" | "comma" | "string" | "op" | "eof";
export interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

export function tokenize(src: string): Token[] {
  if (src.length > MAX_EXPRESSION_CHARS) throw new FilterSyntaxError(`filter expressions are limited to at most ${MAX_EXPRESSION_CHARS} characters`, MAX_EXPRESSION_CHARS, src);
  const out: Token[] = [];
  let i = 0;
  const punct: Record<string, TokenType> = { ".": "dot", "[": "lbrack", "]": "rbrack", "(": "lparen", ")": "rparen", ",": "comma" };
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ type: "ident", value: m[0], pos: i });
      i += m[0].length;
      continue;
    }
    if (punct[ch]) {
      out.push({ type: punct[ch]!, value: ch, pos: i });
      i++;
      continue;
    }
    if (ch === "'") {
      const start = i;
      let v = "";
      i++;
      for (;;) {
        if (i >= src.length) throw new FilterSyntaxError("Unterminated string: close it with '", start, src);
        if (src[i] === "'") {
          if (src[i + 1] === "'") {
            v += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        v += src[i];
        i++;
      }
      out.push({ type: "string", value: v, pos: start });
      continue;
    }
    if (ch === "=") {
      out.push({ type: "op", value: "=", pos: i });
      i++;
      continue;
    }
    if (src.startsWith("!=", i) || src.startsWith("<>", i)) {
      out.push({ type: "op", value: "!=", pos: i });
      i += 2;
      continue;
    }
    if (src.startsWith("~*", i) || src.startsWith("!~*", i)) throw new FilterSyntaxError("the ~* flexible match operator is not supported; use LIKE", i, src);
    if (ch === '"') throw new FilterSyntaxError("strings use single quotes ('value'), not double quotes", i, src);
    if (/[0-9]/.test(ch)) throw new FilterSyntaxError("numbers are not supported; quote values as strings ('123')", i, src);
    throw new FilterSyntaxError(`Unexpected character "${ch}"`, i, src);
  }
  out.push({ type: "eof", value: "", pos: src.length });
  return out;
}

// ---------------------------------------------------------------------------
// AST

/** A field the language can filter on. */
export type Field = { dim: VtagDim; tagKey?: string } | { vtagId: string };
export type CmpOp = "in" | "not_in" | "like" | "not_like";

export type Expr =
  | { kind: "and"; items: Expr[]; pos: number }
  | { kind: "or"; items: Expr[]; pos: number }
  | { kind: "not"; expr: Expr; pos: number }
  | { kind: "cmp"; field: Field; op: CmpOp; values: string[]; pos: number };

/** Parse-time only: VQL `tags.name = 'k'` and `tags.value <op> ...`, paired inside an AND chain. */
type Pseudo = { kind: "tagname"; key: string; pos: number } | { kind: "tagvalue"; op: CmpOp; values: string[]; pos: number };
type PExpr = Expr | Pseudo | { kind: "not"; expr: PExpr; pos: number };

const KEYWORDS = new Set(["and", "or", "not", "in", "like", "is", "null"]);

/** VQL `costs.<field>` and bare names → dimension. */
const COST_FIELDS: Record<string, VtagDim> = {
  provider: "provider",
  account_id: "account",
  account: "account",
  service: "service",
  region: "region",
  resource_id: "resource_id",
  usage_type: "usage_type",
  subcategory: "usage_type",
};
const AI_FIELDS: Record<string, VtagDim> = { model: "ai_model", developer: "ai_developer", team: "ai_team", app: "ai_app", source: "ai_source" };
const BARE_FIELDS: Record<string, VtagDim> = { ...COST_FIELDS, ai_model: "ai_model", ai_developer: "ai_developer", ai_team: "ai_team", ai_app: "ai_app", ai_source: "ai_source" };
/** Vantage fields with no Sightline dimension yet: named in the error instead of "unknown". */
const UNSUPPORTED_COST_FIELDS = new Set(["allocation", "marketplace", "provider_account_id", "category", "charge_type", "usage_unit"]);

class Parser {
  private i = 0;
  private depth = 0;
  constructor(
    private readonly src: string,
    private readonly t: Token[]
  ) {}

  private peek(o = 0): Token {
    return this.t[Math.min(this.i + o, this.t.length - 1)]!;
  }
  private next(): Token {
    const tok = this.peek();
    if (tok.type !== "eof") this.i++;
    return tok;
  }
  private fail(detail: string, tok: Token = this.peek()): never {
    throw new FilterSyntaxError(detail, tok.pos, this.src);
  }
  private isKw(word: string, o = 0): boolean {
    const tok = this.peek(o);
    return tok.type === "ident" && tok.value.toLowerCase() === word;
  }
  private expect(type: TokenType, what: string): Token {
    if (this.peek().type !== type) this.fail(`Expected ${what}${this.near()}`);
    return this.next();
  }
  private near(): string {
    const tok = this.peek();
    return tok.type === "eof" ? " but the filter ended" : ` near "${this.src.slice(tok.pos, tok.pos + 20)}"`;
  }

  parse(): Expr | null {
    if (this.peek().type === "eof") return null;
    const e = this.parseOr();
    if (this.peek().type !== "eof") this.fail(`Expected AND, OR or end of filter${this.near()}`);
    return e;
  }

  private enter(tok: Token) {
    if (++this.depth > MAX_DEPTH) this.fail(`filter is nested too deeply (max ${MAX_DEPTH} levels)`, tok);
  }

  private parseOr(): Expr {
    const pos = this.peek().pos;
    const items = [this.parseAnd()];
    while (this.isKw("or")) {
      this.next();
      items.push(this.parseAnd());
    }
    return items.length === 1 ? items[0]! : { kind: "or", items, pos };
  }

  private parseAnd(): Expr {
    const pos = this.peek().pos;
    const raw: PExpr[] = [this.parseUnary()];
    while (this.isKw("and")) {
      this.next();
      raw.push(this.parseUnary());
    }
    const items = this.pairTags(raw);
    return items.length === 1 ? items[0]! : { kind: "and", items, pos };
  }

  /** Pair `tags.name = 'k' AND tags.value <op> ...` (VQL) into tag conditions. */
  private pairTags(raw: PExpr[]): Expr[] {
    const out: Expr[] = [];
    for (let k = 0; k < raw.length; k++) {
      const e = raw[k]!;
      if (e.kind === "tagname") {
        const nx = raw[k + 1];
        if (nx?.kind === "tagvalue") {
          k++;
          const field: Field = { dim: "tag", tagKey: e.key };
          const cmp: Expr = { kind: "cmp", field, op: nx.op, values: nx.values, pos: e.pos };
          // A negative value test still means "has this tag" (Vantage semantics).
          out.push(nx.op === "in" || nx.op === "like" ? cmp : { kind: "and", items: [{ kind: "cmp", field, op: "not_in", values: [""], pos: e.pos }, cmp], pos: e.pos });
        } else out.push(this.present(e));
        continue;
      }
      out.push(this.resolve(e));
    }
    return out;
  }

  private present(e: { key: string; pos: number }): Expr {
    return { kind: "cmp", field: { dim: "tag", tagKey: e.key }, op: "not_in", values: [""], pos: e.pos };
  }

  private resolve(e: PExpr): Expr {
    if (e.kind === "tagname") return this.present(e);
    if (e.kind === "tagvalue") throw new FilterSyntaxError("tags.value must follow tags.name = '<key>' joined by AND, e.g. tags.name = 'env' AND tags.value = 'prod'", e.pos, this.src);
    if (e.kind === "not") return { kind: "not", expr: this.resolve(e.expr), pos: e.pos };
    return e;
  }

  private parseUnary(): PExpr {
    if (this.isKw("not")) {
      const tok = this.next();
      this.enter(tok);
      const expr = this.parseUnary();
      this.depth--;
      return { kind: "not", expr, pos: tok.pos };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): PExpr {
    const tok = this.peek();
    if (tok.type === "lparen") {
      if (this.isTagTuple()) return this.parseTagTuple();
      this.next();
      this.enter(tok);
      const e = this.parseOr();
      this.depth--;
      this.expect("rparen", '")"');
      return e;
    }
    return this.parseComparison();
  }

  /** `(tags.name, tags.value) IN (('k', 'v'), ...)` */
  private isTagTuple(): boolean {
    const v = (o: number) => this.peek(o).value.toLowerCase();
    return this.peek(1).type === "ident" && v(1) === "tags" && this.peek(2).type === "dot" && v(3) === "name" && this.peek(4).type === "comma";
  }

  private parseTagTuple(): Expr {
    const start = this.next();
    for (const want of ["tags", ".", "name", ",", "tags", ".", "value"]) {
      const tok = this.next();
      if (tok.value.toLowerCase() !== want) this.fail(`Expected (tags.name, tags.value) IN (('key', 'value'), ...)`, tok);
    }
    this.expect("rparen", '")"');
    if (this.isKw("not")) this.fail("NOT IN is not supported for (tags.name, tags.value) pairs");
    if (!this.isKw("in")) this.fail(`Expected IN${this.near()}`);
    this.next();
    this.expect("lparen", '"("');
    const items: Expr[] = [];
    for (;;) {
      const p = this.expect("lparen", "a ('key', 'value') pair");
      const key = this.tagKey(this.expect("string", "a quoted tag key"));
      this.expect("comma", '","');
      const value = this.value(this.expect("string", "a quoted tag value"));
      this.expect("rparen", '")"');
      items.push({ kind: "cmp", field: { dim: "tag", tagKey: key }, op: "in", values: [value], pos: p.pos });
      if (items.length > MAX_LIST_VALUES) this.fail(`at most ${MAX_LIST_VALUES} tag pairs`, p);
      if (this.peek().type === "comma") {
        this.next();
        continue;
      }
      this.expect("rparen", '"," or ")"');
      break;
    }
    return items.length === 1 ? items[0]! : { kind: "and", items, pos: start.pos };
  }

  private tagKey(tok: Token): string {
    if (!TAG_KEY_RE.test(tok.value)) this.fail(`"${tok.value.slice(0, 40)}" is not a valid tag key (letters, digits, spaces and + - = . _ : / @, max 128)`, tok);
    return tok.value;
  }

  private value(tok: Token): string {
    if (tok.value.length > MAX_VALUE_CHARS) this.fail(`values are limited to ${MAX_VALUE_CHARS} characters`, tok);
    if (/[\u0000-\u001f]/.test(tok.value)) this.fail("values cannot contain control characters", tok);
    return tok.value;
  }

  /** field := ident [. ident | [ 'string' ]] */
  private parseField(): Field | Pseudo {
    const tok = this.peek();
    if (tok.type !== "ident" || KEYWORDS.has(tok.value.toLowerCase())) this.fail(`Expected a field (e.g. costs.service, tags.team)${this.near()}`);
    this.next();
    const ns = tok.value;
    const lower = ns.toLowerCase();
    const sub = (): { name: string; bracket: boolean; tok: Token } => {
      if (this.peek().type === "dot") {
        this.next();
        const n = this.expect("ident", `a field name after "${ns}."`);
        return { name: n.value, bracket: false, tok: n };
      }
      if (this.peek().type === "lbrack") {
        this.next();
        const s = this.expect("string", "a quoted name inside [ ]");
        this.expect("rbrack", '"]"');
        return { name: s.value, bracket: true, tok: s };
      }
      this.fail(`Expected "." or "[" after "${ns}"`);
    };
    if (lower === "costs") {
      const s = sub();
      const f = s.name.toLowerCase();
      if (!s.bracket && COST_FIELDS[f]) return { dim: COST_FIELDS[f]! };
      if (UNSUPPORTED_COST_FIELDS.has(f)) this.fail(`costs.${f} is not supported by Sightline yet`, tok);
      this.fail(`Unknown field "costs.${s.name}" (use provider, account_id, service, region, resource_id, usage_type)`, tok);
    }
    if (lower === "ai") {
      const s = sub();
      const f = s.name.toLowerCase();
      if (!s.bracket && AI_FIELDS[f]) return { dim: AI_FIELDS[f]! };
      this.fail(`Unknown field "ai.${s.name}" (use model, developer, team, app, source)`, tok);
    }
    if (lower === "tags") {
      const s = sub();
      if (!s.bracket && s.name.toLowerCase() === "name") return { kind: "tagname", key: "", pos: tok.pos };
      if (!s.bracket && s.name.toLowerCase() === "value") return { kind: "tagvalue", op: "in", values: [], pos: tok.pos };
      return { dim: "tag", tagKey: this.tagKey(s.tok) };
    }
    if (lower === "vtags") {
      const s = sub();
      if (!VTAG_ID_RE.test(s.name)) this.fail(`"${s.name.slice(0, 40)}" is not a virtual tag id (e.g. vtags['vt-ab12cd34'])`, s.tok);
      return { vtagId: s.name };
    }
    if (BARE_FIELDS[lower] && this.peek().type !== "dot" && this.peek().type !== "lbrack") return { dim: BARE_FIELDS[lower]! };
    this.fail(`Unknown field "${ns}"`, tok);
  }

  /** Values for = / != / IN / LIKE. NULL → "" (missing or empty). */
  private parseComparison(): PExpr {
    const start = this.peek();
    const field = this.parseField();
    const opTok = this.peek();
    let op: CmpOp;
    let values: string[];
    let isNull = false;
    let viaList = false;
    if (opTok.type === "op") {
      this.next();
      const neg = opTok.value === "!=";
      if (this.isKw("null")) {
        this.next();
        isNull = true;
        values = [""];
      } else values = [this.value(this.expect("string", "a quoted value (e.g. 'AmazonEC2') or NULL"))];
      op = neg ? "not_in" : "in";
    } else if (this.isKw("is")) {
      this.next();
      let neg = false;
      if (this.isKw("not")) {
        this.next();
        neg = true;
      }
      if (!this.isKw("null")) this.fail(`Expected NULL after IS${neg ? " NOT" : ""}`);
      this.next();
      isNull = true;
      values = [""];
      op = neg ? "not_in" : "in";
    } else {
      let neg = false;
      if (this.isKw("not")) {
        this.next();
        neg = true;
      }
      if (this.isKw("in")) {
        this.next();
        values = this.parseList();
        viaList = true;
        op = neg ? "not_in" : "in";
      } else if (this.isKw("like")) {
        this.next();
        const p = this.expect("string", "a quoted LIKE pattern (e.g. 'eu-%')");
        values = [likeToGlob(this.value(p), p.pos, this.src)];
        op = neg ? "not_like" : "like";
      } else this.fail(`Expected an operator (=, !=, IN, NOT IN, LIKE, NOT LIKE, IS NULL)${this.near()}`, neg ? opTok : this.peek());
    }
    if ("kind" in field) {
      if (field.kind === "tagname") {
        if (isNull) this.fail("tags.name = NULL (untagged on every key) is not supported; use tags['<key>'] IS NULL for one key", start);
        if (op !== "in" || viaList) this.fail("tags.name only supports = 'key' (pair it with tags.value, or use tags['key'])", start);
        const tagKey = TAG_KEY_RE.test(values[0]!) ? values[0]! : this.fail(`"${values[0]!.slice(0, 40)}" is not a valid tag key`, start);
        return { kind: "tagname", key: tagKey, pos: start.pos };
      }
      if (isNull) this.fail("tags.value = NULL is not supported; use tags['<key>'] IS NULL", start);
      return { kind: "tagvalue", op, values, pos: start.pos };
    }
    return { kind: "cmp", field, op, values: [...new Set(values)], pos: start.pos };
  }

  private parseList(): string[] {
    this.expect("lparen", '"(" to start the IN list');
    if (this.peek().type === "rparen") this.fail("IN needs at least one value");
    const out: string[] = [];
    for (;;) {
      const tok = this.expect("string", "a quoted value");
      out.push(this.value(tok));
      if (out.length > MAX_LIST_VALUES) this.fail(`IN lists take at most ${MAX_LIST_VALUES} values`, tok);
      if (this.peek().type === "comma") {
        this.next();
        continue;
      }
      if (this.peek().type !== "rparen") this.fail(`Expected "," or ")" in the IN list${this.near()}`);
      this.next();
      return out;
    }
  }
}

/** Parse an expression into an AST (null for an empty expression). */
export function parseFilter(src: string): Expr | null {
  return new Parser(src, tokenize(src)).parse();
}

// ---------------------------------------------------------------------------
// LIKE ↔ glob (the virtual tag pattern model: * any run, ? one character)

/** SQL LIKE (% any run, _ one char, backslash escapes \% \_ \\) → glob. */
export function likeToGlob(pattern: string, pos = 0, src = pattern): string {
  let out = "";
  for (let k = 0; k < pattern.length; k++) {
    const ch = pattern[k]!;
    if (ch === "\\" && k + 1 < pattern.length && "%_\\".includes(pattern[k + 1]!)) {
      out += pattern[++k];
      continue;
    }
    if (ch === "*" || ch === "?") throw new FilterSyntaxError("LIKE patterns cannot match a literal * or ? (use % and _ as wildcards)", pos, src);
    if (ch === "%") {
      if (!out.endsWith("*")) out += "*";
      continue;
    }
    out += ch === "_" ? "?" : ch;
  }
  if (out.length > MAX_PATTERN_CHARS) throw new FilterSyntaxError(`LIKE pattern is too long (max ${MAX_PATTERN_CHARS} characters)`, pos, src);
  return out;
}

export function globToLike(glob: string): string {
  let out = "";
  for (const ch of glob) out += ch === "*" ? "%" : ch === "?" ? "_" : ch === "%" ? "\\%" : ch === "_" ? "\\_" : ch === "\\" ? "\\\\" : ch;
  return out;
}

// ---------------------------------------------------------------------------
// Compile to the filter model

/** OR of AND-groups of virtual tag conditions (the model virtual tag rules already use). */
export type FilterWhere = VtagCondition[][];

export interface CompiledFilter {
  /** OR of AND groups. Empty: no condition (everything matches). */
  where: FilterWhere;
  /** Top-level virtual tag filter (cost query vtag + filters.vtag). */
  vtag?: { id: string; values: string[] };
}

const isVtagCmp = (e: Expr): e is Extract<Expr, { kind: "cmp" }> & { field: { vtagId: string } } => e.kind === "cmp" && "vtagId" in e.field;

function negate(e: Expr): Expr {
  switch (e.kind) {
    case "not":
      return nnf(e.expr);
    case "and":
      return { kind: "or", items: e.items.map(negate), pos: e.pos };
    case "or":
      return { kind: "and", items: e.items.map(negate), pos: e.pos };
    case "cmp": {
      const flip: Record<CmpOp, CmpOp> = { in: "not_in", not_in: "in", like: "not_like", not_like: "like" };
      return { ...e, op: flip[e.op] };
    }
  }
}

/** Negation normal form: NOT only on comparisons, folded into their operator. */
function nnf(e: Expr): Expr {
  if (e.kind === "not") return negate(e.expr);
  if (e.kind === "and" || e.kind === "or") return { ...e, items: e.items.map(nnf) };
  return e;
}

function toCondition(e: Extract<Expr, { kind: "cmp" }>): VtagCondition {
  const f = e.field as { dim: VtagDim; tagKey?: string };
  const op = e.op === "like" ? "glob" : e.op === "not_like" ? "not_glob" : e.op;
  const values = f.dim === "provider" ? [...new Set(e.values.map((v) => (v.toLowerCase() === "aws" ? "AWS" : v)))] : e.values;
  return { dim: f.dim, ...(f.tagKey !== undefined ? { tagKey: f.tagKey } : {}), op, values };
}

function dnf(e: Expr, src: string): FilterWhere {
  if (e.kind === "cmp") return [[toCondition(e)]];
  if (e.kind === "or") {
    const out = e.items.flatMap((x) => dnf(x, src));
    if (out.length > MAX_BRANCHES) throw new FilterSyntaxError(`filter expands to more than ${MAX_BRANCHES} OR branches; simplify it (IN lists do not count)`, e.pos, src);
    return out;
  }
  if (e.kind === "and") {
    let acc: FilterWhere = [[]];
    for (const item of e.items) {
      const d = dnf(item, src);
      const next: FilterWhere = [];
      for (const a of acc) for (const b of d) next.push([...a, ...b]);
      if (next.length > MAX_BRANCHES) throw new FilterSyntaxError(`filter expands to more than ${MAX_BRANCHES} OR branches; simplify it (IN lists do not count)`, e.pos, src);
      acc = next;
    }
    for (const g of acc) if (g.length > MAX_GROUP_CONDITIONS) throw new FilterSyntaxError(`an AND group has more than ${MAX_GROUP_CONDITIONS} conditions`, e.pos, src);
    return acc;
  }
  throw new FilterSyntaxError("internal: NOT left after normalisation", e.pos, src);
}

function findVtag(e: Expr): Expr | undefined {
  if (isVtagCmp(e)) return e;
  if (e.kind === "not") return findVtag(e.expr);
  if (e.kind === "and" || e.kind === "or") for (const x of e.items) {
      const f = findVtag(x);
      if (f) return f;
    }
  return undefined;
}

/** Parse and compile an expression to the filter model. Throws FilterSyntaxError (HTTP 400). */
export function compileFilter(src: string): CompiledFilter {
  const ast = parseFilter(src);
  if (!ast) return { where: [] };
  const top = ast.kind === "and" ? ast.items : [ast];
  let vtag: CompiledFilter["vtag"];
  const rest: Expr[] = [];
  for (const item of top) {
    if (!isVtagCmp(item)) {
      rest.push(item);
      continue;
    }
    if (item.op !== "in") throw new FilterSyntaxError("virtual tag conditions support = or IN only", item.pos, src);
    if (vtag) throw new FilterSyntaxError("only one virtual tag condition per filter", item.pos, src);
    vtag = { id: item.field.vtagId, values: item.values };
  }
  for (const item of rest) {
    const v = findVtag(item);
    if (v) throw new FilterSyntaxError("virtual tag conditions must be at the top level, joined with AND (not under OR or NOT)", v.pos, src);
  }
  const body: Expr | undefined = rest.length === 0 ? undefined : rest.length === 1 ? rest[0] : { kind: "and", items: rest, pos: rest[0]!.pos };
  const where = body ? dnf(nnf(body), src) : [];
  return { where, ...(vtag ? { vtag } : {}) };
}

// ---------------------------------------------------------------------------
// Format (filter model → expression), canonical and re-parseable

const DIM_FIELD: Record<Exclude<VtagDim, "tag">, string> = {
  provider: "costs.provider",
  account: "costs.account_id",
  service: "costs.service",
  region: "costs.region",
  usage_type: "costs.usage_type",
  resource_id: "costs.resource_id",
  ai_model: "ai.model",
  ai_developer: "ai.developer",
  ai_team: "ai.team",
  ai_app: "ai.app",
  ai_source: "ai.source",
};

export const quote = (v: string) => `'${v.replace(/'/g, "''")}'`;

function fieldText(c: Pick<VtagCondition, "dim" | "tagKey">): string {
  if (c.dim !== "tag") return DIM_FIELD[c.dim];
  const k = c.tagKey ?? "";
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !["name", "value"].includes(k.toLowerCase()) ? `tags.${k}` : `tags[${quote(k)}]`;
}

const list = (vs: string[]) => `(${vs.map(quote).join(", ")})`;

export function formatCondition(c: VtagCondition): string {
  const f = fieldText(c);
  const vs = c.values;
  if (c.op === "in") return vs.length === 1 ? (vs[0] === "" ? `${f} IS NULL` : `${f} = ${quote(vs[0]!)}`) : `${f} IN ${list(vs)}`;
  if (c.op === "not_in") return vs.length === 1 ? (vs[0] === "" ? `${f} IS NOT NULL` : `${f} != ${quote(vs[0]!)}`) : `${f} NOT IN ${list(vs)}`;
  if (c.op === "glob") return vs.length === 1 ? `${f} LIKE ${quote(globToLike(vs[0]!))}` : `(${vs.map((v) => `${f} LIKE ${quote(globToLike(v))}`).join(" OR ")})`;
  return vs.map((v) => `${f} NOT LIKE ${quote(globToLike(v))}`).join(" AND ");
}

export function formatWhere(where: FilterWhere): string {
  if (!where.length) return "";
  const groups = where.map((g) => g.map(formatCondition).join(" AND "));
  if (groups.length === 1) return groups[0]!;
  return where.map((g, k) => (g.length > 1 || g.some((c) => c.op === "not_glob" && c.values.length > 1) ? `(${groups[k]})` : groups[k]!)).join(" OR ");
}

/** Canonical text for a compiled filter (compileFilter(formatCompiled(c)) deep-equals c). */
export function formatCompiled(c: CompiledFilter): string {
  const parts: string[] = [];
  if (c.vtag) parts.push(c.vtag.values.length === 1 ? `vtags[${quote(c.vtag.id)}] = ${quote(c.vtag.values[0]!)}` : `vtags[${quote(c.vtag.id)}] IN ${list(c.vtag.values)}`);
  const w = formatWhere(c.where);
  if (w) parts.push(c.vtag && c.where.length > 1 ? `(${w})` : w);
  return parts.join(" AND ");
}
