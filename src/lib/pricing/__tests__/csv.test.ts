import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CsvLimitError, readOfferCsv } from "@/lib/pricing/csv";
import { chunked, fixture } from "./helpers";

const enc = (s: string) => Buffer.from(s, "utf8");
const META = '"FormatVersion","v1.0"\n"Disclaimer","x, with a comma"\n"Publication Date","2026-12-03T19:01:39Z"\n"Version","20261203190139"\n"OfferCode","AmazonEC2"\n';

describe("pricing: streaming offer CSV reader", () => {
  it("reads the metadata preamble, the header and quoted rows", async () => {
    const rows: Record<string, string>[] = [];
    const s = await readOfferCsv(chunked(enc(META + '"SKU","Desc","Price"\n"A","says ""hi"", ok","1.5"\n"B",,"2"\r\n'), 7), (get) => rows.push({ sku: get("SKU"), desc: get("Desc"), price: get("Price"), none: get("Missing") }));
    assert.deepEqual(s.meta, { formatVersion: "v1.0", publicationDate: "2026-12-03T19:01:39Z", version: "20261203190139", offerCode: "AmazonEC2" });
    assert.equal(s.rows, 2);
    assert.deepEqual(rows, [
      { sku: "A", desc: 'says "hi", ok', price: "1.5", none: "" },
      { sku: "B", desc: "", price: "2", none: "" },
    ]);
    assert.match(s.sha256, /^[0-9a-f]{64}$/);
  });

  it("gives the same result whatever the chunk boundaries (multi-byte characters too)", async () => {
    const body = enc(META + '"SKU","Desc"\n"A","Zürich – Δ"\n"B","line1\nline2"\n');
    const collect = async (size: number) => {
      const out: string[] = [];
      const s = await readOfferCsv(chunked(body, size), (g) => out.push(`${g("SKU")}=${g("Desc")}`));
      return { out, sha: s.sha256, bytes: s.bytes };
    };
    const a = await collect(1);
    const b = await collect(1 << 16);
    assert.deepEqual(a, b);
    assert.deepEqual(a.out, ["A=Zürich – Δ", "B=line1\nline2"]);
    assert.equal(a.bytes, body.length);
  });

  it("stops at the byte limit", async () => {
    await assert.rejects(readOfferCsv(chunked(fixture("AmazonEKS-eu-west-2.csv")), () => {}, { maxBytes: 1000 }), CsvLimitError);
  });

  it("parses a recorded AWS offer file", async () => {
    let n = 0;
    const s = await readOfferCsv(chunked(fixture("AmazonEC2-eu-west-2.csv")), (g) => {
      if (g("TermType")) n++;
    });
    assert.equal(s.meta.offerCode, "AmazonEC2");
    assert.equal(s.rows, n);
    assert.ok(n > 100);
  });
});
