import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readOfferCsv } from "@/lib/pricing/csv";
import { COLLECTORS, bareUsage, bedrockCollector, type AwsPriceSource } from "@/lib/pricing/aws-offers";
import { bundledPrices } from "@/lib/pricing/bundled";
import { chunked, fixture } from "./helpers";

async function collect(src: AwsPriceSource, file: string, region = "eu-west-2") {
  const c = COLLECTORS[src](region);
  await readOfferCsv(chunked(fixture(file)), (g) => c.onRow(g));
  return c.result();
}

describe("pricing: AWS Price List collectors (recorded fixtures, eu-west-2 / us-east-1)", () => {
  it("strips usage-type region prefixes and refuses other regions' rows", () => {
    assert.equal(bareUsage("EUW2-BoxUsage:m5.large", "eu-west-2"), "BoxUsage:m5.large");
    assert.equal(bareUsage("BoxUsage:m5.large", "us-east-1"), "BoxUsage:m5.large");
    assert.equal(bareUsage("USE1-BoxUsage:m5.large", "us-east-1"), "BoxUsage:m5.large");
    assert.equal(bareUsage("EUW2-BoxUsage:m5.large", "us-east-1"), undefined);
    assert.equal(bareUsage("BoxUsage:m5.large", "eu-west-2"), undefined);
  });

  it("EC2: Linux shared on-demand instance hours, NAT, EBS volumes and gp3/io performance", async () => {
    const { prices, conflicts } = await collect("aws-ec2", "AmazonEC2-eu-west-2.csv");
    assert.deepEqual(conflicts, []);
    // Only Linux / shared / no pre-installed software / used capacity: one price, not the RHEL, SUSE, dedicated or reservation rows.
    assert.equal(prices["aws:ec2:eu-west-2:m5.large"], 0.111);
    assert.equal(prices["aws:nat-hour:eu-west-2"], 0.05);
    assert.equal(prices["aws:nat-gb:eu-west-2"], 0.05);
    assert.equal(prices["aws:ebs:eu-west-2:gp3"], 0.0928);
    assert.equal(prices["aws:ebs:eu-west-2:gp2"], 0.116);
    assert.equal(prices["aws:ebs-gp3-iops:eu-west-2"], 0.0058);
    // Throughput is published per GiBps-month; Sightline prices per MiBps-month.
    assert.equal(prices["aws:ebs-gp3-mibps:eu-west-2"], 0.0464);
    assert.equal(prices["aws:ebs-piops:eu-west-2:io2:32000"], 0.076);
    assert.equal(prices["aws:ebs-piops:eu-west-2:io2:64000"], 0.0532);
    assert.equal(prices["aws:ebs-piops:eu-west-2:io2:inf"], 0.03724);
    assert.ok(!Object.keys(prices).some((k) => !k.includes("eu-west-2")));
  });

  it("EC2 prices from the fixture agree with the bundled tables", async () => {
    const { prices } = await collect("aws-ec2", "AmazonEC2-eu-west-2.csv");
    const bundled = bundledPrices();
    const compared = Object.keys(prices).filter((k) => bundled[k] !== undefined);
    assert.ok(compared.length >= 8);
    for (const k of compared) assert.equal(prices[k], bundled[k], k);
  });

  it("RDS: licence-free engines by deployment, storage and extras", async () => {
    const { prices, conflicts } = await collect("aws-rds", "AmazonRDS-eu-west-2.csv");
    assert.deepEqual(conflicts, []);
    assert.equal(prices["aws:rds:eu-west-2:postgres:single:db.t3.micro"], 0.021);
    assert.equal(prices["aws:rds:eu-west-2:mysql:multi:db.m5.large"], 0.396);
    assert.equal(prices["aws:svc:eu-west-2:rdsStoragePerGBMonth.gp3"], 0.133);
    assert.equal(prices["aws:svc:eu-west-2:rdsMultiAzStoragePerGBMonth.gp2"], 0.266);
    assert.equal(prices["aws:svc:eu-west-2:rdsSnapshotPerGBMonth"], 0.1);
    assert.equal(prices["aws:rds-extra:eu-west-2:multi:gp3ExtraIopsMonth"], 0.046);
  });

  it("EKS, ALB and CloudWatch Logs", async () => {
    assert.deepEqual((await collect("aws-eks", "AmazonEKS-eu-west-2.csv")).prices, { "aws:svc:eu-west-2:eksClusterPerHour": 0.1, "aws:svc:eu-west-2:eksExtendedSupportExtraPerHour": 0.5 });
    assert.deepEqual((await collect("aws-elb", "AWSELB-eu-west-2.csv")).prices, { "aws:svc:eu-west-2:albPerHour": 0.02646 });
    assert.deepEqual((await collect("aws-cloudwatch", "AmazonCloudWatch-eu-west-2.csv")).prices, { "aws:svc:eu-west-2:logsStoragePerGBMonth": 0.0315 });
  });

  it("drops a key whose rows disagree instead of guessing", async () => {
    const c = COLLECTORS["aws-eks"]("eu-west-2");
    const row = (price: string) => (col: string) =>
      ({ TermType: "OnDemand", Currency: "USD", "Location Type": "AWS Region", StartingRange: "0", PricePerUnit: price, usageType: "EUW2-AmazonEKS-Hours:perCluster", Unit: "Hours", Operation: "CreateOperation" })[col] ?? "";
    c.onRow(row("0.10"));
    c.onRow(row("0.20"));
    assert.equal(c.result().prices["aws:svc:eu-west-2:eksClusterPerHour"], undefined);
  });

  it("Bedrock: standard on-demand text tokens across both offers, per 1M tokens", async () => {
    const b = bedrockCollector("us-east-1");
    for (const offer of ["AmazonBedrock", "AmazonBedrockFoundationModels"]) {
      const s = await readOfferCsv(chunked(fixture(`${offer}-us-east-1.csv`)), (g) => b.onRow(g, offer));
      b.setPublication(s.meta.publicationDate);
    }
    const { rows, conflicts } = b.result();
    assert.deepEqual(conflicts, []);
    const by = Object.fromEntries(rows.map((r) => [r.model, r]));
    assert.deepEqual(Object.keys(by).sort(), ["Claude 3 Haiku", "Claude Haiku 4.5", "Claude Sonnet 4.5", "Nova Micro", "Nova Pro"]);
    assert.equal(by["Claude 3 Haiku"]!.inputPer1M, 0.25);
    assert.equal(by["Claude 3 Haiku"]!.outputPer1M, 1.25);
    assert.equal(by["Claude Sonnet 4.5"]!.cacheReadPer1M, 0.33);
    assert.match(by["Claude Sonnet 4.5"]!.source, /AmazonBedrockFoundationModels\/current\/us-east-1/);
    assert.equal(by["Nova Pro"]!.provider, "Amazon");
    assert.equal(by["Nova Pro"]!.effectiveDate, "2026-12-04");
    for (const r of rows) assert.deepEqual(r.regions, ["us-east-1"]);
  });
});
