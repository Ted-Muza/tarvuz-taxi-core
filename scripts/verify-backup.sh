#!/usr/bin/env bash
# Проверка копии делом: восстанавливает её во временную базу, показывает, что внутри, и удаляет временную базу.
# Копия, которую ни разу не восстанавливали, копией не считается. Запускать раз в неделю и после каждого сбоя.
#
#   VERIFY_ADMIN_URL=postgresql://user:pass@localhost:5432/postgres scripts/verify-backup.sh <файл копии>
#   MAX_AGE_HOURS=30   необязательно: ошибка, если самый свежий заказ в копии старше этого
set -euo pipefail
file="${1:?файл копии}"
: "${VERIFY_ADMIN_URL:?адрес любого сервера PostgreSQL для проверки}"
here="$(cd "$(dirname "$0")" && pwd)"
scratch="verify_$(date +%s)_$$"
psql "$VERIFY_ADMIN_URL" -qc "CREATE DATABASE $scratch"
trap 'psql "$VERIFY_ADMIN_URL" -qc "DROP DATABASE IF EXISTS $scratch" > /dev/null' EXIT
target="${VERIFY_ADMIN_URL%/*}/$scratch"

"$here/restore.sh" "$file" "$target"
psql "$target" -At -F ': ' <<'SQL'
SELECT 'заказов', count(*) FROM orders;
SELECT 'последний заказ', COALESCE(max(created_at)::text, 'нет') FROM orders;
SELECT 'водителей', count(*) FROM drivers;
SELECT 'клиентов', count(*) FROM clients;
SELECT 'движений по балансу', count(*) FROM driver_ledger;
SELECT 'сумма балансов водителей', COALESCE(sum(balance), 0) FROM drivers;
SQL
if [ -n "${MAX_AGE_HOURS:-}" ]; then
  stale="$(psql "$target" -Atc "SELECT COALESCE(max(created_at) < now() - make_interval(hours => $MAX_AGE_HOURS), true) FROM orders")"
  if [ "$stale" = "t" ]; then
    echo "копия устарела: самый свежий заказ старше $MAX_AGE_HOURS ч" >&2
    exit 5
  fi
fi
echo "копия восстанавливается"
