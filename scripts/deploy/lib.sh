#!/usr/bin/env bash
# Shared settings for the Azure VM scripts (docs/deploy/azure.md). Sourced, not run.
# Prints counts and sizes only: never a secret, an e-mail, a code or a row of data.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export REPO_DIR
PROJECT="smartkitchen"
# The stack on the VM: the normal compose file plus the Azure override (Caddy, restart policies, no host port on the gateway).
COMPOSE=(docker compose -p "$PROJECT" -f "$REPO_DIR/docker-compose.yml" -f "$REPO_DIR/docker-compose.azure.yml")

# "<compose service> <database>" for the 11 databases.
# shellcheck disable=SC2034  # used by the scripts that source this file
DATABASES=(
  "auth-db auth_db"
  "family-db family_db"
  "inventory-db inventory_db"
  "nutrition-db nutrition_db"
  "meal-diary-db meal_diary_db"
  "recipe-db recipe_db"
  "menu-db menu_db"
  "shopping-list-db shopping_list_db"
  "payment-db payment_db"
  "notification-db notification_db"
  "admin-db admin_db"
)

# Uploaded files (avatars, Kho photos, delivery photos: inventory-uploads; ingredient and dish images: admin-uploads).
# The map tile cache (gateway-tile-cache) is NOT backed up: it refills by itself.
# shellcheck disable=SC2034  # used by the scripts that source this file
UPLOAD_VOLUMES=(inventory-uploads admin-uploads)

volume_name() { printf '%s_%s' "$PROJECT" "$1"; }

# Exact row counts of every table of one database, one "<db> <table> <count>" line each (no data).
# (The inner exec reads /dev/null: otherwise it would swallow the rest of the table list on stdin.)
row_counts() {
  local service="$1" database="$2" table
  local tables
  tables="$("${COMPOSE[@]}" exec -T "$service" psql -U postgres -d "$database" -At \
    -c "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name" | tr -d '\r')"
  while IFS= read -r table; do
    [ -n "$table" ] || continue
    printf '%s %s %s\n' "$database" "$table" \
      "$("${COMPOSE[@]}" exec -T "$service" psql -U postgres -d "$database" -At -c "SELECT count(*) FROM \"$table\"" < /dev/null | tr -d '\r')"
  done <<< "$tables"
}

# Waits until every container of the project is running and, when it has a healthcheck, healthy (max $1 seconds).
wait_healthy() {
  local timeout="${1:-600}" waited=0 pending
  while :; do
    pending="$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Names}} {{.Status}}' \
      | grep -Ev 'Up [^(]*$|\(healthy\)' || true)"
    [ -z "$pending" ] && return 0
    if [ "$waited" -ge "$timeout" ]; then
      echo "Still not healthy after ${timeout}s:" >&2
      printf '%s\n' "$pending" >&2
      return 1
    fi
    sleep 5
    waited=$((waited + 5))
  done
}

status_table() {
  docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format 'table {{.Names}}\t{{.Status}}' | sort
}
