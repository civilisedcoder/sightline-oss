# Pricing data

Sightline turns usage into money with list prices: EC2 and EBS hourly and monthly rates, RDS, EKS, ALB, NAT gateway and CloudWatch Logs prices, Bedrock token prices and third-party LLM API prices. Savings, plan-cost estimates and AI-spend comparisons are all calculated from these tables by deterministic code. The AI explainer only describes the results.

Each release ships a copy of these prices (the **bundled** prices). AWS changes prices and adds instance types and models between releases, so Sightline also refreshes them by itself, weekly by default, without waiting for a new version.

## What the sync does

| Source | What | From |
|---|---|---|
| AWS Price List | EC2 (Linux, shared tenancy, on-demand), EBS volume types, gp3 IOPS and throughput, io1/io2 IOPS tiers, NAT gateway, RDS (MySQL, PostgreSQL, MariaDB; single-AZ and Multi-AZ; storage and extras), EKS control plane and extended support, ALB, CloudWatch Logs storage | `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/<Offer>/current/region_index.json`, then each region's `index.csv` |
| AWS Price List | Bedrock on-demand text token prices (standard tier), for the Bedrock regions | the `AmazonBedrock` and `AmazonBedrockFoundationModels` offers, same host |
| Sightline price feed | LLM API list prices that AWS doesn't publish (Anthropic API) | a JSON document signed with Sightline's Ed25519 feed key, verified against the public key built into the app |

The AWS Price List bulk files are public: no AWS credentials, no AWS account and no cost. Sightline never calls the paid AWS Pricing API for this.

The EC2 offer file for one region is large (about 200-300 MB of CSV), so it is **streamed**: rows are parsed as they arrive and only the few thousand prices Sightline uses are kept. Memory stays flat. Each region's file records a published version, and an offer whose version hasn't changed since the last sync isn't downloaded again. A typical weekly run downloads only what AWS republished.

Regions: the bundled regions, `AWS_REGION` and `SIGHTLINE_REGIONS`, or exactly `SIGHTLINE_PRICING_REGIONS`. Bedrock: `us-east-1`, `us-west-2`, `eu-west-1` and the regions above, or exactly `SIGHTLINE_PRICING_BEDROCK_REGIONS`. Prices for anything not synced come from the bundled tables.

## Safety checks

A sync never replaces prices blindly. Every payload is schema-checked, and then each source (one offer in one region, or the feed) is compared with the prices in use:

- more than **20%** of its prices moved by more than **25%**, or
- any price changed by more than **10x**, or
- a price the bundled tables have is missing, or more than **20%** of known prices are missing, or the source is empty

rejects that source. Its last good prices stay in use and the run is reported as `partial`, with the reasons on **Admin → Pricing data** and in the audit log. Other sources still update. The thresholds can be changed with `SIGHTLINE_PRICING_MAX_CHANGED_PCT`, `SIGHTLINE_PRICING_CHANGE_THRESHOLD_PCT` and `SIGHTLINE_PRICING_MAX_MISSING_PCT`.

The feed is also refused when its signature doesn't verify, when it was signed with an unknown key, when it is dated in the future, or when it is older than the feed already in use (no silent rollback).

## Versions, storage and rollback

Each sync that changes anything stores a new **price version** (for example `2026-12-05T11-59-57Z.f21602ef`: time and checksum) with its provenance: for every source, the URL, AWS's published version and date, when it was fetched, its size and SHA-256. Versions live in the platform store (Postgres when `DATABASE_URL` is set, otherwise `.data/platform`). The last three are kept.

Every scan and plan-cost estimate records the price version it used, and pages that show savings say "list prices as of <date>". A scan uses one version from start to finish, even if a sync finishes during it.

**Admin → Pricing data** shows the version in use, the last sync and its sources, the schedule, the change summary, and lets an admin:

- **Sync now**: runs a sync in the background (audited);
- **Use this version**: roll back to one of the stored versions;
- **Use bundled prices**: go back to the prices bundled with this build.

A rollback lasts until the next sync that finds new prices. To stay on a version, set `SIGHTLINE_PRICING_SYNC=external` (or `off`) as well.

## Schedule

