#!/usr/bin/env bash
# Restores the PC backup (scripts/deploy/backup-pc.ps1) on the VM: the 11 databases and the upload volumes.
#
#   scripts/deploy/restore-server.sh --dry-run ~/smartkitchen-restore/20261130-201500   # only lists what it would do
#   scripts/deploy/restore-server.sh ~/smartkitchen-restore/20261130-201500             # restore, then start everything
#   scripts/deploy/restore-server.sh --verify ~/smartkitchen-restore/20261130-201500    # row counts: PC vs server
#
# Order: images built (build-sequential.sh with NO_UP=1) -> containers created -> everything except the databases
# stopped -> each database dropped and recreated, then pg_restore -> upload volumes replaced -> stack started (each
# service runs `prisma migrate deploy` at start as usual) -> health wait. Prints counts and sizes only.
# Never removes a volume and never runs `down`.
set -euo pipefail
# shellcheck source=scripts/deploy/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

MODE="restore"
case "${1:-}" in
  --dry-run) MODE="dry-run"; shift ;;
  --verify) MODE="verify"; shift ;;
esac
BACKUP="${1:-}"
if [ -z "$BACKUP" ] || [ ! -d "$BACKUP" ]; then
  echo "Usage: $0 [--dry-run|--verify] <backup folder from backup-pc.ps1>" >&2
  exit 2
fi
BACKUP="$(cd "$BACKUP" && pwd)"

# ---------- checks: every file is there ----------
missing=0
for entry in "${DATABASES[@]}"; do
  read -r _service database <<< "$entry"
  if [ ! -s "$BACKUP/$database.dump" ]; then echo "missing: $database.dump" >&2; missing=$((missing + 1)); fi
done
for volume in "${UPLOAD_VOLUMES[@]}"; do
  if [ ! -s "$BACKUP/$volume.tar.gz" ]; then echo "missing: $volume.tar.gz" >&2; missing=$((missing + 1)); fi
done
if [ "$missing" -gt 0 ]; then echo "$missing file(s) missing in $BACKUP; nothing was changed." >&2; exit 1; fi

# ---------- verify: compare row counts with the PC (counts.txt written by backup-pc.ps1) ----------
if [ "$MODE" = "verify" ]; then
  if [ ! -s "$BACKUP/counts.txt" ]; then echo "No counts.txt in $BACKUP" >&2; exit 1; fi
  server_counts="$(mktemp)"
  trap 'rm -f "$server_counts"' EXIT
  for entry in "${DATABASES[@]}"; do
    read -r service database <<< "$entry"
    row_counts "$service" "$database" >> "$server_counts"
  done
  differences=0
  while read -r database table pc_count; do
    server_count="$(awk -v d="$database" -v t="$table" '$1 == d && $2 == t { print $3 }' "$server_counts")"
    if [ "${server_count:-missing}" != "$pc_count" ]; then
      echo "DIFF $database.$table: PC $pc_count, server ${server_count:-missing}"
      differences=$((differences + 1))
    fi
  done < <(tr -d '\r' < "$BACKUP/counts.txt")
  echo "$(wc -l < "$BACKUP/counts.txt") tables compared, $differences difference(s)."
  echo "(Rows written on the server after the restore, e.g. sessions or health logs, also show up as differences.)"
  [ "$differences" -eq 0 ]
  exit $?
fi

# ---------- plan ----------
echo "Backup: $BACKUP"
for entry in "${DATABASES[@]}"; do
  read -r service database <<< "$entry"
  echo "  database $database ($service): $(du -h "$BACKUP/$database.dump" | cut -f1) dump -> drop, recreate, pg_restore"
done
for volume in "${UPLOAD_VOLUMES[@]}"; do
  echo "  volume $(volume_name "$volume"): $(du -h "$BACKUP/$volume.tar.gz" | cut -f1) archive -> emptied, then extracted"
done
echo "  then: start the whole stack and wait for health"
if [ "$MODE" = "dry-run" ]; then echo "Dry run: nothing was changed."; exit 0; fi

read -r -p "This REPLACES the server's data with the backup above. Type RESTORE to continue: " answer
[ "$answer" = "RESTORE" ] || { echo "Cancelled; nothing was changed."; exit 1; }

# ---------- 1. containers exist (volumes created), only the databases running ----------
"${COMPOSE[@]}" create
mapfile -t app_services < <("${COMPOSE[@]}" config --services | grep -Ev -- '-db$' | sort)
"${COMPOSE[@]}" stop "${app_services[@]}"
db_services=()
for entry in "${DATABASES[@]}"; do read -r service _database <<< "$entry"; db_services+=("$service"); done
"${COMPOSE[@]}" up -d "${db_services[@]}"
echo "Waiting for the databases..."
for service in "${db_services[@]}"; do
  for _ in $(seq 1 60); do
    if "${COMPOSE[@]}" exec -T "$service" pg_isready -U postgres >/dev/null 2>&1; then break; fi
    sleep 2
  done
done

# ---------- 2. databases: drop + recreate (empty), then restore the dump ----------
for entry in "${DATABASES[@]}"; do
  read -r service database <<< "$entry"
  "${COMPOSE[@]}" exec -T "$service" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q \
    -c "DROP DATABASE IF EXISTS \"$database\" WITH (FORCE)" -c "CREATE DATABASE \"$database\""
  "${COMPOSE[@]}" exec -T "$service" pg_restore -U postgres -d "$database" --no-owner --no-acl --exit-on-error < "$BACKUP/$database.dump"
  tables="$("${COMPOSE[@]}" exec -T "$service" psql -U postgres -d "$database" -At \
    -c "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")"
  echo "restored $database: $tables tables"
done

# ---------- 3. upload volumes: emptied, then the archive extracted (owners kept: the services run as node) ----------
for volume in "${UPLOAD_VOLUMES[@]}"; do
  docker run --rm -v "$(volume_name "$volume"):/data" -v "$BACKUP:/backup:ro" alpine:3.20 \
    sh -c "find /data -mindepth 1 -delete && tar -xzpf /backup/$volume.tar.gz -C /data && echo \"restored $volume: \$(find /data -type f | wc -l) files\""
done

# ---------- 4. everything up ----------
"${COMPOSE[@]}" up -d
echo "Waiting for every container to be healthy (max 10 min)..."
if wait_healthy 600; then echo "All healthy."; else echo "Some containers are not healthy yet (see above)."; fi
status_table
echo "Next: $0 --verify $BACKUP"
