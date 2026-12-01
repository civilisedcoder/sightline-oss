# Sightline Helm chart

Install Sightline Community on Kubernetes. Full guide: [Deploy on Kubernetes](../../docs/deploy-kubernetes.md).

```sh
# Create the secret first (do not put real secrets in values.yaml).
kubectl create namespace sightline
kubectl -n sightline create secret generic sightline \
  --from-literal=api-secret="$(openssl rand -hex 32)" \
  --from-literal=encryption-key="$(openssl rand -base64 32)" \
  --from-literal=postgres-password="$(openssl rand -hex 24)"

helm install sightline oci://ghcr.io/civilisedcoder/charts/sightline \
  --namespace sightline \
  --set existingSecret=sightline \
  --set publicUrl=https://sightline.example.com
```

From this repository (after `helm package` or with the chart path):

```sh
helm upgrade --install sightline charts/sightline -n sightline --create-namespace --set existingSecret=sightline
```

The default values start a bundled Postgres StatefulSet, run the app as a non-root user (uid 1000) with a read-only root filesystem, and probe `/api/health`. For a real AWS account, attach a read-only role with IRSA (`serviceAccount.annotations`) or point Sightline at the [customer role](../../deploy/customer-role/sightline-read-only-role.yaml). Plain manifests (no Helm): [deploy/k8s](../../deploy/k8s).
