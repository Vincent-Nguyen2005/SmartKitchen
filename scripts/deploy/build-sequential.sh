#!/usr/bin/env bash
# Builds the images on the VM one (or two) at a time, so 2 vCPU / 7.7 GiB never runs out of memory, then starts the
# stack, waits for health and prints a status table. Afterwards dangling images and old build cache are removed.
#
#   scripts/deploy/build-sequential.sh                 # every service, then up -d
#   scripts/deploy/build-sequential.sh gateway menu-service   # only these, then up -d
#   BUILD_PARALLEL=2 scripts/deploy/build-sequential.sh       # two builds at a time
#   NO_UP=1 scripts/deploy/build-sequential.sh                # build only (e.g. before restore-server.sh)
#
# Never runs `down` (volumes are never removed).
set -euo pipefail
# shellcheck source=scripts/deploy/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

PARALLEL="${BUILD_PARALLEL:-1}"
case "$PARALLEL" in 1|2) ;; *) echo "BUILD_PARALLEL must be 1 or 2" >&2; exit 2 ;; esac

if [ "$#" -gt 0 ]; then
  services=("$@")
else
  # Every service that is built from this repository (databases and Caddy use public images).
  mapfile -t services < <("${COMPOSE[@]}" config --services | grep -Ev -- '-db$|^caddy$' | sort)
fi

echo "Building ${#services[@]} image(s), ${PARALLEL} at a time."
started=$(date +%s)
index=0
while [ "$index" -lt "${#services[@]}" ]; do
  batch=("${services[@]:index:PARALLEL}")
  echo "== $(date +%H:%M:%S) ${batch[*]}"
  "${COMPOSE[@]}" build "${batch[@]}"
  index=$((index + PARALLEL))
done
echo "Built in $(( $(date +%s) - started ))s."

if [ "${NO_UP:-0}" = "1" ]; then
  echo "NO_UP=1: not starting the stack."
  exit 0
fi

"${COMPOSE[@]}" up -d
echo "Waiting for every container to be healthy (max 10 min)..."
if wait_healthy 600; then echo "All healthy."; else echo "Some containers are not healthy yet (see above)."; fi
status_table

echo "Cleaning dangling images and build cache older than 24 h..."
docker image prune -f >/dev/null
docker builder prune -f --filter until=24h >/dev/null
df -h / | tail -1 | awk '{print "Disk /: " $5 " used (" $4 " free)"}'