| Setting | Effect |
|---|---|
| `SIGHTLINE_PRICING_SYNC=on` (default) | The app syncs on its own: first about 90 seconds after start-up if it has never synced, then every 168 hours. A failed run is retried after 6 hours. |
| `SIGHTLINE_PRICING_SYNC_CRON="17 3 * * 0"` | Use a 5-field cron (UTC) instead of the interval. |
| `SIGHTLINE_PRICING_SYNC_INTERVAL_HOURS` | Change the interval (1-2160). |
| `SIGHTLINE_PRICING_SYNC=external` | The app never starts a sync by itself; use the CLI, the cron endpoint or **Sync now**. |
| `SIGHTLINE_PRICING_SYNC=off` | No sync at all (air-gapped installs). The bundled prices are used; **Sync now** is disabled. |

With several replicas, one runs the sync at a time (a lease in the platform store) and the others load the new version within a minute.

Other ways to run it:

```sh
npm run pricing:sync              # from a checkout, against the configured store
npm run pricing:sync -- --json    # machine-readable result
# self-hosted cron, through the signed endpoint (see docs/operations/runbook.md):
SIGHTLINE_URL=https://sightline.example.com SIGHTLINE_CRON_SECRET=… node scripts/cron-run.mjs pricing
```

The Helm chart has an optional CronJob for this (`pricingSync.cronJob.enabled`, with `pricingSync.mode: external`).

## Network egress

The sync makes plain HTTPS GET requests, without credentials or identifiers, to:

| Host | Why |
|---|---|
| `pricing.us-east-1.amazonaws.com` | AWS Price List region indexes and offer files |
| `signalcost.com` | the signed Sightline LLM price feed (`/sightline/pricing/llm-prices.jws`) |

Restricted networks:

- **Proxy**: Node 22.21+ honours `HTTPS_PROXY` / `NO_PROXY` when `NODE_USE_ENV_PROXY=1` is set.
- **Mirror**: set `SIGHTLINE_PRICING_AWS_BASE_URL` to a mirror that serves the same paths as `https://pricing.us-east-1.amazonaws.com` (`/offers/v1.0/aws/<Offer>/current/region_index.json` and the `index.csv` files it points to). `https` is required, except `http` to localhost.
- **Feed**: the default is `https://signalcost.com/sightline/pricing/llm-prices.jws`. `SIGHTLINE_PRICING_FEED_URL` points at a copy of the signed feed (it is verified the same way wherever it comes from), or `off`.
- **Air-gapped**: `SIGHTLINE_PRICING_SYNC=off`; upgrade Sightline to get newer bundled prices.

## The signed price feed

The feed is a small JSON document (`pricing/feed/llm-prices.json` in the repository) signed as a compact JWS with Ed25519 (`alg: EdDSA`, `typ: sightline-price-feed+jws`, `kid` naming the key). The app embeds the public keys it accepts in `src/lib/pricing/feed-keys.ts` and accepts nothing else.

Maintainers publish a new feed with:

```sh
npm run pricing:sign -- feed --key /secure/location/feed-signing-key.pem --kid <key id>
```

The private key never goes into the repository: the script refuses a key inside the checkout, `*.pem` is ignored by git, and the release export rejects private key blocks. It is separate from the licence-signing key and is used only to sign the feed and Enterprise release manifests.

### Keys

| Key id | Where it is trusted | Private half |
|---|---|---|
| `spf-prod-2026-12` | every build | the `SIGHTLINE_PRICING_FEED_KEY` secret of the private Sightline repository, plus an offline copy held by the maintainers |
| `spf-dev-2026-12` | tests and local development only: it is dropped when `NODE_ENV=production` (`next build`, the container image), so a production install never accepts dev-signed prices | a throwaway key on a maintainer machine |

To rotate: add the new key id to `src/lib/pricing/feed-keys.ts`, update the secret, re-sign and release, then drop the old key id in a later release (installs still on the old release keep working until they upgrade).

### Publishing

1. Edit `pricing/feed/llm-prices.json` (bump `version` and `issuedAt`) and merge to `main`.
2. The *Sign price feed* workflow (`.github/workflows/pricing-feed.yml`, private repository only, never exported) signs it with the production key, commits the new `pricing/feed/llm-prices.jws`, and uploads both files as the `sightline-pricing-feed` artifact.
3. Copy `llm-prices.json` and `llm-prices.jws` to `public/sightline/pricing/` in the SignalCost website repository and deploy. They are served at `https://signalcost.com/sightline/pricing/`. Installs fetch the `.jws` (the `.json` is the readable source).

Installs verify the signature and the schema on every download, so a bad copy on the host is rejected rather than trusted.
