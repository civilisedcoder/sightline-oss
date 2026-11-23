/** Real SDK transport + production scanner checks; all resources are emulated. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { EC2Client, CreateVolumeCommand, DeleteVolumeCommand, AllocateAddressCommand, ReleaseAddressCommand, DescribeVolumesCommand } from "@aws-sdk/client-ec2";
import { CloudWatchClient, PutMetricDataCommand, GetMetricDataCommand } from "@aws-sdk/client-cloudwatch";
import { CostExplorerClient, GetCostAndUsageCommand } from "@aws-sdk/client-cost-explorer";
import { BedrockClient, ListFoundationModelsCommand, GetModelInvocationLoggingConfigurationCommand } from "@aws-sdk/client-bedrock";
import { awsConfig } from "../../src/lib/aws/endpoint";
import { runScan } from "../../src/lib/scan-engine/runner";

async function main() {
  assert.match(process.env.SIGHTLINE_AWS_ENDPOINT ?? "", /^https:\/\/127\.0\.0\.1:\d+$/);
  const opts = awsConfig({ region: "us-east-1", maxAttempts: 1, requestHandler: { requestTimeout: 10000 } });
  const ec2 = new EC2Client(opts);
  const cw = new CloudWatchClient(opts);
  const ce = new CostExplorerClient(opts);
  const bedrock = new BedrockClient(opts);
  const probes: { operation: string; status: string; detail: string }[] = [];
  async function probe(operation: string, call: () => Promise<string>) {
    try { probes.push({ operation, status: "responded", detail: await call() }); }
    catch (e) {
      const err = e as Error & { $metadata?: { httpStatusCode?: number } };
      probes.push({ operation, status: "error", detail: `${err.name} (HTTP ${err.$metadata?.httpStatusCode ?? "unknown"})` });
    }
  }
  let volumeId: string | undefined;
  let allocationId: string | undefined;
  try {
    const volume = await ec2.send(new CreateVolumeCommand({ AvailabilityZone: "us-east-1a", Size: 100, VolumeType: "gp3", TagSpecifications: [{ ResourceType: "volume", Tags: [{ Key: "Name", Value: "sightline-emulator-test" }] }] }));
    volumeId = volume.VolumeId;
    assert.ok(volumeId);
    // Some versions transition creating -> available asynchronously.
    for (let i = 0; i < 20; i++) {
      const state = await ec2.send(new DescribeVolumesCommand({ VolumeIds: [volumeId] }));
      if (state.Volumes?.[0]?.State === "available") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const address = await ec2.send(new AllocateAddressCommand({ Domain: "vpc" }));
    allocationId = address.AllocationId;
    assert.ok(allocationId);
    const scan = await runScan({ module: "aws", regions: ["us-east-1"], credentialMode: "local", forceFixtures: false, checkIds: ["ec2.unattached-ebs-volumes", "ec2.unassociated-elastic-ips"] });
    assert.equal(scan.scanRun.mode, "live"); // SDK path, not Sightline fixtures.
    assert.equal(scan.scanRun.status, "succeeded");
    assert.ok(scan.findings.some((f) => f.resourceArn?.endsWith(`:volume/${volumeId}`)));
    assert.ok(scan.findings.some((f) => f.resourceArn?.endsWith(`:elastic-ip/${allocationId}`)));
    assert.ok(scan.opportunities.some((o) => o.resource.id === volumeId));
    assert.ok(scan.opportunities.some((o) => o.resource.id === allocationId));
    probes.push({ operation: "Sightline AWS scan", status: "passed", detail: "Production EBS and EIP checks found both seeded resources and produced cost opportunities; no fixtures." });

    const end = new Date();
    const start = new Date(end.getTime() - 86400000);
    await probe("CloudWatch PutMetricData → GetMetricData", async () => {
      // Custom metric tests transport/aggregation; it does not manufacture AWS/Bedrock usage.
      await cw.send(new PutMetricDataCommand({ Namespace: "Sightline/EmulatorTest", MetricData: [{ MetricName: "InputTokenCount", Timestamp: new Date(end.getTime() - 60000), Value: 1200, Unit: "Count" }] }));
      const result = await cw.send(new GetMetricDataCommand({ StartTime: start, EndTime: end, MetricDataQueries: [{ Id: "tokens", MetricStat: { Metric: { Namespace: "Sightline/EmulatorTest", MetricName: "InputTokenCount" }, Period: 86400, Stat: "Sum" }, ReturnData: true }] }));
      const total = result.MetricDataResults?.[0]?.Values?.reduce((a, b) => a + b, 0) ?? 0;
      assert.equal(total, 1200);
      return "Seeded custom metric summed to 1200; synthetic usage, not model inference.";
    });
    await probe("Bedrock ListFoundationModels", async () => {
      const result = await bedrock.send(new ListFoundationModelsCommand({}));
      return `${result.modelSummaries?.length ?? 0} catalog entries; catalog access does not verify inference or pricing.`;
    });
    await probe("Bedrock GetModelInvocationLoggingConfiguration", async () => {
      const result = await bedrock.send(new GetModelInvocationLoggingConfigurationCommand({}));
      return result.loggingConfig ? "Logging configuration returned." : "No logging destination configured in the emulator.";
    });
    await probe("Cost Explorer GetCostAndUsage", async () => {
      const result = await ce.send(new GetCostAndUsageCommand({ TimePeriod: { Start: start.toISOString().slice(0, 10), End: end.toISOString().slice(0, 10) }, Granularity: "DAILY", Metrics: ["UnblendedCost"], Filter: { Dimensions: { Key: "SERVICE", Values: ["Amazon Bedrock"] } } }));
      return `${result.ResultsByTime?.length ?? 0} time buckets returned. Emulated billing is not real spend or evidence of savings.`;
    });
    const report = { capturedAt: new Date().toISOString(), endpoint: process.env.SIGHTLINE_AWS_ENDPOINT, scope: "Single-region local emulator. No real AWS calls or model inference.", probes, limitations: ["No real billing, model quality, inference latency or realised savings validation.", "IAM, cross-account and cross-region security require real AWS tests.", "Bedrock cost and invocation-log arithmetic remain covered by deterministic fixtures and unit tests." ] };
    await mkdir("docs/test-evidence/aws-emulator", { recursive: true });
    await writeFile("docs/test-evidence/aws-emulator/result.json", JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify(report, null, 2));
    if (probes.some((p) => p.operation.startsWith("CloudWatch") && p.status === "error")) process.exitCode = 1;
  } finally {
    if (allocationId) await ec2.send(new ReleaseAddressCommand({ AllocationId: allocationId }));
    if (volumeId) await ec2.send(new DeleteVolumeCommand({ VolumeId: volumeId }));
    ec2.destroy(); cw.destroy(); ce.destroy(); bedrock.destroy();
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
