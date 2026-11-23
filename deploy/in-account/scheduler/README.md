# Sightline scheduler (optional, in-account)

Runs Sightline's jobs on a schedule without opening any new access to your AWS resources:

```
EventBridge Scheduler ──▶ Lambda (signs a single-use token) ──▶ POST <Sightline>/api/cron/run?job=scan|alerts|digest|iac
```

| Job | What it does | AWS cost |
|---|---|---|
| `scan` | Same read-only scan as the **Scan** button | the scan's usual read calls (CE: about 1–2 requests) |
| `alerts` | Anomalies, budgets and new high-value opportunities → your routing rules (Admin → Notifications) | Up to ~7 Cost Explorer requests (about $0.01 each) when anomaly rules exist, plus 1–2 per budget when budget rules exist. With CUR configured, these are Athena queries instead. Opportunity alerts reuse the stored scan. |
| `digest` | Weekly digest on the weekday set in Admin → Notifications (the schedule checks daily) | as `alerts` |
| `iac` | Hourly (`IacSchedule` / `iac_schedule`): refreshes Sightline's open IaC pull requests so merges and closes fire `iac.pr-merged` / `iac.pr-closed` webhooks. Skipped when the IaC agent is paused or no PR is open. | None (read-only git host API calls). |

Lambda, EventBridge Scheduler and the log group normally fall within the AWS free tier at these volumes.

## Deploy

1. Generate a secret and give the **same value** to both sides:
   ```bash
   SECRET=$(openssl rand -hex 32)
   aws ssm put-parameter --name /sightline/cron-secret --type SecureString --value "$SECRET"
   # and set SIGHTLINE_CRON_SECRET=$SECRET in the Sightline deployment
   ```
2. Deploy one of:
   - CloudFormation: `sightline-scheduler.yaml` (parameters: `SightlineUrl`, optional VPC subnets/security groups if Sightline is private).
   - Terraform: `terraform/` (`sightline_url = "https://…"`).
3. Test: invoke the Lambda with `{"job":"alerts"}` and check **Admin → Schedule** and **Admin → Audit log**.

The token is HMAC-SHA256 over `v1.<timestamp>.<nonce>.<job>`, valid for 5 minutes, single use, and bound to the job. It can only trigger these jobs. It can't read data or change settings. `lambda/index.js` is the function source, and the CloudFormation template inlines the same code.

## Self-hosted cron (no AWS resources)

```cron
0 7 * * * curl -fsS -X POST "$SIGHTLINE_URL/api/cron/run?job=alerts" -H "x-sightline-cron: $(node /opt/sightline/scripts/cron-token.mjs alerts)"
```
