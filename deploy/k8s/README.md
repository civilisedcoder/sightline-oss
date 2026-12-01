# kubectl manifests

Plain Kubernetes manifests for Sightline Community. Prefer the [Helm chart](../../charts/sightline) when you can; these files are the same shape (non-root app, health probes, bundled Postgres, IRSA-ready ServiceAccount).

Full walkthrough: [Deploy on Kubernetes](../../docs/deploy-kubernetes.md).

```sh
kubectl apply -f deploy/k8s/namespace.yaml
./scripts/k8s/make-secret.sh | kubectl apply -f -
kubectl apply -k deploy/k8s
kubectl -n sightline rollout status deploy/sightline
kubectl -n sightline port-forward svc/sightline 3000:3000
```

Point `image:` in `sightline.yaml` at the version you want (`ghcr.io/civilisedcoder/sightline:<tag>`, or a locally loaded image). For EKS, set the ServiceAccount annotation `eks.amazonaws.com/role-arn` to a read-only task role.
