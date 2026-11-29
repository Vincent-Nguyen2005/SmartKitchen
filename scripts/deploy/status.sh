#!/usr/bin/env bash
# Quick health view of the VM: containers and health, memory, disk (warns above 80 %), last backup.
#   scripts/deploy/status.sh
set -euo pipefail
# shellcheck source=scripts/deploy/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

echo "== Containers (project $PROJECT)"
status_table
total="$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" -q | wc -l)"
healthy="$(docker ps --filter "label=com.docker.compose.project=$PROJECT" --filter health=healthy -q | wc -l)"
unhealthy="$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Status}}' | grep -cv '^Up' || true)"
echo "$total containers, $healthy healthy, $unhealthy not running"

echo
echo "== Memory"
free -h | awk 'NR <= 3'
echo
echo "== Memory per container (top 8)"
docker stats --no-stream --format '{{.MemUsage}}\t{{.Name}}' | sort -hr | head -8

echo
echo "== Disk"
warn=0
while read -r mount used; do
  percent="${used%\%}"
  if [ "$percent" -ge 80 ]; then echo "WARNING: $mount is $used full"; warn=1; else echo "$mount: $used used"; fi
done < <(df --output=target,pcent / /var/lib/docker 2>/dev/null | tail -n +2 | sort -u)
docker system df --format 'table {{.Type}}\t{{.Size}}\t{{.Reclaimable}}'
[ "$warn" -eq 0 ] || echo "Free space: docker image prune -f && docker builder prune -f (never remove the volumes: they hold the data)"

echo
echo "== Last backup"
latest="$(find "$HOME/backups" -mindepth 1 -maxdepth 1 -type d -name '20*' 2>/dev/null | sort | tail -1 || true)"
if [ -n "$latest" ]; then echo "$(basename "$latest") ($(du -sh "$latest" | cut -f1))"; else echo "none yet (see backup-cron.sh)"; fi
