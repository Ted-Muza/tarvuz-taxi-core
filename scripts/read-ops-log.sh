#!/usr/bin/env bash
# Читает ответ сервера из журнала запуска «Обслуживание сервера»: scripts/read-ops-log.sh <номер запуска>
# Нужен закрытый ключ age (файл из OPS_AGE_KEY). Журнал открытого репозитория виден всем, поэтому ответ в нём зашифрован.
set -euo pipefail
run="${1:?номер запуска}"
key="${OPS_AGE_KEY:?задайте OPS_AGE_KEY: путь к закрытому ключу age}"
gh run view "$run" --log | awk -F'\t' 'NF>=3 {print $3}' | sed -E 's/^\xEF\xBB\xBF//; s/^[0-9T:.-]+Z //' \
  | sed -n '/^действие: /p; /-----BEGIN AGE ENCRYPTED FILE-----/,/-----END AGE ENCRYPTED FILE-----/p' > /tmp/ops-log.$$
grep '^действие: ' /tmp/ops-log.$$ || true
sed -n '/-----BEGIN AGE/,/-----END AGE/p' /tmp/ops-log.$$ | age -d -i "$key"
rm -f /tmp/ops-log.$$
