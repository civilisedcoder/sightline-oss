#!/usr/bin/env node
// Runs a live in-account scan against a local Sightline and checks that the
// sandbox waste resources show up as cost opportunities. Read-only.
//
// Usage:
//   terraform -chdir=sandbox/terraform/waste output -json > sandbox/sandbox-outputs.json
//   SIGHTLINE_API_SECRET=... node sandbox/scripts/verify-scan.mjs sandbox/sandbox-outputs.json
// Env: SIGHTLINE_URL (default http://localhost:3000), SIGHTLINE_API_SECRET (required),
//      SCAN_BODY (optional JSON to override the POST body, e.g. for SaaS mode).
import { readFileSync } from "node:fs";

const [, , outputsPath] = process.argv;
const base = process.env.SIGHTLINE_URL ?? "http://localhost:3000";
const secret = process.env.SIGHTLINE_API_SECRET;
if (!secret || !outputsPath) {
  console.error("Usage: SIGHTLINE_API_SECRET=... node verify-scan.mjs <terraform-outputs.json>");
  process.exit(2);
}

const raw = JSON.parse(readFileSync(outputsPath, "utf8").replace(/^\uFEFF/, ""));
const out = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v?.value ?? null]));
const region = out.region ?? "eu-west-2";

const body = process.env.SCAN_BODY
  ? JSON.parse(process.env.SCAN_BODY)
  : { credentialMode: "in-account", regions: [region] };

console.log(`POST ${base}/api/scan ${JSON.stringify({ ...body, externalId: body.externalId ? "****" : undefined })}`);
const res = await fetch(`${base}/api/scan`, {
  method: "POST",
  headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
  body: JSON.stringify(body),
});
if (!res.ok) {
  console.error(`FAIL scan request: HTTP ${res.status} ${await res.text()}`);
  process.exit(1);
}
const scan = await res.json();
const mode = scan.mode ?? scan.scanRun?.mode;
if (mode !== "live") {
  console.error(`FAIL scan ran in "${mode}" mode (fixtures). Sightline could not get AWS credentials.`);
  process.exit(1);
}

const opps = scan.opportunities ?? [];
const has = (checkId, id) =>
  !!id && opps.some((o) => o.checkId === checkId && (o.resource?.id === id || String(o.resource?.arn ?? "").includes(id) || String(o.id).includes(id)));

const expectations = [
  { name: "unattached gp3 volume", checkId: "ec2.unattached-ebs-volumes", id: out.ebs_volume_id, required: true },
  { name: "unassociated Elastic IP", checkId: "ec2.unassociated-elastic-ips", id: out.eip_allocation_id, required: true },
  { name: "idle ALB (empty target group)", checkId: "elbv2.idle-application-load-balancers", id: out.alb_name, required: !!out.alb_name },
  { name: "idle NAT gateway (needs 14+ days age)", checkId: "ec2.idle-nat-gateways", id: out.nat_gateway_id, required: false },
  { name: "old snapshot (needs 90+ days age)", checkId: "ec2.old-ebs-snapshots", id: out.ebs_snapshot_id, required: false },
  { name: "idle t3.nano (14 days, or SIGHTLINE_EC2_IDLE_LOOKBACK_HOURS on the server)", checkId: "ec2.idle-instances", id: out.ec2_instance_id, required: false },
  { name: "stopped instance with EBS", checkId: "ec2.stopped-instances-with-ebs", id: out.stopped_ec2_instance_id, required: !!out.stopped_ec2_instance_id },
  { name: "stopped RDS instance (stop it after apply)", checkId: "rds.stopped-instances", id: out.rds_instance_id, required: false },
  { name: "RDS gp2 storage", checkId: "rds.gp2-storage", id: out.rds_instance_id, required: !!out.rds_instance_id },
  { name: "ECS desiredCount 0 on a load balancer", checkId: "ecs.zero-desired-with-load-balancer", id: out.ecs_service_name, required: !!out.ecs_service_name },
  { name: "EKS cluster with no nodes", checkId: "eks.empty-clusters", id: out.eks_cluster_name, required: !!out.eks_cluster_name },
];

let failed = 0;
for (const e of expectations) {
  if (!e.id) { console.log(`SKIP ${e.name} (not deployed)`); continue; }
  const ok = has(e.checkId, e.id);
  if (ok) console.log(`PASS ${e.name} -> ${e.checkId} (${e.id})`);
  else if (e.required) { failed++; console.log(`FAIL ${e.name} -> ${e.checkId} (${e.id}) not found`); }
  else console.log(`INFO ${e.name} not flagged yet (${e.id}); expected until it is old enough`);
}
const errs = scan.scanRun?.errors ?? [];
if (errs.length) console.log(`NOTE scan reported ${errs.length} error(s): ${JSON.stringify(errs).slice(0, 400)}`);
console.log(`${opps.length} opportunities total. ${failed ? "RESULT: FAIL" : "RESULT: PASS"}`);
process.exit(failed ? 1 : 0);
