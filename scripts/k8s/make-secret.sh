#!/usr/bin/env sh
# Print a Sightline Secret manifest with fresh random values (never written to disk).
#   ./scripts/k8s/make-secret.sh | kubectl apply -f -
#   ./scripts/k8s/make-secret.sh --namespace myns --name mysecret
set -eu
command -v openssl >/dev/null || { echo "openssl is required" >&2; exit 1; }
ns=sightline
name=sightline
while [ $# -gt 0 ]; do
  case "$1" in
    --namespace|-n) ns=$2; shift 2 ;;
    --name) name=$2; shift 2 ;;
    -h|--help) echo "Usage: $0 [--namespace sightline] [--name sightline]"; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done
api=$(openssl rand -hex 32)
enc=$(openssl rand -base64 32)
pg=$(openssl rand -hex 24)
# YAML-safe: hex and base64 have no quotes or newlines (base64 may wrap; strip them).
enc=$(printf '%s' "$enc" | tr -d '\n')
cat <<YAML
apiVersion: v1
kind: Secret
metadata:
  name: ${name}
  namespace: ${ns}
type: Opaque
stringData:
  api-secret: ${api}
  encryption-key: ${enc}
  postgres-password: ${pg}
YAML
