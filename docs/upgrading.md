# Upgrading Sightline

Sightline tells you when a newer release is out, and upgrading is a matter of running a newer image. Your data, settings and secrets stay where they are, and database migrations run by themselves.

## Which version am I running?

Your version and edition are at the bottom of the sidebar. Open **About** for the details:

- version, git commit and build date;
- edition and licence: **Community (AGPL-3.0)**, or **Enterprise** with licensee, tier, expiry and the number of licensed AWS accounts;
- whether a newer release is out, plus upgrade steps for your edition;
- the list-price version calculations use (see [Pricing data](pricing-data.md)).

The same information is available from `GET /api/v1/version` with any API key.

## How Sightline finds new releases

About once a week, Sightline checks for a newer release of **your edition**:

| Edition | Checks | Images |
|---|---|---|
| Community | the public GitHub releases of `civilisedcoder/sightline-oss` (`api.github.com`) | `ghcr.io/civilisedcoder/sightline:<version>`, chart `oci://ghcr.io/civilisedcoder/charts/sightline` |
| Enterprise | the signed release manifest at `https://signalcost.com/sightline/enterprise/releases/latest.jws` (override with `SIGHTLINE_UPDATE_URL`) | `ghcr.io/civilisedcoder/sightline-enterprise:<version>` (registry access comes with your Enterprise licence) |

When a newer version is out, admins see a banner with the release notes, the new image tag and a link to these steps, and the sidebar shows "<version> available". The banner can be dismissed per version.

The check is a plain HTTPS GET. Sightline sends nothing about your installation: no install ID, no usage, no account data. The Enterprise feed is signed with Sightline's Ed25519 key and ignored unless the signature verifies. A manifest for the other edition is also refused, so an install is never pointed at the wrong image repository. If the check fails (no network, proxy, rate limit), nothing is shown and it tries again a day later.

Turn it off with `SIGHTLINE_UPDATE_CHECK=off` (Helm: `updateCheck.enabled: false`). Admins can also run it on demand from **About → Check now**.

## Before you upgrade

1. **Read the release notes** for the versions between yours and the new one. Each release has an **Upgrading** section that lists anything to do by hand: new required settings, renamed variables, chart value changes.
2. **Back up the database.** Migrations only add tables and columns, but a backup makes any rollback simple:
   - Compose with the bundled Postgres: `docker compose exec -T postgres pg_dump -U sightline -d sightline --format=custom > sightline-$(date -u +%Y%m%d).dump` (`scripts/upgrade.sh` does this for you).
   - Kubernetes with the bundled Postgres: `kubectl -n sightline exec statefulset/sightline-postgres -- pg_dump -U sightline -d sightline --format=custom > sightline.dump`.
   - Your own Postgres: your usual backup.
   - File storage (no `DATABASE_URL`): copy the `/app/.data` volume.
3. Keep your secrets (`SIGHTLINE_ENCRYPTION_KEY` or the KMS key, `SIGHTLINE_API_SECRET`). Stored credentials can only be read with the same key.

## Docker Compose

**With the published image** (`SIGHTLINE_PULL=1`, or `SIGHTLINE_IMAGE` set in `.env`):

```sh
./scripts/upgrade.sh 0.3.0     # backs up, pins SIGHTLINE_IMAGE=…:0.3.0 in .env, pulls, restarts, waits
# or by hand:
#   set SIGHTLINE_IMAGE=ghcr.io/civilisedcoder/sightline:0.3.0 in .env
docker compose pull sightline && docker compose up -d
```

Pin a version tag (`:0.3.0`) in production so a restart never changes the version by surprise. `:latest` always moves to the newest release; `:0.3` follows patch releases of 0.3.

**Built from source** (the quickstart default: `docker compose up --build`):

```sh
./scripts/upgrade.sh --source v0.3.0     # backs up, checks out the tag, rebuilds, restarts
# or by hand:
git fetch --tags && git checkout v0.3.0
SIGHTLINE_BUILD_SHA=$(git rev-parse --short HEAD) docker compose up -d --build
```

`SIGHTLINE_BUILD_SHA` puts the commit on the About page.

## Helm

```sh
helm upgrade sightline oci://ghcr.io/civilisedcoder/charts/sightline --version 0.3.0 \
  -n sightline --reuse-values
kubectl -n sightline rollout status deploy/sightline
```

The chart's `appVersion` sets the image tag. Use `--set image.tag=0.3.0` only to run a different image than the chart's default. Enterprise: set `image.repository` to `ghcr.io/civilisedcoder/sightline-enterprise`.

## Plain Kubernetes manifests

Change the image tag in `deploy/k8s/sightline.yaml` (or with kustomize `images:`), apply, and wait:

```sh
kubectl -n sightline set image deployment/sightline sightline=ghcr.io/civilisedcoder/sightline:0.3.0
kubectl -n sightline rollout status deployment/sightline
```

## What happens on start-up

- **Migrations** (`db/migrations`) run in order on the first database call. They are additive, so the previous version still runs against the new schema.
- **Prices**: the new image brings newer bundled prices. With the price sync on (the default), Sightline also keeps refreshing list prices weekly between releases, so you don't need to upgrade just to get current AWS or LLM prices. Synced price versions are kept across upgrades. See [Pricing data](pricing-data.md).
- Settings, users, API keys, connections, reports and the audit log carry over unchanged.

## Rolling back

1. Run the previous image tag again (Compose: put the old `SIGHTLINE_IMAGE` back; source: `git checkout <old tag>` and rebuild; Helm: `helm rollback sightline`; kubectl: set the old image).
2. Usually that's all: migrations only add tables and columns, and an older version ignores them.
3. If a migration itself failed, or the release notes say a rollback needs it, restore the backup: stop Sightline, then `pg_restore --clean --if-exists -d sightline sightline.dump` (Compose: `docker compose exec -T postgres pg_restore -U sightline -d sightline --clean --if-exists < sightline.dump`), then start the old version.

## Moving from Community to Enterprise

Enterprise is the same application with the `ee/` features and a licence:

1. Back up as above.
2. Switch the image to `ghcr.io/civilisedcoder/sightline-enterprise` (Compose `SIGHTLINE_IMAGE`, Helm `image.repository` / `image.tag`), and keep the same database, volume and secrets.
3. Set the licence: `SIGHTLINE_LICENSE_KEY` (or `SIGHTLINE_LICENSE_FILE` pointing at a mounted secret).
4. Nothing to set for update checks: an Enterprise build follows the Enterprise release manifest by default. Set `SIGHTLINE_UPDATE_URL` only to use a mirror.
5. Start it. **About** should show **Enterprise** with your licensee and expiry. All Community data stays as it was.

Going back to Community works the same way in reverse. Enterprise-only data stays in the database unused, and comes back if you return.

## Air-gapped installs

Set `SIGHTLINE_UPDATE_CHECK=off` and `SIGHTLINE_PRICING_SYNC=off`. Copy the new image into your registry (`docker pull` / `docker save` / `docker load`, or `crane copy`), then follow the steps above with your registry's image name.
