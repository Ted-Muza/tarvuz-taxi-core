#!/usr/bin/env bash
# Единственное, что может сделать ключ обслуживания (см. docs/OPS.md).
# В ~/.ssh/authorized_keys сервера ключ записан так, что любая команда превращается в вызов этого файла:
#   restrict,command="/opt/tarvuz-taxi-core/scripts/ops.sh" ssh-ed25519 AAAA... tarvuz-ops
# Разрешён короткий список действий. Всё остальное отклоняется: войти на сервер этим ключом нельзя.
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/tarvuz-taxi-core}"
cd "$APP_DIR"
action="${SSH_ORIGINAL_COMMAND:-${1:-}}"

run() { if [ "${OPS_DRY:-}" = 1 ]; then echo "[проба] $*"; else "$@"; fi; }
health() { curl -fsS --max-time 5 http://127.0.0.1:3100/api/v1/health 2>/dev/null || echo "служба не отвечает"; echo; }

case "$action" in
  status)
    run docker compose ps
    echo; df -h / | tail -n 1
    free -m | sed -n 2p
    uptime
    echo; echo "копии:"; { ls -lh backups 2>/dev/null | tail -n 4; } || true
    echo; health
    ;;
  deploy)
    # новый код приходит архивом через стандартный ввод; .env и копии не затрагиваются
    if [ "${OPS_DRY:-}" = 1 ]; then cat > /dev/null; echo "[проба] распаковка архива"; else tar -x --no-same-owner -C "$APP_DIR"; fi
    run docker compose up -d --build
    # настройки Caddy читаются при запуске: после замены файла его надо перезапустить
    run docker compose restart caddy
    for i in $(seq 1 30); do
      if [ "${OPS_DRY:-}" = 1 ]; then break; fi
      curl -fsS --max-time 3 http://127.0.0.1:3100/api/v1/health > /dev/null 2>&1 && break
      sleep 2
    done
    health
    run docker compose ps
    run docker image prune -f
    ;;
  logs)
    run docker compose logs --tail 60 --no-log-prefix api
    ;;
  logs-caddy)
    run docker compose logs --tail 40 --no-log-prefix caddy
    ;;
  dump)
    # копия базы в стандартный вывод (сжатая); её забирает рабочий процесс «Копия базы с сервера» и сразу шифрует
    if [ "${OPS_DRY:-}" = 1 ]; then echo "[проба] scripts/dump-for-backup.sh"; else exec scripts/dump-for-backup.sh; fi
    ;;
  backup-now)
    run docker compose run --rm -e ONCE=1 backup
    { ls -lh backups 2>/dev/null | tail -n 3; } || true
    ;;
  verify-backup)
    run scripts/verify-backup-docker.sh
    ;;
  update-os)
    run dnf -y update
    echo "обновления установлены; для применения ядра нужна перезагрузка (действие reboot)"
    ;;
  reboot)
    run systemd-run --on-active=3 --unit=tarvuz-ops-reboot systemctl reboot
    echo "перезагрузка через 3 секунды"
    ;;
  revoke-sessions)
    run docker compose exec -T api node dist/src/db/revoke-all.js
    ;;
  *)
    echo "действие не разрешено: ${action:0:40}" >&2
    echo "разрешены: status, deploy, logs, logs-caddy, dump, backup-now, verify-backup, update-os, reboot, revoke-sessions" >&2
    exit 2
    ;;
esac
