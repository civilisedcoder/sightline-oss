#!/usr/bin/env bash
# npm run test:floci — Sightline end-to-end against a LOCAL Floci emulator.
# Uses an already-running Floci on :4566, or starts FLOCI_BIN (the floci-aws
# native binary) with IAM enforcement on. Never uses real AWS credentials.
set -euo pipefail
cd "$(dirname "$0")/../.."
EP=http://localhost:4566
# Scrub any real AWS identity from this shell; dummy credentials only.
for v in $(env | grep -oE '^AWS_[A-Z_]+' || true); do unset "$v"; done
export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1
export AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_EC2_METADATA_DISABLED=true
# Fail closed: any HTTPS request that is not loopback goes to a dead proxy.
export HTTPS_PROXY=http://127.0.0.1:9 https_proxy=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 http_proxy=http://127.0.0.1:9
export NO_PROXY=localhost,127.0.0.1 no_proxy=localhost,127.0.0.1
export SIGHTLINE_AWS_ENDPOINT=$EP SIGHTLINE_FLOCI=1 SIGHTLINE_PLATFORM_STORE=memory

STARTED=""
if ! curl -sf "$EP/_floci/health" >/dev/null; then
  BIN="${FLOCI_BIN:-$(command -v floci-aws || echo "$HOME/.local/bin/floci-aws")}"
  [ -x "$BIN" ] || { echo "Floci is not running and no floci-aws binary found (set FLOCI_BIN)" >&2; exit 2; }
  DATA=$(mktemp -d)
  (cd "$DATA" && FLOCI_SERVICES_IAM_ENFORCEMENT_ENABLED=true FLOCI_STORAGE_MODE=memory "$BIN" >"$DATA/floci.log" 2>&1 &)
  for _ in $(seq 1 50); do curl -sf "$EP/_floci/health" >/dev/null && break; sleep 0.2; done
  STARTED=1
fi
curl -sf "$EP/_floci/health" | grep -q '"version"' || { echo "Floci not healthy at $EP" >&2; exit 2; }

SEED=$(mktemp)
bash scripts/floci/seed.sh "$SEED"
export SIGHTLINE_FLOCI_SEED=$SEED

# Terraform provider from a local filesystem mirror (no registry access needed).
if [ -n "${SIGHTLINE_TF_MIRROR:-}" ]; then
  CFG=$(mktemp); printf 'provider_installation {\n  filesystem_mirror {\n    path    = "%s"\n    include = ["registry.terraform.io/*/*"]\n  }\n  direct {\n    exclude = ["registry.terraform.io/*/*"]\n  }\n}\n' "$SIGHTLINE_TF_MIRROR" > "$CFG"
  export SIGHTLINE_TF_CLI_CONFIG_FILE=$CFG
fi
rc=0
# Core suite: no licence, works without ee/ (the AGPL core on its own).
npx tsx --test src/test/floci/floci.test.ts || rc=$?
# Enterprise suite, only when this checkout includes ee/: runs licensed for every
# ee feature via the in-process test hook.
if [ -f ee/test/floci/floci-ee.test.ts ]; then
  npx tsx --import ./ee/test/licensed.ts --test ee/test/floci/floci-ee.test.ts || rc=$?
fi
[ -n "$STARTED" ] && pkill -f "$BIN" || true
exit $rc
