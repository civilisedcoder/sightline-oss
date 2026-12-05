# Deploy with Docker

The fastest way to run Sightline Community is Docker. Nothing in these steps calls AWS; you only connect a read-only role after you have looked around on sample data.

## One command (Compose + Postgres)

You need Docker with Compose v2 and `openssl`.

```sh
git clone https://github.com/civilisedcoder/sightline-oss.git sightline
cd sightline
./scripts/quickstart.sh
```

The script writes a `.env` file with fresh random secrets (mode 600, ignored by git), builds the image, and starts Sightline with a Postgres container. When it prints the URLs:

| URL | What it is |
|---|---|
| http://localhost:3000 | First run: **Set your admin password**. Afterwards: sign in |
| http://localhost:3000/login | Sign in with your admin account, or with `grep SIGHTLINE_API_SECRET .env` (Use the API secret instead) |
| http://localhost:3000/docs/api/explorer | Interactive API explorer (Swagger UI) |
| http://localhost:3000/api/health | Liveness probe (`{"status":"ok","version":"..."}`) |

Stop with `docker compose down` (add `-v` to delete the database volume too).

`scripts/quickstart.sh` builds the image from this checkout unless you set `SIGHTLINE_PULL=1` (then it uses `SIGHTLINE_IMAGE`, default `ghcr.io/civilisedcoder/sightline:latest`). Override the published port with `SIGHTLINE_PORT=8080`.

The Compose file runs the app as a non-root user, with a read-only root filesystem, dropped capabilities and `no-new-privileges`. Secrets come from `.env` (see `.env.example`).

## docker run (file storage, no Postgres)

Enough for a quick look; data lives in a volume (or in the container if you omit it):

```sh
docker build -t sightline .
docker run --rm -p 3000:3000 \
  -e SIGHTLINE_API_SECRET="$(openssl rand -hex 32)" \
  -e SIGHTLINE_ENCRYPTION_KEY="$(openssl rand -base64 32)" \
  -v sightline-data:/app/.data \
  sightline
```

Or pull a released image:

```sh
docker run --rm -p 3000:3000 \
  -e SIGHTLINE_API_SECRET="$(openssl rand -hex 32)" \
  ghcr.io/civilisedcoder/sightline:0.1.0
```

The image is a multi-stage Next.js standalone build, runs as `node` (uid 1000), exposes port 3000, and health-checks `/api/health`.

## Production notes

- Put Postgres behind `DATABASE_URL` (Compose already does this). Keep `SIGHTLINE_ENCRYPTION_KEY` and `SIGHTLINE_API_SECRET` out of the image and the compose file; use an env file or a secret store.
- Terminate TLS in front of the container and set `SIGHTLINE_PUBLIC_URL` to the public origin (no trailing slash).
- For scans, prefer an instance or task role. On a laptop, uncomment the `~/.aws` volume and `AWS_PROFILE` in `docker-compose.yml` and use a **read-only** profile. See [Connecting AWS](connect-setup.md).
- Cost Explorer API requests cost $0.01 each once you point Sightline at a real account. Athena queries are billed by AWS. A scan makes a small, bounded number of them.
- Outbound HTTPS: the weekly list-price refresh reaches `pricing.us-east-1.amazonaws.com` and `signalcost.com`, and the release check reaches `api.github.com` (Community) or `signalcost.com` (Enterprise) ([Pricing data](pricing-data.md)). Set `SIGHTLINE_PRICING_SYNC=off` and `SIGHTLINE_UPDATE_CHECK=off` for an air-gapped host.

**Upgrading:** `./scripts/upgrade.sh <version>` backs up Postgres, pins the new image and restarts. See [Upgrading Sightline](upgrading.md) for source builds, rollback and moving to Enterprise.

Kubernetes (Helm chart or plain manifests): [Deploy on Kubernetes](deploy-kubernetes.md). Environment reference: [configuration](configuration.md).
