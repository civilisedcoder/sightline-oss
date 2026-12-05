/** Shared test helpers: recorded offer-file fixtures served by a fake fetch, and an Ed25519 test key. */
import fs from "node:fs";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { CompactSign, importPKCS8 } from "jose";

export const FIXTURES = path.join(process.cwd(), "src/lib/pricing/__tests__/fixtures");
export const BASE = "https://pricing.test";

export function fixture(name: string): Buffer {
  return fs.readFileSync(path.join(FIXTURES, name));
}

export async function* chunked(buf: Buffer, size = 4096): AsyncIterable<Uint8Array> {
  for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size);
}

/** Test signing key (generated per run; never the real feed key). */
export function testKey(kid = "test-key") {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const pub = publicKey.export({ type: "spki", format: "pem" }).toString();
  return {
    kid,
    keys: { [kid]: pub } as Record<string, string>,
    async sign(payload: unknown, typ: string, header: Record<string, unknown> = {}) {
      const k = await importPKCS8(pem, "EdDSA");
      return new CompactSign(new TextEncoder().encode(typeof payload === "string" ? payload : JSON.stringify(payload))).setProtectedHeader({ alg: "EdDSA", typ, kid, ...header }).sign(k);
    },
  };
}

/** Offer files per offer/region: { version (14 digits), body }. */
export type Offers = Record<string, Record<string, { version: string; body: Buffer }>>;

export function defaultOffers(version = "20261201000000"): Offers {
  const eu = (f: string) => ({ "eu-west-2": { version, body: fixture(`${f}-eu-west-2.csv`) } });
  return {
    AmazonEC2: eu("AmazonEC2"),
    AmazonRDS: eu("AmazonRDS"),
    AmazonEKS: eu("AmazonEKS"),
    AWSELB: eu("AWSELB"),
    AmazonCloudWatch: eu("AmazonCloudWatch"),
    AmazonBedrock: { "us-east-1": { version, body: fixture("AmazonBedrock-us-east-1.csv") } },
    AmazonBedrockFoundationModels: { "us-east-1": { version, body: fixture("AmazonBedrockFoundationModels-us-east-1.csv") } },
  };
}

/** A fetch that serves region indexes and CSVs from `offers`, plus extra URL → body routes. Records every URL. */
export function fakeFetch(offers: Offers, extra: Record<string, () => Response> = {}) {
  const calls: string[] = [];
  const f = async (url: string): Promise<Response> => {
    calls.push(url);
    if (extra[url]) return extra[url]!();
    const u = new URL(url);
    let m = /^\/offers\/v1\.0\/aws\/([A-Za-z0-9]+)\/current\/region_index\.json$/.exec(u.pathname);
    if (m) {
      const o = offers[m[1]!];
      if (!o) return new Response("not found", { status: 404 });
      const regions = Object.fromEntries(Object.entries(o).map(([r, v]) => [r, { regionCode: r, currentVersionUrl: `/offers/v1.0/aws/${m![1]}/${v.version}/${r}/index.json` }]));
      return Response.json({ formatVersion: "v1.0", regions });
    }
    m = /^\/offers\/v1\.0\/aws\/([A-Za-z0-9]+)\/(\d{14})\/([a-z0-9-]+)\/index\.csv$/.exec(u.pathname);
    if (m) {
      const v = offers[m[1]!]?.[m[3]!];
      if (!v || v.version !== m[2]) return new Response("not found", { status: 404 });
      return new Response(new Uint8Array(v.body));
    }
    return new Response("not found", { status: 404 });
  };
  return { f, calls };
}

/** Scale every PricePerUnit in an offer CSV (to simulate a bad publication). */
export function scalePrices(body: Buffer, factor: number): Buffer {
  const lines = body.toString("utf8").split("\n");
  const header = lines[5]!.split('","').map((h) => h.replace(/"/g, ""));
  const col = header.indexOf("PricePerUnit");
  return Buffer.from(
    lines
      .map((l, i) => {
        if (i <= 5 || !l) return l;
        // Values are quoted; empty fields are bare. Split on commas outside quotes.
        const cells = l.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, ""));
        const v = Number(cells[col]!.replace(/"/g, ""));
        if (Number.isFinite(v)) cells[col] = `"${(v * factor).toFixed(10)}"`;
        return cells.join(",");
      })
      .join("\n")
  );
}
