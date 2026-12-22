#!/usr/bin/env bash
# Runs the Postgres tests against a throwaway server.
#
# The Postgres tests skip unless WHORL_POSTGRES_URL names a server, so
# `pnpm check` passes on a machine with no Docker and no Postgres. This script
# starts a fresh Postgres container, points the tests at it, runs them, and
# removes the container however the run ends.
#
# It listens on 127.0.0.1:54329, away from the default 5432, so a Postgres the
# developer already runs is never touched. WHORL_POSTGRES_PORT and
# WHORL_POSTGRES_IMAGE override the port and the image. Extra arguments go to
# vitest, so `pnpm test:postgres -t 'watch'` runs one case.
#
# If WHORL_POSTGRES_URL is already set, the script starts no container and
# runs the tests against that server. CI uses this path, because its job
# brings its own Postgres as a service container.

set -euo pipefail

run_tests() {
  # The crash tests run a child process that imports built packages. Building
  # only these two and what they reference keeps the run independent of the
  # other packages.
  pnpm exec tsc --build packages/postgres packages/testing
  pnpm vitest run --project node packages/postgres "$@"
}

if [[ -n "${WHORL_POSTGRES_URL:-}" ]]; then
  run_tests "$@"
  exit
fi

port="${WHORL_POSTGRES_PORT:-54329}"
image="${WHORL_POSTGRES_IMAGE:-postgres:18-alpine}"
name="whorl-test-postgres-$$"

if ! docker info >/dev/null 2>&1; then
  echo "test:postgres needs Docker, and \`docker info\` failed." >&2
  echo "To use a server you already run, set WHORL_POSTGRES_URL and run this again." >&2
  exit 1
fi

docker run --detach --rm --name "$name" \
  --publish "127.0.0.1:${port}:5432" \
  --env POSTGRES_USER=whorl --env POSTGRES_PASSWORD=whorl --env POSTGRES_DB=whorl \
  "$image" >/dev/null
trap 'docker stop "$name" >/dev/null' EXIT

# The image starts a temporary server to initialize the database, then
# restarts. The temporary one listens only on a local socket, so asking over
# TCP waits for the real one.
for _ in $(seq 1 120); do
  if docker exec "$name" pg_isready --quiet --host 127.0.0.1 --username whorl --dbname whorl; then
    break
  fi
  sleep 0.5
done
docker exec "$name" pg_isready --quiet --host 127.0.0.1 --username whorl --dbname whorl

export WHORL_POSTGRES_URL="postgres://whorl:whorl@127.0.0.1:${port}/whorl"
run_tests "$@"
