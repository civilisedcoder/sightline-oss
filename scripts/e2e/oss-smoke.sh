#!/usr/bin/env bash
# Full end-to-end smoke of Sightline Community against a LOCAL Floci AWS
# emulator. Never uses real AWS credentials. Intended to be run from a fresh
# OSS checkout (or this repo) after `npm run oss:export`.
#
#   ./scripts/e2e/oss-smoke.sh              # docker, compose and k8s (kind)
#   ./scripts/e2e/oss-smoke.sh --mode compose
#   ./scripts/e2e/oss-smoke.sh --mode docker,k8s
#
# Requires: docker, curl, python3, openssl. For --mode k8s: kind, kubectl, helm.
# Floci: a running emulator on :4566, or FLOCI_BIN (default ~/.local/bin/floci-aws).
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)

MODE=all
SKIP_BUILD=0
KEEP=0
IMAGE=${SIGHTLINE_IMAGE:-sightline:e2e}
PORT_BASE=${SIGHTLINE_E2E_PORT:-33000}
FLOCI_EP=${FLOCI_ENDPOINT:-http://127.0.0.1:4566}
ROLE_ARN=${SIGHTLINE_E2E_ROLE_ARN:-arn:aws:iam::000000000000:role/SightlineReadOnly}
EXTERNAL_ID=${SIGHTLINE_E2E_EXTERNAL_ID:-floci-external-id-1234}
ACCOUNT=000000000000

usage() {
  sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --mode) MODE=$2; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --keep) KEEP=1; shift ;;
    --image) IMAGE=$2; shift 2 ;;
    -h|--help) usage 0 ;;
    *) echo "Unknown argument: $1" >&2; usage 1 ;;
  esac
done

want() {
  case ",$MODE," in
    *,all,*|*,$1,*) return 0 ;;
    *) return 1 ;;
  esac
}

log() { printf '==> %s\n' "$*"; }
die() { printf 'oss-smoke: %s\n' "$*" >&2; exit 1; }

need() { command -v "$1" >/dev/null || die "required command not found: $1"; }
need docker
need curl
need python3
need openssl

# ---------------------------------------------------------------------------
# Floci (local AWS emulator)
# ---------------------------------------------------------------------------
STARTED_FLOCI=""
FLOCI_PID=""
cleanup_floci() {
  if [ -n "$STARTED_FLOCI" ] && [ -n "$FLOCI_PID" ]; then
    kill "$FLOCI_PID" >/dev/null 2>&1 || true
    wait "$FLOCI_PID" >/dev/null 2>&1 || true
    docker ps -aq --filter name=floci-aws 2>/dev/null | xargs -r docker rm -f >/dev/null 2>&1 || true
  fi
}

floci_health() { curl -sf "$FLOCI_EP/_floci/health" >/dev/null; }

start_floci() {
  if floci_health; then
    log "Using already-running Floci at $FLOCI_EP"
    return
  fi
  BIN="${FLOCI_BIN:-$(command -v floci-aws || echo "$HOME/.local/bin/floci-aws")}"
  [ -x "$BIN" ] || die "Floci is not running and no floci-aws binary found (set FLOCI_BIN)"
  DATA=$(mktemp -d)
  # Bind every interface so Compose / kind can reach the host port.
  (cd "$DATA" && exec env FLOCI_SERVICES_IAM_ENFORCEMENT_ENABLED=true FLOCI_STORAGE_MODE=memory "$BIN" >"$DATA/floci.log" 2>&1) &
  FLOCI_PID=$!
  STARTED_FLOCI=1
  for _ in $(seq 1 80); do floci_health && break; sleep 0.25; done
  floci_health || { tail -50 "$DATA/floci.log" >&2; die "Floci failed to become healthy at $FLOCI_EP"; }
  log "Started Floci (pid $FLOCI_PID) at $FLOCI_EP"
}

seed_floci() {
  # seed.sh refuses any endpoint that is not localhost / 127.0.0.1
  local seed_ep
  seed_ep=$(python3 - <<'PY' "$FLOCI_EP"
import sys
from urllib.parse import urlparse
u = urlparse(sys.argv[1])
print(f"http://127.0.0.1:{u.port or 4566}")
PY
)
  log "Seeding Floci at $seed_ep"
  FLOCI_ENDPOINT="$seed_ep" bash scripts/floci/seed.sh /tmp/sightline-e2e-seed.env >/tmp/sightline-e2e-seed.log
}

# ---------------------------------------------------------------------------
# HTTP helpers (the user journey)
# ---------------------------------------------------------------------------
PY_JSON='
import json, sys
path = sys.argv[1]
raw = sys.stdin.read()
try:
    data = json.loads(raw)
