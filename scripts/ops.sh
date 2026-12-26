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
  deploy-web)
    # только страницы (папка web): приходят архивом и кладутся в работающую службу без пересборки и перезапуска,
    # водители на линии этого не замечают. Полная выкладка (deploy) потом собирает образ с теми же файлами.
    if [ "${OPS_DRY:-}" = 1 ]; then cat > /dev/null; echo "[проба] распаковка страниц"; else tar -x --no-same-owner -C "$APP_DIR" web; fi
    run docker compose cp web/. api:/app/web/
    health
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
  map-build)
    # сборка своей карты и маршрутов идёт долго: запускается отдельно от этого подключения, журнал в mapdata/build.log
    mkdir -p mapdata
    if [ -f mapdata/build.pid ] && kill -0 "$(cat mapdata/build.pid)" 2>/dev/null; then echo "сборка карты уже идёт"; tail -n 5 mapdata/build.log; exit 0; fi
    if [ "${OPS_DRY:-}" = 1 ]; then echo "[проба] scripts/map-build.sh"; exit 0; fi
    APP_DIR="$APP_DIR" setsid nohup sh scripts/map-build.sh > mapdata/build.log 2>&1 < /dev/null &
    echo $! > mapdata/build.pid
    echo "сборка карты запущена, журнал: mapdata/build.log"
    ;;
  geo-import)
    # свои геоданные из файла карты: улицы, дома, места (таблица geo_objects). Идёт 1-3 минуты.
    run docker compose exec -T api node geo-import.mjs /mapdata/uzbekistan.osm.pbf
    run docker compose exec -T db psql -U tarvuz -d tarvuz_taxi -Atc "SELECT kind || ': ' || count(*) FROM geo_objects GROUP BY kind ORDER BY 1"
    ;;
  geo-check)
    # сколько объектов своих геоданных всего и рядом с Букой (около 6 км), и примеры названий
    run docker compose exec -T db psql -U tarvuz -d tarvuz_taxi -Atc "SELECT 'всего ' || kind || ': ' || count(*) FROM geo_objects GROUP BY kind ORDER BY 1"
    run docker compose exec -T db psql -U tarvuz -d tarvuz_taxi -Atc "SELECT 'у Буки ' || kind || ': ' || count(*) FROM geo_objects WHERE abs(lat - 40.8087) < 0.055 AND abs(lon - 69.1988) < 0.072 GROUP BY kind ORDER BY 1"
    run docker compose exec -T db psql -U tarvuz -d tarvuz_taxi -Atc "SELECT kind || ' | ' || name || ' | ' || COALESCE(city, '') FROM geo_objects WHERE abs(lat - 40.8087) < 0.03 AND abs(lon - 69.1988) < 0.04 AND kind IN ('street', 'poi') ORDER BY kind, name LIMIT 40"
    ;;
  trip-check)
    # последние завершённые поездки: что записал телефон и как посчитал сервер (только числа, без координат и имён)
    run docker compose exec -T api node trip-check.mjs 8
    ;;
  crews-check)
    # окна «Экипажи» и «Трекинг» на настоящих данных: те же запросы, что делает операторская (только числа)
    run docker compose exec -T api node crews-check.mjs 3
    ;;
  route-sample)
    # образец маршрута со своего сервера маршрутов (геометрия дорог, без личных данных): для проверки навигатора
    run docker compose exec -T api node route-sample.mjs
    ;;
  map-status)
    if [ -f mapdata/build.pid ] && kill -0 "$(cat mapdata/build.pid)" 2>/dev/null; then echo "сборка идёт"; else echo "сборка не идёт"; fi
    grep '^===' mapdata/build.log 2>/dev/null | tail -n 8 || true
    echo "--- конец журнала:"; tail -n 12 mapdata/build.log 2>/dev/null | cut -c1-300 || true
    ls -la mapdata 2>/dev/null || true
    run docker compose --profile map ps
    echo "--- проверка маршрута (Бука, две точки):"
    docker compose exec -T api node -e "fetch('http://osrm:5000/route/v1/driving/69.1988,40.8087;69.2188,40.8387?overview=false').then(r=>r.json()).then(j=>console.log(j.code, j.routes&&j.routes[0]&&(j.routes[0].distance+' м, '+Math.round(j.routes[0].duration)+' с'))).catch(e=>console.log('маршруты не отвечают:', e.message))" 2>&1 | tail -n 2
    echo "--- проверка плиток:"
    docker compose exec -T api node -e "fetch('http://tiles:8080/styles.json').then(r=>r.json()).then(j=>console.log('стили:', j.map(s=>s.id).join(', '))).catch(e=>console.log('плитки не отвечают:', e.message))" 2>&1 | tail -n 2
    df -h / | tail -1
    free -m | sed -n 2p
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
    echo "разрешены: status, deploy, deploy-web, logs, logs-caddy, dump, map-build, map-status, geo-import, geo-check, trip-check, crews-check, route-sample, backup-now, verify-backup, update-os, reboot, revoke-sessions" >&2
    exit 2
    ;;
esac
