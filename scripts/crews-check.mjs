// Проверка окон «Экипажи» и «Трекинг экипажа» на настоящих данных сервера: те же запросы, что делает операторская.
// Печатает только числа (сколько водителей в каком состоянии, сколько часов и километров записано): без имён,
// телефонов, позывных, координат и адресов.
//   node crews-check.mjs [за_сколько_суток, не больше 3]
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = [join(here, 'dist/src'), join(here, '../dist/src')].find((d) => existsSync(join(d, 'taxi/reports.service.js')));
if (!dist) throw new Error('не найдена собранная служба (dist/src/taxi/reports.service.js)');
const { DbService } = require(join(dist, 'db/db.service.js'));
const { DriversService } = require(join(dist, 'taxi/drivers.service.js'));
const { ReportsService } = require(join(dist, 'taxi/reports.service.js'));

const days = Math.min(3, Math.max(0.1, Number(process.argv[2]) || 3));
const db = new DbService();
try {
  const drivers = new DriversService(db);
  const reports = new ReportsService(db);
  const to = new Date();
  const from = new Date(to.getTime() - days * 86400e3);
  const services = (await db.query('SELECT id FROM services ORDER BY id')).rows.map((r) => Number(r.id));
  for (const sid of services) {
    const t0 = Date.now();
    const list = await drivers.list(sid);
    const by = {};
    for (const d of list) by[d.mode] = (by[d.mode] ?? 0) + 1;
    const odd = list.filter((d) => d.mode !== 'offline' && !d.since).length;
    console.log(`служба ${sid}: водителей ${list.length}, по состояниям ${JSON.stringify(by)}, на линии без времени начала: ${odd}, запрос ${Date.now() - t0} мс`);
    // трекинг: у кого за это время есть запись пути
    const have = (await db.query('SELECT driver_id, count(*) AS n FROM driver_positions p JOIN drivers d ON d.id = p.driver_id WHERE d.service_id=$1 AND p.at >= $2 GROUP BY 1 ORDER BY 2 DESC LIMIT 10', [sid, from.toISOString()])).rows;
    if (!have.length) console.log(`  записей пути за ${days} сут. нет`);
    let n = 0;
    for (const h of have) {
      const t1 = Date.now();
      const r = await reports.driverDay(Number(h.driver_id), undefined, { from: from.toISOString(), to: to.toISOString() });
      const gaps = r.route.filter((x) => x.gap).length;
      console.log(
        `  водитель ${++n}: точек в базе ${h.n}, на карту ${r.route.length} (обрывов связи ${gaps}); на линии ${r.online.minutes} мин, в движении ${r.movingMin.moving} мин и ${r.movingMin.km} км, стоял ${r.movingMin.standing} мин, не записано ${r.movingMin.noData} мин; ` +
          `с клиентом ${r.distanceKm.withClient} км за ${r.timeMin.withClient} мин, к клиенту ${r.distanceKm.toClient} км за ${r.timeMin.toClient} мин, ждал ${r.timeMin.waiting} мин, без заказа ${r.distanceKm.free} км за ${r.timeMin.free} мин; ` +
          `заказов за это время ${r.trips.length}, выполнено ${r.orders.done}; макс. скорость ${r.speedKmh.max}; запрос ${Date.now() - t1} мс`,
      );
    }
  }
} finally {
  await db.onModuleDestroy();
}
