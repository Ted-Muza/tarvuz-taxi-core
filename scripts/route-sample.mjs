// Образец маршрута со своего сервера маршрутов: линия пути и манёвры между двумя точками в Буке.
// Нужен для проверки навигатора (страница /nav/?demo=1). Печатает только геометрию дорог: личных данных здесь нет.
//   node route-sample.mjs [lat1,lon1 lat2,lon2]
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const file = [join(here, 'dist/src/taxi/routing.service.js'), join(here, '../dist/src/taxi/routing.service.js')].find((f) => existsSync(f));
if (!file) throw new Error('не найден собранный сервис маршрутов (dist/src/taxi/routing.service.js)');
const { RoutingService } = require(file);

const pt = (v, d) => {
  const [lat, lon] = String(v ?? d).split(',').map(Number);
  return { lat, lon };
};
const a = pt(process.argv[2], '40.7990,69.1870');
const b = pt(process.argv[3], '40.8255,69.2180');
const r5 = (n) => Math.round(n * 1e5) / 1e5;
// сырые шаги сервера маршрутов: вид манёвра, направление, длина, название. По ним видно, что навигатор пропускает.
try {
  const j = await (await fetch(`${process.env.OSRM_URL}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false&steps=true`)).json();
  let at = 0;
  for (const s of j?.routes?.[0]?.legs?.[0]?.steps ?? []) {
    console.log(`RAW ${Math.round(at)} м | ${s.maneuver?.type} | ${s.maneuver?.modifier ?? '-'} | ${Math.round(s.distance)} м | ${s.name || '-'}`);
    at += s.distance;
  }
} catch (e) {
  console.log('RAW недоступно: ' + (e?.message ?? e));
}
for (const lang of ['ru', 'uz']) {
  const r = await new RoutingService().route(a, b, true, lang);
  console.log(`ROUTE_${lang.toUpperCase()} ` + JSON.stringify({ ...r, line: r.line.map((p) => [r5(p[0]), r5(p[1])]), steps: r.steps.map((s) => ({ ...s, lat: r5(s.lat), lon: r5(s.lon) })) }));
}
