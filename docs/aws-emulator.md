# Testing Sightline with AWS Emulator

AWS Emulator is useful as an additional local integration layer for Sightline's
AWS SDK transport and resource discovery. It does **not** replace billing,
security, multi-account or multi-region validation on AWS.

## Verified on 13 November 2026

Sightline base revision: `f5bbd07`. AWS Emulator: `1.0.348`, release `2026.11.13`,
commit `7461ab1bbe540afe8063ce03ee5477ebb649df48`. The emulator was downloaded from
AWS's official Linux package distribution and run on loopback with authentication
enabled and telemetry disabled. No real AWS credentials or customer data were used.

| Workflow | Observed result | What this verifies |
| --- | --- | --- |
| Create a 100 GiB gp3 volume and allocate an Elastic IP; run Sightline's real EBS/EIP scanner checks | Passed: both resources discovered, cost opportunities emitted, no Sightline fixtures | SDK signing, HTTPS, deserialization, discovery and finding-to-opportunity mapping |
| CloudWatch `PutMetricData` → `GetMetricData` | Passed: custom test metric sums to 1,200 | Metric transport and aggregation, using synthetic input |
| Bedrock `ListFoundationModels` | Returned 132 catalog entries | Catalog API transport only |
| Bedrock `GetModelInvocationLoggingConfiguration` | Responded with no destination configured | Empty configuration path only |
| Cost Explorer `GetCostAndUsage`, filtered to Amazon Bedrock | **HTTP 501 `NotImplemented`** | A current blocker to end-to-end billed-spend testing |

This is a narrow compatibility check, not a claim that every Sightline AWS check
works. The scan's internal `mode: live` means it used the SDK instead of Sightline
fixtures; all requests still went to the local emulator.

## Run it

Install the official emulator using the
[Linux instructions](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-linux.html),
then in one terminal:

```sh
aws-emulator --telemetry off -p 9297
```

In the Sightline checkout, after `npm ci`:

```sh
npm run test:aws-emulator
# For a different running emulator port:
SIGHTLINE_EMULATOR_PORT=9300 npm run test:aws-emulator
```

The runner whitelists its environment, reads only the running emulator's generated
credentials and CA from `~/.aws/emulator/<port>/`, disables EC2 metadata credentials,
sets Sightline's existing loopback-only endpoint override, and disables the AI
explainer. Node trusts the emulator certificate through `NODE_EXTRA_CA_CERTS`;
TLS verification stays on. It creates test resources, runs the production scanner
checks, probes the relevant APIs, writes the report and cleans up its volume and
address. Use a fresh emulator instance for each CI job; state disappears on exit.
The explicit endpoint and test-only identity are the isolation mechanism; proxy
settings are defense in depth, not an outbound-network sandbox.

The EBS/EIP assertions and custom metric round-trip must pass. Optional API probes
record errors such as HTTP 501 rather than pretending an unsupported service works.
Review the JSON report when upgrading the emulator. Pin the emulator version in CI
and retain its version output with the report.

## Bedrock costs: what to test where

Sightline's Bedrock spend collector never invokes a model. It reconciles Cost
Explorer billed costs with CloudWatch token usage and can allocate billed rows
using S3 invocation logs. A local resource catalog or synthetic token count does
not establish a real bill, model output quality, inference latency or savings.

- Keep deterministic tests for pricing, model matching, billed-versus-estimated
  reconciliation, invocation-log allocation and missing-coverage behavior:
  `node --import tsx --test src/lib/ai-spend/__tests__/*.test.ts`.
- Use the emulator for supported catalog, resource and metric operations. S3 log
  integration already has a separate Floci suite; that path was not newly verified
  against AWS Emulator by this check.
- Keep a small read-only AWS validation for real Cost Explorer/CUR and historical
  `AWS/Bedrock` metrics/logs. Such reads may themselves have API/storage charges;
  generating Bedrock calls is unnecessary when suitable historical data exists.
- Verify IAM, role trust/External ID, Organizations and region isolation on real AWS.
  AWS explicitly says emulator success does not validate security controls.

The SignalCost showcase uses screenshots of Sightline running its built-in sample
data. They demonstrate AWS waste discovery, Bedrock bill reconciliation and log
coverage; they are not emulator billing output or customer savings claims.

## Sources

- [AWS launch announcement, 11 November 2026](https://aws.amazon.com/about-aws/whats-new/2026/11/aws-emulator-now-available/)
- [SDK configuration and certificate trust](https://docs.aws.amazon.com/emulator/latest/userguide/point-sdk-to-emulator.html)
- [Fidelity and unsupported operations](https://docs.aws.amazon.com/emulator/latest/userguide/fidelity.html)
- [Security limitations](https://docs.aws.amazon.com/emulator/latest/userguide/security.html)
- [Official releases and fidelity scores](https://github.com/aws/aws-emulator/releases)