except Exception as e:
    sys.stderr.write(raw[:1000] + "\n")
    raise SystemExit(f"invalid JSON: {e}")
cur = data
for part in path.split("."):
    if part.endswith("]"):
        name, idx = part[:-1].split("[")
        cur = cur[name][int(idx)]
    elif isinstance(cur, dict):
        cur = cur[path] if path == part and part in cur else cur.get(part)
    else:
        cur = None
        break
if cur is None or cur == "":
    raise SystemExit(f"missing {path} in {raw[:500]}")
if isinstance(cur, (dict, list)):
    print(json.dumps(cur))
else:
    print(cur)
'

jget() { python3 -c "$PY_JSON" "$2" <<<"$1"; }

# http method url [curl args...]  — sets HTTP_BODY, HTTP_CODE, HTTP_HDR
http() {
  local method=$1 url=$2; shift 2
  local tmp hdr
  tmp=$(mktemp); hdr=$(mktemp)
  HTTP_CODE=$(curl -sS -D "$hdr" -o "$tmp" -w '%{http_code}' -X "$method" "$url" "$@")
  HTTP_BODY=$(cat "$tmp")
  HTTP_HDR=$(cat "$hdr")
  rm -f "$tmp" "$hdr"
}

expect() {
  local want=$1 what=$2
  case ",$HTTP_CODE," in
    *",$want,"*) ;;
    *) die "$what: expected HTTP $want, got $HTTP_CODE: $HTTP_BODY" ;;
  esac
}

cookie_from() {
  printf '%s' "$HTTP_HDR" | python3 -c '
import sys
cookies = []
for line in sys.stdin:
    if line.lower().startswith("set-cookie:"):
        cookies.append(line.split(":",1)[1].split(";",1)[0].strip())
print("; ".join(cookies))
'
}

