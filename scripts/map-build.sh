#!/bin/sh
# Своя карта и свои маршруты из открытых данных OpenStreetMap (Узбекистан). Запускается на сервере действием map-build.
# 1) скачивает данные страны; 2) собирает плитки карты (planetiler); 3) собирает граф дорог (OSRM); 4) запускает службы tiles и osrm.
# Повторный запуск обновляет карту свежими данными. Работает 30-60 минут, журнал: mapdata/build.log.
set -eu
APP_DIR="${APP_DIR:-/opt/tarvuz-taxi-core}"
cd "$APP_DIR"
mkdir -p mapdata/osrm mapdata/tmp
cd mapdata
step() { echo; echo "=== $(date '+%H:%M:%S') $* ==="; }

step "1/4 данные OpenStreetMap: Узбекистан"
curl -fL --retry 5 --retry-delay 10 -C - -o tmp/uzbekistan.osm.pbf.part https://download.geofabrik.de/asia/uzbekistan-latest.osm.pbf
size=$(stat -c %s tmp/uzbekistan.osm.pbf.part)
[ "$size" -gt 20000000 ] || { echo "файл данных слишком мал ($size байт), остановка"; exit 1; }
mv tmp/uzbekistan.osm.pbf.part uzbekistan.osm.pbf
echo "данные: $size байт"

step "2/4 плитки карты (planetiler)"
docker run --rm -e JAVA_TOOL_OPTIONS="-Xmx3g" -v "$PWD":/data:z ghcr.io/onthegomap/planetiler:latest \
  --download --osm-path=/data/uzbekistan.osm.pbf --output=/data/tmp/map.mbtiles --force --tmpdir=/data/tmp/planetiler
[ "$(stat -c %s tmp/map.mbtiles)" -gt 5000000 ] || { echo "плитки не собрались"; exit 1; }
mv tmp/map.mbtiles map.mbtiles
rm -rf tmp/planetiler

step "3/4 граф дорог (OSRM)"
rm -rf tmp/osrm && mkdir -p tmp/osrm && cp uzbekistan.osm.pbf tmp/osrm/uz.osm.pbf
OSRM=ghcr.io/project-osrm/osrm-backend:latest
docker run --rm -v "$PWD/tmp/osrm":/data:z $OSRM osrm-extract -p /opt/car.lua /data/uz.osm.pbf
docker run --rm -v "$PWD/tmp/osrm":/data:z $OSRM osrm-partition /data/uz.osrm
docker run --rm -v "$PWD/tmp/osrm":/data:z $OSRM osrm-customize /data/uz.osrm
rm -f tmp/osrm/uz.osm.pbf
ls tmp/osrm | grep -q 'uz.osrm' || { echo "граф дорог не собрался"; exit 1; }

step "4/4 запуск служб карты и маршрутов"
cd "$APP_DIR"
docker compose --profile map stop osrm 2>/dev/null || true
rm -rf mapdata/osrm && mv mapdata/tmp/osrm mapdata/osrm
chmod -R a+rX mapdata
docker compose --profile map up -d --force-recreate tiles osrm
sleep 8
docker compose --profile map ps tiles osrm
echo
step "геоданные для поиска адресов"
docker compose exec -T api node geo-import.mjs /mapdata/uzbekistan.osm.pbf || echo "геоданные не загрузились: запустите действие geo-import"
echo
echo "=== $(date '+%H:%M:%S') ГОТОВО: карта и маршруты собраны ==="
