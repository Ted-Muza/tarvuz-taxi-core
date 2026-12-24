#!/bin/sh
# Служба копий из docker-compose: каждые BACKUP_EVERY_SECONDS снимает копию базы в BACKUP_DIR.
# Подключение к базе берётся из переменных PGHOST, PGUSER, PGDATABASE, PGPASSWORD.
# Пустую или повреждённую копию не сохраняет: копия без таблиц никого не защитит.
# Это только первый слой, основная защита описана в docs/INCIDENT.md.
set -u
DIR="${BACKUP_DIR:-/backups}"
EVERY="${BACKUP_EVERY_SECONDS:-21600}"
KEEP="${BACKUP_KEEP_DAYS:-14}"
mkdir -p "$DIR"
while true; do
  f="$DIR/tarvuz_taxi_$(date +%Y-%m-%d_%H%M).sql.gz"
  if pg_dump --no-owner --no-privileges | gzip > "$f.tmp" && gzip -t "$f.tmp" && [ "$(gzip -dc "$f.tmp" | grep -c '^CREATE TABLE')" -ge 5 ]; then
    mv "$f.tmp" "$f"
    echo "копия готова: $f"
  else
    rm -f "$f.tmp"
    echo "копия НЕ получилась или в ней нет таблиц, не сохраняю" >&2
  fi
  # старые копии удаляются, только когда свежих осталось не меньше трёх
  fresh="$(find "$DIR" -name 'tarvuz_taxi_*.sql.gz' -mtime -"$KEEP" | wc -l)"
  [ "$fresh" -ge 3 ] && find "$DIR" -name 'tarvuz_taxi_*.sql.gz' -mtime +"$KEEP" -delete
  [ "${ONCE:-}" = 1 ] && break
  sleep "$EVERY"
done