# Walk through sign-up, connect, scan, API, MCP against a running Sightline at $1.
journey() {
  local base=$1 label=$2
  local secret=$3
  log "[$label] user journey on $base"

  http GET "$base/api/health"
  expect 200 "$label health"
  jget "$HTTP_BODY" status | grep -qx ok || die "$label health status"
  log "[$label] health ok ($(jget "$HTTP_BODY" version))"

  curl -fsS -o /dev/null "$base/docs/api/explorer" || die "$label /docs/api/explorer"
  # 0. First run: / leads to "Set your admin password" while no admin exists.
  local loc
  loc=$(curl -sS -o /dev/null -w '%{redirect_url}' "$base/")
  case "$loc" in */setup/admin) ;; *) die "$label / should redirect to /setup/admin on first run, got '$loc'" ;; esac
  curl -fsS -o /dev/null "$base/setup/admin" || die "$label /setup/admin"
  curl -fsS "$base/api/v1/openapi.json" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d['openapi']=='3.1.0'" || die "$label openapi"

  # 1. First admin: set the admin password on the first-run screen.
  local pw="OssSmoke-Passw0rd!"
  http POST "$base/api/auth/setup" -H 'content-type: application/json' \
    -d "{\"email\":\"admin@sightline.test\",\"name\":\"OSS Smoke\",\"password\":\"$pw\",\"confirmPassword\":\"$pw\"}"
  expect 200 "$label first-run admin setup"
  local cookie
  local cookie
  cookie=$(cookie_from)
  [ -n "$cookie" ] || die "$label first-run setup did not set a session cookie"
  # Once an admin exists, first-run setup is closed.
  http POST "$base/api/auth/setup" -H 'content-type: application/json' \
    -d "{\"email\":\"intruder@sightline.test\",\"password\":\"Another-Long-Passw0rd!\"}"
  expect 409 "$label first-run setup closed after the first admin"
  loc=$(curl -sS -o /dev/null -w '%{redirect_url}' "$base/")
  case "$loc" in */login) ;; *) die "$label / should redirect to /login once set up, got '$loc'" ;; esac

  # 1b. The bootstrap secret still signs in (API and automation path).
  # A couple of retries: the liveness probe does not wait for Postgres.
  for _ in 1 2 3 4 5 6 7 8; do
    http POST "$base/api/auth/login" -H 'content-type: application/json' -d "{\"secret\":\"$secret\"}"
    [ "$HTTP_CODE" = 200 ] && break
    sleep 2
  done
  expect 200 "$label login (secret)"
  cookie=$(cookie_from)
  [ -n "$cookie" ] || die "$label login did not set a session cookie"

  # 2. Sign in as the named admin created on the first-run screen.
  http POST "$base/api/auth/login" -H 'content-type: application/json' \
    -d "{\"email\":\"admin@sightline.test\",\"password\":\"$pw\"}"
  expect 200 "$label login (named admin)"
  cookie=$(cookie_from)
  [ -n "$cookie" ] || die "$label named admin login did not set a cookie"

  # 3. API key for the public API and MCP.
  http POST "$base/api/admin/api-keys" -H "Cookie: $cookie" -H 'content-type: application/json' \
    -d '{"name":"oss-smoke","scopes":["scans:read","opportunities:read","reports:read","reports:write"]}'
  expect 200 "$label create api key"
  local key
  key=$(jget "$HTTP_BODY" key)
  case "$key" in slk_*) ;; *) die "$label api key did not start with slk_" ;; esac
  local AUTH=( -H "Authorization: Bearer $key" )

  http GET "$base/api/v1/me" "${AUTH[@]}"
  expect 200 "$label GET /api/v1/me"

  # 4. Add the seeded AWS account (AssumeRole + External ID) pointing at Floci.
  http POST "$base/api/connect" -H "Cookie: $cookie" -H 'content-type: application/json' \
    -d "{\"roleArn\":\"$ROLE_ARN\",\"externalId\":\"$EXTERNAL_ID\",\"region\":\"us-east-1\",\"accountLabel\":\"floci-smoke\"}"
  expect 200 "$label connect"
  local conn
  conn=$(jget "$HTTP_BODY" connection.id)
  log "[$label] connected $ROLE_ARN (id $conn)"

  # 5. Run a real scan (one region, AWS checks only).
  log "[$label] running scan (this talks only to Floci)…"
  http POST "$base/api/scan" -H "Cookie: $cookie" -H 'content-type: application/json' \
    --max-time 180 \
    -d "{\"connectionId\":\"$conn\",\"regions\":[\"us-east-1\"],\"module\":\"aws\"}"
  expect 200 "$label scan"
  local opps
  opps=$(jget "$HTTP_BODY" opportunities 2>/dev/null || echo "")
  local n
  n=$(python3 -c "import json,sys; d=json.loads(sys.argv[1]);
print(len(d) if isinstance(d,list) else len(d.get('opportunities') or d.get('findings') or []))" "$HTTP_BODY")
  [ "$n" -gt 0 ] || die "$label scan returned no opportunities/findings: $HTTP_BODY"
  log "[$label] scan produced $n opportunities"

  http GET "$base/api/v1/scans/latest" "${AUTH[@]}"
  expect 200 "$label GET /api/v1/scans/latest"

  http GET "$base/api/v1/opportunities?limit=5" "${AUTH[@]}"
  expect 200 "$label GET /api/v1/opportunities"
  python3 -c "import json,sys; d=json.loads(sys.stdin.read()); items=d.get('opportunities') or d.get('items') or (d if isinstance(d,list) else []); assert len(items)>0" <<<"$HTTP_BODY" \
    || die "$label opportunities list was empty: $HTTP_BODY"

  # 6. Create a saved report, then read it back.
  http POST "$base/api/v1/reports" "${AUTH[@]}" -H 'content-type: application/json' \
    -d '{"name":"OSS smoke spend","params":"groupBy=service&metric=unblended","range":{"kind":"month-to-date"},"chart":"stacked"}'
  expect 201 "$label POST /api/v1/reports"
  local rid
  rid=$(jget "$HTTP_BODY" report.id 2>/dev/null || jget "$HTTP_BODY" id)
  http GET "$base/api/v1/reports/$rid" "${AUTH[@]}"
  expect 200 "$label GET /api/v1/reports/:id"

  # 7. MCP: initialize, list tools, call get_latest_scan + list_opportunities.
  mcp() {
    http POST "$base/api/mcp" "${AUTH[@]}" -H 'content-type: application/json' -d "$1"
  }
  mcp '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"oss-smoke","version":"0.1.0"}}}'
  expect 200 "$label MCP initialize"
  python3 -c "import json,sys; d=json.loads(sys.stdin.read()); assert 'result' in d" <<<"$HTTP_BODY" || die "$label MCP initialize: $HTTP_BODY"
  mcp '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
  expect 200 "$label MCP tools/list"
  python3 -c "import json,sys; d=json.loads(sys.stdin.read()); names=[t['name'] for t in d['result']['tools']]; assert 'list_opportunities' in names and 'get_latest_scan' in names, names" <<<"$HTTP_BODY" \
    || die "$label MCP tools/list: $HTTP_BODY"
  mcp '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_latest_scan","arguments":{}}}'
  expect 200 "$label MCP get_latest_scan"
  mcp '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"list_opportunities","arguments":{"limit":5}}}'
  expect 200 "$label MCP list_opportunities"
  python3 -c "import json,sys; d=json.loads(sys.stdin.read()); assert 'result' in d and 'error' not in d" <<<"$HTTP_BODY" || die "$label MCP list_opportunities: $HTTP_BODY"

  log "[$label] journey passed"
}

