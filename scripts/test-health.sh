#!/usr/bin/env bash
# Health of the whole stack through the gateway (the only published port: 127.0.0.1:4000). The gateway's
# /api/health asks every service over the compose network; service ports are not published on the host.
set -u

GREEN='\033[0;32m'
RED='\033[0;31m'
NC='\033[0m'
BASE_URL="${BASE_URL:-http://localhost:4000}"
passed=0
total=0

check() {
  total=$((total + 1))
  if [[ "$2" == "OK" ]]; then printf "${GREEN}PASS${NC} %s\n" "$1"; passed=$((passed + 1)); else printf "${RED}FAIL${NC} %s (%s)\n" "$1" "$2"; fi
}

gateway=$(curl --silent --max-time 5 "$BASE_URL/health" 2>/dev/null || true)
[[ "$gateway" == *'"status":"OK"'* ]] && check gateway OK || check gateway unreachable
aggregate=$(curl --silent --max-time 15 "$BASE_URL/api/health" 2>/dev/null || true)
for service in auth-service family-service inventory-service nutrition-service meal-diary-service recipe-service menu-service shopping-list-service payment-service notification-service admin-service; do
  if [[ "$aggregate" == *"\"$service\":\"UP\""* ]]; then check "$service" OK; else check "$service" "not UP"; fi
done

printf '\n%s/%s Services Operational\n' "$passed" "$total"
[[ "$passed" -eq "$total" ]]
