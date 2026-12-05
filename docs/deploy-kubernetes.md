# Deploy on Kubernetes

Run Sightline Community in a cluster with the Helm chart (`charts/sightline`) or the plain manifests in `deploy/k8s`. Both start the app as a non-root user (uid 1000), with a read-only root filesystem, dropped capabilities, probes on `/api/health`, and an optional bundled Postgres for a quick start.

Released charts are published to `oci://ghcr.io/civilisedcoder/charts/sightline` alongside the container image `ghcr.io/civilisedcoder/sightline`.

## Prerequisites

- Kubernetes 1.27 or later, and a way to provision PersistentVolumeClaims (any default StorageClass is enough for a trial).
- `kubectl`, `helm` 3, and `openssl` (to generate secrets).
- For a trial: the ability to `kubectl port-forward`. For production: an Ingress controller and TLS.

## 1. Create a secret

Do not put real secrets in a committed values file. Create a Secret in the target namespace:

```sh
kubectl create namespace sightline
./scripts/k8s/make-secret.sh | kubectl apply -f -
```

The helper prints a Secret named `sightline` with `api-secret`, `encryption-key` and `postgres-password`. Pass `--namespace` / `--name` if you use different names. Keep a copy of the values in your secret store; they cannot be read back from the running application.

## 2. Install with Helm

From a release:

```sh
helm upgrade --install sightline oci://ghcr.io/civilisedcoder/charts/sightline \
  --namespace sightline \
  --set existingSecret=sightline \
  --set publicUrl=https://sightline.example.com
```

From this repository:

```sh
helm upgrade --install sightline charts/sightline \
  --namespace sightline --create-namespace \
  --set existingSecret=sightline
```

Wait and open it:

```sh
kubectl -n sightline rollout status deploy/sightline
kubectl -n sightline port-forward svc/sightline 3000:3000
```

Then open http://127.0.0.1:3000: the first time it shows **Set your admin password**; afterwards sign in at http://127.0.0.1:3000/login (admin account, or the `api-secret` value). Docs and the API explorer: http://127.0.0.1:3000/docs/api/explorer.

## 3. Useful values

| Value | Purpose |
|---|---|
| `existingSecret` | Secret with `api-secret`, `encryption-key`, optional `session-secret`, and `postgres-password` or `database-url`. Preferred in every real install. |
| `image.repository` / `image.tag` | Defaults to `ghcr.io/civilisedcoder/sightline` and the chart's `appVersion`. |
| `postgresql.enabled` | Bundled Postgres StatefulSet (default `true`). Set `false` and put `database-url` on the secret (or `externalDatabase.url`) to use a database you already run. If both are unset, Sightline uses file storage under `/app/.data` (fine for a trial). |
| `ingress.enabled` + `ingress.hosts` | Optional Ingress. |
| `publicUrl` | Origin used in links and cookies (`https://sightline.example.com`). |
| `serviceAccount.annotations` | For **EKS IRSA**, set `eks.amazonaws.com/role-arn` to the read-only *task* role that Sightline itself runs as (the principal that will call `sts:AssumeRole` into the customer role, or that is scanned in-account). |
| `replicaCount` | Leave at `1`. The app holds an in-process scan lock and a writable `/app/.data` volume. |
| `awsEndpoint` | Leave empty except for [local emulator tests](testing/floci.md). |
| `pricingSync.mode` / `.schedule` / `.awsBaseUrl` / `.feedUrl` | Weekly list-price refresh (`on`, `external` or `off`), cron, Price List mirror, LLM price feed. See [Pricing data](pricing-data.md). |
| `pricingSync.cronJob.enabled` | A CronJob that triggers the price sync through the signed cron endpoint (needs a `cron-secret` key on the Secret); use with `pricingSync.mode: external`. |
| `updateCheck.enabled` / `.url` | Weekly release check (Community: GitHub releases; Enterprise: the signed release feed URL). |

Full list: [`charts/sightline/values.yaml`](../charts/sightline/values.yaml).

## 4. Plain kubectl (no Helm)

```sh
kubectl apply -f deploy/k8s/namespace.yaml
./scripts/k8s/make-secret.sh | kubectl apply -f -
kubectl apply -k deploy/k8s
kubectl -n sightline rollout status deploy/sightline
kubectl -n sightline port-forward svc/sightline 3000:3000
```

Edit the `image:` in `deploy/k8s/sightline.yaml` to the tag you want. The manifests match the chart: non-root, probes, bundled Postgres, a ServiceAccount you can annotate for IRSA.

## 5. Connect a real AWS account (read-only)

The chart does not call AWS on its own. After Sightline is up:

1. Deploy the read-only customer role from [`deploy/customer-role/sightline-read-only-role.yaml`](../deploy/customer-role/sightline-read-only-role.yaml) (CloudFormation) or the Terraform under [`deploy/in-account/terraform`](../deploy/in-account/terraform). The trust policy should allow the task/IRSA role (or the user you run as) with an External ID.
2. In Sightline, open **AWS → Setup**, choose **AssumeRole**, paste the role ARN and External ID, run the permission test, then the first scan. Or use in-account mode when the pod already has the scanner role through IRSA (`credentialMode=in-account`).

Cost Explorer API requests cost **$0.01 each** and Athena queries are billed by AWS. A scan makes a small, bounded number of them. The role templates stay read-only; a test fails the build if one ever grants a write. Details: [Connecting AWS](connect-setup.md), [AWS permissions](permissions.md).

## 6. Local end-to-end (emulator, no real AWS)

`scripts/e2e/oss-smoke.sh` builds the image, starts Floci (the local AWS emulator), installs Sightline with Compose or the Helm chart on kind, and walks through sign-in, connecting the seeded read-only role, a scan, the API and MCP. See [Floci tests](testing/floci.md).

## Upgrades and uninstall

Back up first, then upgrade to a pinned chart version. Full steps, rollback and moving to Enterprise: [Upgrading Sightline](upgrading.md).

```sh
helm upgrade sightline oci://ghcr.io/civilisedcoder/charts/sightline --version <version> -n sightline --reuse-values
helm uninstall sightline -n sightline
# PVCs for the app and bundled Postgres are kept until you delete them.
```
