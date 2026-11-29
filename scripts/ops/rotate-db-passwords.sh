#!/usr/bin/env bash
# Rotates the password of the "postgres" user in every SmartKitchen PostgreSQL container to POSTGRES_PASSWORD from
# the root .env (docs/ops/rotate-db-passwords.md). The password is never printed and never appears on a command line:
# it is only in this script's environment, forwarded with `docker compose exec -e NEW_PG_PASSWORD` (name only) and
# read inside the container by psql's \getenv.
#
#   scripts/ops/rotate-db-passwords.sh --check   # validate .env and reach every database, change nothing
#   scripts/ops/rotate-db-passwords.sh           # rotate, verify, then tell you to recreate the services
set -euo pipefail

PROJECT="smartkitchen"
DATABASES=(auth-db:auth_db family-db:family_db inventory-db:inventory_db nutrition-db:nutrition_db meal-diary-db:meal_diary_db recipe-db:recipe_db menu-db:menu_db shopping-list-db:shopping_list_db payment-db:payment_db notification-db:notification_db admin-db:admin_db)
CHECK_ONLY=0
[[ "${1:-}" == "--check" ]] && CHECK_ONLY=1
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

# Read POSTGRES_PASSWORD from .env (only that line; the value is never printed).
read_env_password() {
  local line value
  [[ -f .env ]] || { echo "No .env in the repository root." >&2; return 1; }
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?POSTGRES_PASSWORD[[:space:]]*=(.*)$ ]] || continue
    value="${BASH_REMATCH[2]}"
    value="${value#"${value%%[![:space:]]*}"}"; value="${value%"${value##*[![:space:]]}"}"
    if [[ "$value" =~ ^\"(.*)\"$ || "$value" =~ ^\'(.*)\'$ ]]; then value="${BASH_REMATCH[1]}"; fi
    printf '%s' "$value"
    return 0
  done < .env
  return 1
}

NEW_PG_PASSWORD="$(read_env_password || true)"
if [[ -z "$NEW_PG_PASSWORD" ]]; then echo "POSTGRES_PASSWORD is not set in .env. Generate one: openssl rand -hex 24" >&2; exit 1; fi
if [[ "$NEW_PG_PASSWORD" == "postgres" || "$NEW_PG_PASSWORD" == replace-* ]]; then echo "POSTGRES_PASSWORD is still a default / placeholder." >&2; exit 1; fi
if (( ${#NEW_PG_PASSWORD} < 24 )); then echo "POSTGRES_PASSWORD must be at least 24 characters (openssl rand -hex 24 gives 48)." >&2; exit 1; fi
if [[ ! "$NEW_PG_PASSWORD" =~ ^[A-Za-z0-9._~-]+$ ]]; then echo "POSTGRES_PASSWORD may only contain letters, digits and . _ ~ - (it is embedded in DATABASE_URL)." >&2; exit 1; fi
export NEW_PG_PASSWORD

failures=0
for entry in "${DATABASES[@]}"; do
  service="${entry%%:*}"; database="${entry#*:}"
  if ! docker compose -p "$PROJECT" exec -T "$service" pg_isready -U postgres -d "$database" >/dev/null 2>&1; then
    echo "FAIL $service: not running / not ready"; failures=$((failures + 1)); continue
  fi
  if (( CHECK_ONLY )); then echo "OK   $service: reachable"; continue; fi
  # ALTER USER through the local socket (trusted inside the container); the value comes from the environment.
  if ! printf '%s\n' '\getenv pw NEW_PG_PASSWORD' "ALTER USER postgres WITH PASSWORD :'pw';" \
      | docker compose -p "$PROJECT" exec -T -e NEW_PG_PASSWORD "$service" psql -v ON_ERROR_STOP=1 -q -U postgres -d "$database" >/dev/null; then
    echo "FAIL $service: ALTER USER failed"; failures=$((failures + 1)); continue
  fi
  # Verify over the network name (password authentication, not the trusted loopback): new works, old default fails.
  if PGPASSWORD="$NEW_PG_PASSWORD" docker compose -p "$PROJECT" exec -T -e PGPASSWORD "$service" psql -h "$service" -U postgres -d "$database" -tAc 'select 1' >/dev/null 2>&1; then
    if PGPASSWORD=postgres docker compose -p "$PROJECT" exec -T -e PGPASSWORD "$service" psql -h "$service" -U postgres -d "$database" -tAc 'select 1' >/dev/null 2>&1; then
      echo "FAIL $service: the old default password still works"; failures=$((failures + 1))
    else
      echo "OK   $service: new password works, old default refused"
    fi
  else
    echo "FAIL $service: login with the new password failed"; failures=$((failures + 1))
  fi
done
unset NEW_PG_PASSWORD

if (( failures > 0 )); then echo; echo "$failures database(s) failed. Fix them and run the script again (it is safe to repeat)." >&2; exit 1; fi
if (( CHECK_ONLY )); then echo; echo "Check passed. Run without --check to rotate."; exit 0; fi
cat <<'EOF'

All databases now use the new password. Recreate the stack so every service gets the new DATABASE_URL
(volumes and data are kept; never use `down -v`):

  docker compose -p smartkitchen up -d

Then check: docker compose -p smartkitchen ps   (every container "healthy")
EOF
