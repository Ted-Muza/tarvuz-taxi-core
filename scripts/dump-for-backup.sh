#!/usr/bin/env bash
# Выдаёт копию базы в стандартный вывод. Лежит на основном сервере и назначается единственной
# разрешённой командой для ключа резервной машины в ~/.ssh/authorized_keys:
#
#   command="/opt/tarvuz-taxi-core/scripts/dump-for-backup.sh",no-port-forwarding,no-pty,no-agent-forwarding,no-X11-forwarding ssh-ed25519 AAAA... backup
#
# С таким ключом можно только получить копию: войти на сервер или что-то изменить им нельзя.
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose exec -T db pg_dump --no-owner --no-privileges -U tarvuz tarvuz_taxi | gzip -9
