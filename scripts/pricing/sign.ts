/**
 * Build and sign Sightline-signed documents (compact JWS, Ed25519 / EdDSA):
 *
 *   # LLM price feed: validate pricing/feed/llm-prices.json, sign it, write .jws
 *   npx tsx scripts/pricing/sign.ts feed --key /secure/path/feed-key.pem --kid <kid>
 *   # start a new feed version from the tables bundled with this checkout
 *   npx tsx scripts/pricing/sign.ts init-feed [--version 2026-12-05.1]
 *   # Enterprise release manifest (served at SIGHTLINE_UPDATE_URL)
 *   npx tsx scripts/pricing/sign.ts manifest --in manifest.json --out latest.jws --key … --kid …
 *   # a new key pair (private key is written outside the repository, mode 600)
 *   npx tsx scripts/pricing/sign.ts keygen --out /secure/path/feed-key.pem --kid <kid>
 *
 * The private key never belongs in git (the export check and .gitignore refuse
 * *.pem). The public half goes into src/lib/pricing/feed-keys.ts. Every signed
 * output is verified against the embedded public keys before it is written, so
 * a document the app would reject is never published.
 */
import fs from "node:fs";
import path from "node:path";
import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { CompactSign, importPKCS8 } from "jose";
import { ANTHROPIC_API_PRICES } from "../../src/lib/llm-prices";
import { FEED_TYP, MANIFEST_TYP, verifySigned } from "../../src/lib/pricing/signed";
import { FEED_PUBLIC_KEYS } from "../../src/lib/pricing/feed-keys";
import { parseFeed } from "../../src/lib/pricing/feed";
import { parseManifest } from "../../src/lib/updates/check";

const FEED_JSON = "pricing/feed/llm-prices.json";
const FEED_JWS = "pricing/feed/llm-prices.jws";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
function need(name: string): string {
  const v = arg(name);
  if (!v) throw new Error(`--${name} is required`);
  return v;
}
function insideRepo(p: string) {
  const rel = path.relative(process.cwd(), path.resolve(p));
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function sign(payload: string, typ: string): Promise<string> {
  const keyPath = need("key");
  const kid = need("kid");
  if (!/^[a-z0-9-]{3,40}$/.test(kid)) throw new Error("--kid must be 3-40 of a-z, 0-9, -");
  if (insideRepo(keyPath)) throw new Error("refusing to read a private key from inside the repository; keep it outside the checkout");
  const pem = fs.readFileSync(keyPath, "utf8");
  const key = await importPKCS8(pem, "EdDSA");
  const jws = await new CompactSign(new TextEncoder().encode(payload)).setProtectedHeader({ alg: "EdDSA", typ, kid }).sign(key);
  // Check against the keys the app embeds (or the matching public key when --allow-unknown-kid, for a new key not yet released).
  const keys = FEED_PUBLIC_KEYS[kid] ? FEED_PUBLIC_KEYS : process.argv.includes("--allow-unknown-kid") ? { [kid]: createPublicKey(createPrivateKey(pem)).export({ type: "spki", format: "pem" }).toString() } : FEED_PUBLIC_KEYS;
  await verifySigned(jws, typ, keys);
  return jws;
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === "init-feed") {
    const today = new Date().toISOString().slice(0, 10);
    const feed = {
      schema: 1,
      kind: "sightline-price-feed",
      version: arg("version") ?? `${today}.1`,
      issuedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      tables: { anthropic: ANTHROPIC_API_PRICES },
    };
    parseFeed(JSON.stringify(feed));
    fs.writeFileSync(FEED_JSON, JSON.stringify(feed, null, 2) + "\n");
    console.log(`wrote ${FEED_JSON} (version ${feed.version}); edit prices, then: sign.ts feed --key … --kid …`);
  } else if (cmd === "feed") {
    const input = arg("in") ?? FEED_JSON;
    const text = fs.readFileSync(input, "utf8");
    const feed = parseFeed(text);
    if (Date.parse(feed.issuedAt) > Date.now() + 5 * 60_000) throw new Error("issuedAt is in the future: the app would refuse this feed");
    const payload = JSON.stringify(JSON.parse(text));
    const out = arg("out") ?? FEED_JWS;
    fs.writeFileSync(out, (await sign(payload, FEED_TYP)) + "\n");
    console.log(`signed feed ${feed.version} (${Object.keys(feed.tables).join(", ")}) → ${out}`);
  } else if (cmd === "manifest") {
    const text = fs.readFileSync(need("in"), "utf8");
    const m = parseManifest(text);
    const out = need("out");
    fs.writeFileSync(out, (await sign(JSON.stringify(JSON.parse(text)), MANIFEST_TYP)) + "\n");
    console.log(`signed release manifest ${m.version} (${m.image}) → ${out}`);
  } else if (cmd === "keygen") {
    const out = need("out");
    const kid = need("kid");
    if (insideRepo(out)) throw new Error("write the private key outside the repository");
    if (fs.existsSync(out)) throw new Error(`${out} exists; not overwriting a key`);
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    fs.writeFileSync(out, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    const spki = publicKey.export({ type: "spki", format: "pem" }).toString();
    console.log(`private key → ${out} (mode 600). Add the public key to src/lib/pricing/feed-keys.ts:\n  "${kid}": \`${spki.trim()}\`,`);
  } else {
    console.error("usage: sign.ts init-feed | feed | manifest | keygen (see the header of scripts/pricing/sign.ts)");
    process.exitCode = 2;
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
