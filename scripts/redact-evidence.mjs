#!/usr/bin/env node
// Redacts account-specific data from test evidence (docs/test-evidence) and checks
// that nothing leaks. Text files are rewritten in place; PNGs are checked for
// metadata chunks (EXIF / tEXt / iTXt / zTXt / tIME), which must be stripped.
//
// Usage:
//   node scripts/redact-evidence.mjs [dir]           redact text files in place, then check
//   node scripts/redact-evidence.mjs --check [dir]   check only (exit 1 on any leak)
// Env: REDACT_EXTRA = comma-separated literal strings to scrub/flag as well (e.g. an
//      ExternalId or user name). Pass it from a secret store; never commit it.
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, extname, relative } from "node:path";

export const TEXT_EXTS = new Set([".md", ".json", ".txt", ".log", ".csv", ".tsv", ".html"]);
export const PLACEHOLDER_ACCOUNT = "000000000000";

const RESOURCE_PREFIXES = "i|vol|snap|eipalloc|eipassoc|eni|sg|subnet|vpc|nat|igw|rtb|ami|lt|acl|vpce|tgw|pcx|eigw|dopt|fs|r";

/** Ordered rules: [name, regex (global), replacement]. Allowed placeholders never match. */
export const RULES = [
  ["arn", /\barn:aws[a-z-]*:[a-z0-9-]*:[a-z0-9-]*:[^\s"'<>`)|,]*/g, (m) => {
    const p = m.split(":");
    return `arn:aws:${p[2] ?? "service"}:${p[3] ?? ""}:${PLACEHOLDER_ACCOUNT}:REDACTED`;
  }],
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+/g, () => "redacted@example.com"],
  ["resource-id", new RegExp(`\\b(${RESOURCE_PREFIXES})-(?!REDACTED)[0-9a-f]{8,17}\\b`, "g"), (_m, p) => `${p}-REDACTED`],
  ["uuid", /\b(?!00000000-0000-0000-0000-000000000000)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, () => "00000000-0000-0000-0000-000000000000"],
  ["hex-id", /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{16,40}\b/g, () => "REDACTEDHEX"],
  ["rds-resource-id", /\bdb-[A-Z0-9]{20,}\b/g, () => "db-REDACTED"],
  ["account-id", /(?<![\d.])(?!000000000000)\d{12}(?![\d])/g, () => PLACEHOLDER_ACCOUNT],
  ["masked-suffix", /\*{3,}(?!0000\b)[0-9A-Za-z]{4}\b/g, () => "********0000"],
  ["ellipsis-account", /\b\d{4}…\d{4}\b/g, () => "0000…0000"],
  ["ipv4", /(?<![\d.])(?!127\.0\.0\.1\b|0\.0\.0\.0\b|203\.0\.113\.)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g, () => "203.0.113.10"],
  ["identity", /\b(civilisedcoder)\b/gi, () => "[REDACTED]"],
];

function extras(env = process.env) {
  return (env.REDACT_EXTRA ?? "").split(",").map((s) => s.trim()).filter((s) => s.length >= 4);
}

export function redactText(s, env = process.env) {
  let out = s;
  for (const x of extras(env)) out = out.split(x).join("[REDACTED]");
  for (const [, re, rep] of RULES) out = out.replace(re, rep);
  return out;
}

/** Returns [{rule, match}] for every leak in a string. */
export function findLeaks(s, env = process.env) {
  const hits = [];
  for (const x of extras(env)) if (s.includes(x)) hits.push({ rule: "extra", match: "[extra literal]" });
  for (const [name, re, rep] of RULES) {
    for (const m of s.matchAll(new RegExp(re.source, re.flags))) {
      // A placeholder that redacts to itself is not a leak.
      if (rep(m[0], ...m.slice(1)) === m[0]) continue;
      hits.push({ rule: name, match: m[0] });
    }
  }
  return hits;
}

const META_CHUNKS = new Set(["eXIf", "tEXt", "iTXt", "zTXt", "tIME"]);

/** PNG chunk types that carry metadata (should be empty after stripping). */
export function pngMetadataChunks(buf) {
  const sig = "89504e470d0a1a0a";
  if (buf.subarray(0, 8).toString("hex") !== sig) return ["not-a-png"];
  const found = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("latin1");
    if (META_CHUNKS.has(type)) found.push(type);
    off += 12 + len;
    if (type === "IEND") break;
  }
  return found;
}

export function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

/** Check a directory; returns a list of human-readable problems (never echoes extra literals). */
export function checkDir(dir, env = process.env) {
  const problems = [];
  for (const f of walk(dir)) {
    const ext = extname(f).toLowerCase();
    const rel = relative(dir, f);
    if (TEXT_EXTS.has(ext)) {
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, n) => {
        for (const h of findLeaks(line, env)) problems.push(`${rel}:${n + 1} ${h.rule}: ${h.match.slice(0, 6)}…`);
      });
    } else if (ext === ".png") {
      const meta = pngMetadataChunks(readFileSync(f));
      if (meta.length) problems.push(`${rel}: PNG metadata chunks ${meta.join(",")}`);
    } else if (ext === ".jpg" || ext === ".jpeg") {
      problems.push(`${rel}: use PNG (JPEG EXIF is not checked)`);
    }
    for (const h of findLeaks(rel, env)) problems.push(`${rel}: file name ${h.rule}`);
  }
  return problems;
}

export function redactDir(dir, env = process.env) {
  let changed = 0;
  for (const f of walk(dir)) {
    if (!TEXT_EXTS.has(extname(f).toLowerCase())) continue;
    const s = readFileSync(f, "utf8");
    const r = redactText(s, env);
    if (r !== s) { writeFileSync(f, r); changed++; }
  }
  return changed;
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const dir = args.find((a) => !a.startsWith("--")) ?? "docs/test-evidence";
  if (!check) console.log(`redacted ${redactDir(dir)} file(s) in ${dir}`);
  const problems = checkDir(dir);
  for (const p of problems) console.log(`LEAK ${p}`);
  console.log(problems.length ? `FAIL: ${problems.length} leak(s)` : "PASS: no account IDs, ARNs, IPs, resource IDs or metadata found");
  process.exit(problems.length ? 1 : 0);
}
