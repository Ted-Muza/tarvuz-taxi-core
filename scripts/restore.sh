#!/usr/bin/env bash
# Восстанавливает базу из копии в ПУСТУЮ базу: scripts/restore.sh <файл копии> <адрес пустой базы>
# Для зашифрованной копии (.age) нужен закрытый ключ: AGE_IDENTITY=/путь/к/ключу
set -euo pipefail
file="${1:?файл копии}"
target="${2:?адрес пустой базы}"

tables="$(psql "$target" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")"
if [ "$tables" != "0" ]; then
  echo "в целевой базе уже есть таблицы ($tables): восстанавливаю только в пустую базу, чтобы ничего не затереть" >&2
  exit 2
fi

unpack() {
  case "$file" in
    *.age) age -d -i "${AGE_IDENTITY:?для зашифрованной копии задайте AGE_IDENTITY}" "$file" | gzip -dc ;;
    *) gzip -dc "$file" ;;
  esac
}
# схема public в пустой базе уже есть, поэтому её создание из копии пропускается
unpack | sed '/^CREATE SCHEMA public;$/d' | psql -q -v ON_ERROR_STOP=1 "$target" > /dev/null
echo "восстановлено: применённых миграций $(psql "$target" -Atc 'SELECT count(*) FROM schema_migrations')"