# ---------------------------------------------------------------------------
# Docker / Compose / kind
# ---------------------------------------------------------------------------
# IPv4 gateway of a Docker network (kind's first IPAM entry is often IPv6 with no gateway).
docker_gateway() {
  local net=${1:-bridge}
  docker network inspect "$net" --format '{{range .IPAM.Config}}{{if .Gateway}}{{.Gateway}}{{"\n"}}{{end}}{{end}}' 2>/dev/null | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | head -1
}
HOST_GW() {
  # Floci on the host listens on 127.0.0.1 and docker0 (172.17.0.1), not on the
  # kind bridge. Prefer docker0 so kind pods can reach the emulator.
  docker_gateway bridge || echo 172.17.0.1
}

build_image() {
  if [ "$SKIP_BUILD" = 1 ]; then
    docker image inspect "$IMAGE" >/dev/null 2>&1 || die "--skip-build but image $IMAGE is missing"
    log "Using existing image $IMAGE"
    return
  fi
  log "Building $IMAGE"
  docker build -t "$IMAGE" .
}

# --- docker run (file store) ---
DOCKER_ID=""
cleanup_docker() { [ -n "$DOCKER_ID" ] && docker rm -f "$DOCKER_ID" >/dev/null 2>&1 || true; }

run_docker() {
  local port=$((PORT_BASE + 1))
  local secret enc
  secret=$(openssl rand -hex 32)
  enc=$(openssl rand -base64 32 | tr -d '\n')
  log "docker run on :$port"
  DOCKER_ID=$(docker run -d --name sightline-e2e-docker \
    --add-host=host.docker.internal:host-gateway \
    -p "127.0.0.1:${port}:3000" \
    -e SIGHTLINE_API_SECRET="$secret" \
    -e SIGHTLINE_ENCRYPTION_KEY="$enc" \
    -e SIGHTLINE_AWS_ENDPOINT=http://host.docker.internal:4566 \
    -e SIGHTLINE_AWS_ENDPOINT_ALLOW_PROD=1 \
    -e SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS=host.docker.internal \
    -e AWS_ACCESS_KEY_ID=test \
    -e AWS_SECRET_ACCESS_KEY=test \
    -e AWS_REGION=us-east-1 \
    -e AWS_DEFAULT_REGION=us-east-1 \
    -e AWS_EC2_METADATA_DISABLED=true \
    "$IMAGE")
  wait_http "http://127.0.0.1:${port}/api/health" 90
  journey "http://127.0.0.1:${port}" docker "$secret"
}

# --- Compose ---
COMPOSE_PROJ=sightline-e2e
cleanup_compose() {
  if [ -f .env.e2e ]; then
    docker compose -p "$COMPOSE_PROJ" --env-file .env.e2e -f docker-compose.yml -f docker-compose.emulator.yml down -v >/dev/null 2>&1 || true
  fi
  rm -f .env.e2e
}

run_compose() {
  local port=$((PORT_BASE + 2))
  local secret
  secret=$(openssl rand -hex 32)
  umask 077
  cat > .env.e2e <<ENV
SIGHTLINE_API_SECRET=$secret
SIGHTLINE_ENCRYPTION_KEY=$(openssl rand -base64 32 | tr -d '\n')
POSTGRES_PASSWORD=$(openssl rand -hex 24)
SIGHTLINE_PORT=$port
SIGHTLINE_IMAGE=$IMAGE
SIGHTLINE_AWS_ENDPOINT=http://host.docker.internal:4566
ENV
  log "docker compose on :$port"
  docker compose -p "$COMPOSE_PROJ" --env-file .env.e2e -f docker-compose.yml -f docker-compose.emulator.yml up -d --no-build
  wait_http "http://127.0.0.1:${port}/api/health" 90
  journey "http://127.0.0.1:${port}" compose "$secret"
}

# --- kind + Helm ---
CLUSTER=sightline-e2e
cleanup_kind() {
  command -v kind >/dev/null && kind delete cluster --name "$CLUSTER" >/dev/null 2>&1 || true
}

