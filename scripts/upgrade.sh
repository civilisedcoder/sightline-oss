#!/usr/bin/env sh
# Upgrade a Docker Compose install of Sightline: back up Postgres, move to the
# new version, restart, wait until healthy. See docs/upgrading.md.
#
#   ./scripts/upgrade.sh                # published image: pull SIGHTLINE_IMAGE (default :latest)
#   ./scripts/upgrade.sh 0.3.0          # published image: pin ghcr.io/…/sightline:0.3.0 in .env
#   ./scripts/upgrade.sh --source       # built from this checkout: git pull, rebuild
#   ./scripts/upgrade.sh --source v0.3.0  # built from source at a tag
#   SKIP_BACKUP=1 ./scripts/upgrade.sh  # not recommended
#
# Backups go to ./backups/sightline-<UTC time>.dump (pg_dump custom format, mode 600).
# Roll back: put the previous tag back (or git checkout the previous tag and
# rebuild), and if a migration ran, restore the dump (docs/upgrading.md).
set -eu
cd "$(dirname "$0")/.."
command -v docker >/dev/null || { echo "Docker is required" >&2; exit 1; }
[ -f .env ] || { echo "No .env here: run scripts/quickstart.sh first" >&2; exit 1; }

mode=image
version=""
for a in "$@"; do
  case "$a" in
    --source) mode=source ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    -*) echo "unknown option $a" >&2; exit 2 ;;
    *) version="$a" ;;
  esac
done
if [ -n "$version" ] && ! printf '%s' "$version" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+([-.+][0-9A-Za-z.-]+)?$'; then
  echo "version must look like 1.2.3" >&2; exit 2
fi

# 1. Backup (bundled Postgres only; with an external DATABASE_URL use your own backups).
if [ "${SKIP_BACKUP:-0}" != "1" ] && docker compose ps --status running --services 2>/dev/null | grep -qx postgres; then
  mkdir -p backups
  umask 077
  out="backups/sightline-$(date -u +%Y%m%dT%H%M%SZ).dump"
  echo "Backing up Postgres to $out"
  docker compose exec -T postgres pg_dump -U sightline -d sightline --format=custom --exclude-table-data=rate_limits > "$out"
  [ -s "$out" ] || { echo "Backup is empty; stopping" >&2; exit 1; }
fi

# 2. New version.
if [ "$mode" = source ]; then
  command -v git >/dev/null || { echo "git is required for --source" >&2; exit 1; }
  git fetch --tags --quiet
  if [ -n "$version" ]; then git checkout --quiet "v${version#v}"; else git pull --ff-only --quiet; fi
  SIGHTLINE_BUILD_SHA=$(git rev-parse --short=12 HEAD)
  SIGHTLINE_BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  export SIGHTLINE_BUILD_SHA SIGHTLINE_BUILD_DATE
  echo "Building $(git describe --tags --always) ($SIGHTLINE_BUILD_SHA)"
  docker compose up -d --build
else
  if [ -n "$version" ]; then
    current=$(sed -n 's/^SIGHTLINE_IMAGE=//p' .env | tail -n1)
    repo=${current%:*}
    [ -n "$repo" ] || repo=ghcr.io/civilisedcoder/sightline
    tmp=$(mktemp)
    grep -v '^SIGHTLINE_IMAGE=' .env > "$tmp" || true
    echo "SIGHTLINE_IMAGE=${repo}:${version#v}" >> "$tmp"
    cat "$tmp" > .env && rm -f "$tmp"
    echo "Pinned SIGHTLINE_IMAGE=${repo}:${version#v} in .env"
  fi
  docker compose pull sightline
  docker compose up -d
fi

# 3. Wait for health (migrations run on the first database call after start).
port=${SIGHTLINE_PORT:-$(sed -n 's/^SIGHTLINE_PORT=//p' .env | tail -n1)}; port=${port:-3000}
printf 'Waiting for Sightline'
i=0
until curl -fsS "http://localhost:${port}/api/health" >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -gt 90 ] && { echo; echo "Not healthy after 3 minutes: docker compose logs sightline" >&2; exit 1; }
  printf '.'; sleep 2
done
echo
echo "Sightline is up. Check the version under About (sidebar) or GET /api/v1/version."
