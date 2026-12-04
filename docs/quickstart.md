# Quickstart

Get Sightline running locally in about five minutes, look around on sample data, then point it at a real AWS account with a read-only role. Nothing in the first two steps calls AWS.

## 1. Start Sightline (one command)

You need Docker with Compose v2 and `openssl`.

```sh
git clone https://github.com/civilisedcoder/sightline-oss.git sightline
cd sightline
./scripts/quickstart.sh
```

The script writes a `.env` file with fresh random secrets (mode 600, ignored by git), builds the image, and starts Sightline with a Postgres container. When it prints the URLs:

- **http://localhost:3000**: the first time, **Set your admin password** (creates the first admin account). After that, the sign-in page. You can also sign in with the admin secret (`grep SIGHTLINE_API_SECRET .env`) via **Use the API secret instead**.
- **http://localhost:3000/docs/api/explorer**: the interactive API explorer (Swagger UI).

Stop it with `docker compose down` (add `-v` to delete the database volume too).

### Without Compose

A single container with file storage is enough to explore:

```sh
docker build -t sightline .
docker run --rm -p 3000:3000 -e SIGHTLINE_API_SECRET="$(openssl rand -hex 32)" sightline
```

### Without Docker

Node.js 22 or later:

```sh
npm ci
export SIGHTLINE_API_SECRET="$(openssl rand -hex 32)"
npm run dev
```

Data goes to `.data/` (file storage) unless `DATABASE_URL` points at Postgres.

Step-by-step (including `docker run` and Compose options): [Deploy with Docker](deploy-docker.md). To run in a cluster: [Deploy on Kubernetes](deploy-kubernetes.md) (Helm chart or `kubectl apply -k deploy/k8s`).

## 2. Connect a real AWS account (read-only)

Sightline only reads. Every check uses `Describe*`, `List*`, `Get*` or Cost Explorer read calls; there is no write permission in any role template.

1. Sign in and open **AWS → Setup** (`/aws/setup`).
2. Pick **in-account** (Sightline uses the credentials it runs with) or **AssumeRole** (Sightline assumes a read-only role you create, with an External ID).
3. Create the read-only role with one of the three tabs: **CloudFormation** (Launch stack when `SIGHTLINE_CFN_TEMPLATE_URL` points at a public https S3 copy of [`deploy/customer-role/sightline-read-only-role.yaml`](../deploy/customer-role/sightline-read-only-role.yaml), Download template, or the `aws cloudformation deploy` CLI command), **Terraform**, or **Manual (IAM console)** step by step with the trust and permissions JSON. Review the policy first; it is short. See [Connecting AWS](connect-setup.md#three-ways-to-create-the-read-only-role).
4. Paste the role ARN, choose regions, run the **permission test**, then the first scan.

For a laptop trial with the Compose stack, give the container a read-only profile: uncomment the `~/.aws` volume and `AWS_PROFILE` in `docker-compose.yml`. On AWS, prefer an instance or task role.

Cost Explorer API requests cost $0.01 each and Athena queries are billed by AWS; a scan makes a small, bounded number of them. Details: [Connecting AWS](connect-setup.md), [AWS Organizations](organizations.md).

## 3. Automate with the API and MCP

Create a scoped key in **Admin → API keys**, then:

```sh
export SIGHTLINE_HOST=http://localhost:3000 SIGHTLINE_API_KEY=slk_...
curl -H "Authorization: Bearer $SIGHTLINE_API_KEY" "$SIGHTLINE_HOST/api/v1/opportunities?limit=5"
```

The OpenAPI 3.1 description is at `/api/v1/openapi.json` (checked in as [`docs/openapi.json`](openapi.json)) and you can try calls in the explorer at `/docs/api/explorer`; the same keys work with the MCP server at `/api/mcp`. See the [API reference](api-reference.md).

## 4. Go to production

Run behind TLS with Postgres, separate session and encryption keys (or KMS), and named users. The [User Guide](user-guide.md#2-deploy-in-your-own-aws-account), [operator runbook](operations/runbook.md) and [environment reference](configuration.md) cover it.