run_k8s() {
  need kind
  need kubectl
  need helm
  local port=$((PORT_BASE + 3))
  local secret enc pg host_ip
  secret=$(openssl rand -hex 32)
  enc=$(openssl rand -base64 32 | tr -d '\n')
  pg=$(openssl rand -hex 24)
  log "kind cluster $CLUSTER"
  kind delete cluster --name "$CLUSTER" >/dev/null 2>&1 || true
  kind create cluster --name "$CLUSTER" --wait 120s
  kind load docker-image "$IMAGE" --name "$CLUSTER"
  # Postgres is pulled on the host and loaded in; the kind node may not reach Docker Hub.
  docker image inspect postgres:17-alpine >/dev/null 2>&1 || docker pull --platform=linux/amd64 postgres:17-alpine
  # Flatten so kind's ctr import does not fail on the official multi-arch/attested image.
  echo 'FROM postgres:17-alpine' | docker build --platform=linux/amd64 -t postgres:17-alpine -
  kind load docker-image postgres:17-alpine --name "$CLUSTER"
  host_ip=$(HOST_GW)
  log "host gateway as seen from kind: $host_ip"
  # Bundled Postgres needs working ClusterIP (kube-proxy). This box's kernel
  # lacks xt_statistic, so the default is file storage. CI sets SIGHTLINE_E2E_POSTGRES=1.
  if [ "${SIGHTLINE_E2E_POSTGRES:-0}" = 1 ]; then pg_enabled=true; else pg_enabled=false; fi
  kubectl create namespace sightline
  kubectl -n sightline create secret generic sightline \
    --from-literal=api-secret="$secret" \
    --from-literal=encryption-key="$enc" \
    --from-literal=postgres-password="$pg"
  # kind default StorageClass (standard) is provided by local-path or rancher; kind v0.27 includes it? 
  # kind ships no default SC unless we use the standard kind node image which doesn't include provisioner.
  # Use emptyDir for the e2e (disable persistence) so we don't need a provisioner.
  helm upgrade --install sightline charts/sightline -n sightline \
    --set existingSecret=sightline \
    --set image.repository="${IMAGE%:*}" \
    --set image.tag="${IMAGE#*:}" \
    --set image.pullPolicy=Never \
    --set persistence.enabled=false \
    --set postgresql.enabled=$pg_enabled \
    --set postgresql.persistence.enabled=false \
    --set publicUrl="http://127.0.0.1:${port}" \
    --set awsEndpoint=http://host.docker.internal:4566 \
    --set awsEndpointAllowProd=true \
    --set-json awsEndpointAllowHosts='["host.docker.internal"]' \
    --set-json extraHosts="[{\"ip\":\"$host_ip\",\"hostnames\":[\"host.docker.internal\"]}]" \
    --set-json extraEnv='[{"name":"AWS_ACCESS_KEY_ID","value":"test"},{"name":"AWS_SECRET_ACCESS_KEY","value":"test"},{"name":"AWS_EC2_METADATA_DISABLED","value":"true"}]' \
    --wait --timeout 240s
  kubectl -n sightline rollout status deploy/sightline --timeout=180s
  # Port-forward in the background.
  kubectl -n sightline port-forward --address 127.0.0.1 svc/sightline "${port}:3000" >/tmp/sightline-e2e-pf.log 2>&1 &
  PF_PID=$!
  wait_http "http://127.0.0.1:${port}/api/health" 60
  journey "http://127.0.0.1:${port}" k8s "$secret"
  kill "$PF_PID" >/dev/null 2>&1 || true
}

wait_http() {
  local url=$1 n=$2 i=0
  printf 'Waiting for %s' "$url"
  until curl -fsS "$url" >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -gt "$n" ] && { echo; die "not healthy after ${n}s: $url"; }
    printf '.'
    sleep 1
  done
  echo
}

# ---------------------------------------------------------------------------
cleanup() {
  local rc=$?
  if [ -n "${PF_PID:-}" ]; then kill "$PF_PID" >/dev/null 2>&1 || true; fi
  if [ "$KEEP" != 1 ]; then
    cleanup_docker
    cleanup_compose
    cleanup_kind
    cleanup_floci
  else
    log "Keeping stacks (--keep). Docker id=$DOCKER_ID compose=$COMPOSE_PROJ kind=$CLUSTER floci_pid=$FLOCI_PID"
  fi
  exit $rc
}
trap cleanup EXIT

# Dummy AWS identity for anything this script does itself (the seed script also scrubs).
for v in $(env | grep -oE '^AWS_[A-Z_]+' || true); do unset "$v"; done
export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1
export AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_EC2_METADATA_DISABLED=true

start_floci
seed_floci
want docker || want compose || want k8s && build_image
want docker && run_docker
want compose && run_compose
want k8s && run_k8s
log "All requested paths passed (${MODE})."
