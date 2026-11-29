#!/usr/bin/env bash
# Daily backup on the VM: pg_dump (custom format) of the 11 databases + the upload volumes into ~/backups/<timestamp>,
# keeping 7 days. Same file layout as backup-pc.ps1, so restore-server.sh can restore it.
#
# crontab -e   (as azureuser), one line:
#   0 3 * * * /bin/bash /home/azureuser/SmartKitchen/scripts/deploy/backup-cron.sh >> /home/azureuser/backups/backup.log 2>&1
#
# Logs counts and sizes only.
set -euo pipefail
# shellcheck source=scripts/deploy/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ROOT="${BACKUP_ROOT:-$HOME/backups}"
KEEP_DAYS="${KEEP_DAYS:-7}"
TARGET="$ROOT/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$TARGET"
chmod 700 "$ROOT" "$TARGET"

echo "== $(date '+%F %T') backup to $TARGET"
for entry in "${DATABASES[@]}"; do
  read -r service database <<< "$entry"
  "${COMPOSE[@]}" exec -T "$service" pg_dump -U postgres -Fc -d "$database" > "$TARGET/$database.dump"
  row_counts "$service" "$database" >> "$TARGET/counts.txt"
  echo "  $database: $(du -h "$TARGET/$database.dump" | cut -f1)"
done
# The archive is written by root inside the container: hand it to the calling user, or the chmod below fails.
for volume in "${UPLOAD_VOLUMES[@]}"; do
  docker run --rm -v "$(volume_name "$volume"):/data:ro" -v "$TARGET:/backup" alpine:3.20 \
    sh -c "tar -czf /backup/$volume.tar.gz -C /data . && chown $(id -u):$(id -g) /backup/$volume.tar.gz"
  echo "  $volume: $(du -h "$TARGET/$volume.tar.gz" | cut -f1)"
done
chmod 600 "$TARGET"/*

# Keep KEEP_DAYS days.
find "$ROOT" -mindepth 1 -maxdepth 1 -type d -name '20*' -mtime +"$KEEP_DAYS" -print -exec rm -rf {} +
echo "  total kept: $(du -sh "$ROOT" | cut -f1); disk / $(df -h / | awk 'NR == 2 { print $5 }') used"
