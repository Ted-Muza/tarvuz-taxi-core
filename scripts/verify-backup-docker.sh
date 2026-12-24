#!/usr/bin/env bash
# Проверка копии на самом сервере: восстанавливает последнюю (или указанную) копию во временную базу внутри
# контейнера db, показывает, что в ней лежит, и удаляет временную базу. Рабочая база не затрагивается.
set -euo pipefail
cd "$(dirname "$0")/.."
PSQL="${PSQL_BASE:-docker compose exec -T db psql -U tarvuz}"
file="${1:-$(ls -1t backups/tarvuz_taxi_*.sql.gz 2>/dev/null | head -n 1)}"
[ -n "$file" ] && [ -f "$file" ] || { echo "копий нет" >&2; exit 3; }
scratch="verify_$(date +%s)"
$PSQL -d postgres -qc "CREATE DATABASE $scratch"
trap '$PSQL -d postgres -qc "DROP DATABASE IF EXISTS $scratch" > /dev/null' EXIT
gzip -dc "$file" | sed '/^CREATE SCHEMA public;$/d' | $PSQL -d "$scratch" -q -v ON_ERROR_STOP=1 > /dev/null
echo "копия: $file"
$PSQL -d "$scratch" -At -F ': ' <<'SQL'
SELECT 'применённых миграций', count(*) FROM schema_migrations;
SELECT 'заказов', count(*) FROM orders;
SELECT 'последний заказ', COALESCE(max(created_at)::text, 'нет') FROM orders;
SELECT 'водителей', count(*) FROM drivers;
SELECT 'клиентов', count(*) FROM clients;
SELECT 'сотрудников', count(*) FROM staff;
SELECT 'движений по балансу', count(*) FROM driver_ledger;
SQL
echo "копия восстанавливается"
