#!/usr/bin/env bash
# Забирает резервную копию базы с основного сервера.
#
# Запускается НЕ на основном сервере, а на отдельной машине (третий сервер или офисный компьютер).
# Смысл: у основного сервера нет ни доступа к хранилищу копий, ни ключа от него. Если взломают
# сам сервер или его провайдера, копии останутся целыми и стереть их оттуда нельзя.
#
# Настройки (переменные окружения):
#   BACKUP_DIR           куда складывать копии (обязательно)
#   SOURCE_DATABASE_URL  прямой адрес базы через закрытый туннель, ЛИБО
#   SOURCE_SSH           user@host: ключ этой машины на сервере ограничен одной командой,
#                        scripts/dump-for-backup.sh, и ничего другого сделать не может
#   AGE_RECIPIENT        открытый ключ age: копия шифруется, расшифровать её можно только закрытым
#                        ключом, который владелец хранит отдельно (не на сервере и не на этой машине)
#   KEEP_DAYS            сколько дней хранить копии (по умолчанию 30)
#
# Коды выхода: 0 копия готова; 2 нет настроек; 3 копия пустая или битая;
#              4 копия готова, но вдвое меньше предыдущей — возможно, базу стёрли, нужна проверка человеком.
set -euo pipefail

: "${BACKUP_DIR:?задайте BACKUP_DIR}"
KEEP_DAYS="${KEEP_DAYS:-30}"
mkdir -p "$BACKUP_DIR"
out="$BACKUP_DIR/tarvuz_taxi_$(date +%Y-%m-%d_%H%M%S).sql.gz"
tmp="$out.tmp"
trap 'rm -f "$tmp"' EXIT

if [ -n "${SOURCE_DATABASE_URL:-}" ]; then
  pg_dump --no-owner --no-privileges "$SOURCE_DATABASE_URL" | gzip -9 > "$tmp"
elif [ -n "${SOURCE_SSH:-}" ]; then
  ssh -o BatchMode=yes -o ConnectTimeout=20 "$SOURCE_SSH" > "$tmp"
else
  echo "задайте SOURCE_DATABASE_URL или SOURCE_SSH" >&2
  exit 2
fi

# копия должна быть целым архивом и содержать таблицы
if ! gzip -t "$tmp" 2>/dev/null || [ "$(gzip -dc "$tmp" | grep -c '^CREATE TABLE' || true)" -lt 5 ]; then
  echo "копия пустая или битая, не сохраняю" >&2
  exit 3
fi

new_size="$(wc -c < "$tmp")"
prev="$(ls -1t "$BACKUP_DIR"/tarvuz_taxi_*.sql.gz "$BACKUP_DIR"/tarvuz_taxi_*.sql.gz.age 2>/dev/null | head -n 1 || true)"
prev_size=0
[ -n "$prev" ] && prev_size="$(wc -c < "$prev")"

if [ -n "${AGE_RECIPIENT:-}" ]; then
  age -r "$AGE_RECIPIENT" -o "$out.age" "$tmp"
  rm -f "$tmp"
  out="$out.age"
else
  mv "$tmp" "$out"
fi
echo "копия готова: $out ($new_size байт)"

# старые копии удаляются, только если свежих осталось не меньше трёх
fresh="$(find "$BACKUP_DIR" -name 'tarvuz_taxi_*.sql.gz*' -mtime -"$KEEP_DAYS" | wc -l)"
if [ "$fresh" -ge 3 ]; then
  find "$BACKUP_DIR" -name 'tarvuz_taxi_*.sql.gz*' -mtime +"$KEEP_DAYS" -delete
fi

if [ "$prev_size" -gt 0 ] && [ "$((new_size * 2))" -lt "$prev_size" ]; then
  echo "ВНИМАНИЕ: копия вдвое меньше предыдущей ($new_size против $prev_size байт). Возможно, данные в базе стёрты. Предыдущие копии не тронуты." >&2
  exit 4
fi
