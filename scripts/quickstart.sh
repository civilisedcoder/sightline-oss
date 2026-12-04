#!/usr/bin/env sh
# One-command local start: writes .env with fresh random secrets (if missing) and
# starts Sightline + Postgres with Docker Compose. Builds the image locally unless
# SIGHTLINE_PULL=1. Nothing here talks to AWS.
set -eu
cd "$(dirname "$0")/.."
command -v docker >/dev/null || { echo "Docker is required: https://docs.docker.com/get-docker/" >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl is required to generate secrets" >&2; exit 1; }
if [ ! -f .env ]; then
  umask 077
  {
    echo "SIGHTLINE_API_SECRET=$(openssl rand -hex 32)"
    echo "SIGHTLINE_ENCRYPTION_KEY=$(openssl rand -base64 32)"
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
  } > .env
  echo "Wrote .env with new random secrets (mode 600). Keep it out of git."
fi
if [ "${SIGHTLINE_PULL:-0}" = "1" ]; then docker compose up -d; else docker compose up -d --build; fi
port=${SIGHTLINE_PORT:-$(sed -n 's/^SIGHTLINE_PORT=//p' .env | tail -n1)}; port=${port:-3000}
printf 'Waiting for Sightline'
i=0
until curl -fsS "http://localhost:${port}/api/health" >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -gt 90 ] && { echo; echo "Not healthy after 3 minutes: docker compose logs sightline" >&2; exit 1; }
  printf '.'; sleep 2
done
echo
echo "Sightline is up:"
echo "  Open (first run: set your admin password): http://localhost:${port}/"
echo "  Sign in:                     http://localhost:${port}/login"
echo "  Admin secret:                grep SIGHTLINE_API_SECRET .env"
echo "  API explorer (Swagger UI):   http://localhost:${port}/docs/api/explorer"
