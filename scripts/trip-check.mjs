// Разбор последних завершённых поездок: что записал телефон и как это посчитал сервер.
// Нужен для сверки таксометра с Такси Мастер. Печатает только итоговые числа: координаты, телефоны и имена не выводятся.
//   node trip-check.mjs [сколько_поездок]
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const coreDir = [join(here, 'dist/src/core'), join(here, '../dist/src/core')].find((d) => existsSync(join(d, 'taximeter.js')));
if (!coreDir) throw new Error('не найден собранный таксометр (dist/src/core/taximeter.js)');
const { measure, haversineM, pointInPolygon } = require(join(coreDir, 'taximeter.js'));
const { tariffFromJson } = require(join(coreDir, 'tariff.js'));

const N = Math.min(20, Math.max(1, Number(process.argv[2]) || 6));
const q = (arr, p) => (arr.length ? [...arr].sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(arr.length * p))] : 0);
const f1 = (x) => (Math.round(x * 10) / 10).toString();
const f3 = (x) => (Math.round(x * 1000) / 1000).toFixed(3);
const local = (d) => (d ? new Date(new Date(d).getTime() + 5 * 3600_000).toISOString().slice(0, 19).replace('T', ' ') : '-');

/**
 * Пересчёт «как у Такси Мастер»: общий путь идёт по всем точкам, а в оплату попадает только путь на скорости
 * не ниже порога простоя. Скорость берётся по смещению за окно windowS секунд, чтобы дрожание GPS на месте
 * не выглядело движением.
 */
function replay(fixes, idleKmh, windowS, maxAccM = 30) {
  const good = fixes.filter((f) => (f.accuracyM ?? 10) <= maxAccM);
  let rawM = 0;
  let paidM = 0;
  let idleM = 0;
  let idleS = 0;
  let movingS = 0;
  let j = 0;
  for (let i = 1; i < good.length; i++) {
    const a = good[i - 1];
    const b = good[i];
    const dt = b.t - a.t;
    if (dt <= 0) continue;
    const d = haversineM(a.lat, a.lon, b.lat, b.lon);
    if ((d / dt) * 3.6 > 160) continue; // скачок GPS
    while (j < i - 1 && b.t - good[j + 1].t >= windowS) j++;
    const w = good[j];
    const wdt = b.t - w.t;
    const v = wdt > 0 ? (haversineM(w.lat, w.lon, b.lat, b.lon) / wdt) * 3.6 : 0;
    rawM += d;
    if (v < idleKmh) {
      idleM += d;
      idleS += dt;
    } else {
      paidM += d;
      movingS += dt;
    }
  }
  return { rawKm: rawM / 1000, paidKm: paidM / 1000, idleKm: idleM / 1000, idleS, movingS };
}

/**
 * Медленные участки поездки: подряд идущие шаги со скоростью ниже порога. По ним видно, какое правило простоя
 * даёт те же секунды и метры, что показал Такси Мастер. Печатаются только длительности и метры.
 */
function slowEpisodes(fixes, idleKmh, maxAccM = 30) {
  const good = fixes.filter((f) => (f.accuracyM ?? 10) <= maxAccM);
  const steps = [];
  for (let i = 1; i < good.length; i++) {
    const dt = good[i].t - good[i - 1].t;
    if (dt <= 0) continue;
    const d = haversineM(good[i - 1].lat, good[i - 1].lon, good[i].lat, good[i].lon);
    const v = (d / dt) * 3.6;
    if (v > 160) continue;
    steps.push({ at: good[i].t - good[0].t, dt, d, v });
  }
  const bands = [[0, 0.5], [0.5, 1], [1, 2], [2, 3], [3, 4], [4, 5]].map(([a, b]) => {
    const x = steps.filter((s) => s.v >= a && s.v < b);
    return `${a}-${b} км/ч: ${Math.round(x.reduce((q1, s) => q1 + s.dt, 0))} с, ${f1(x.reduce((q1, s) => q1 + s.d, 0))} м`;
  });
  const episodes = [];
  let cur = null;
  for (const s of steps) {
    if (s.v < idleKmh) {
      if (!cur) cur = { at: s.at - s.dt, dur: 0, path: 0, parts: [] };
      cur.dur += s.dt;
      cur.path += s.d;
      cur.parts.push({ end: cur.dur, d: s.d });
    } else if (cur) {
      episodes.push(cur);
      cur = null;
    }
  }
  if (cur) episodes.push(cur);
  const delays = [10, 20, 30, 45, 60, 90, 120].map((x) => {
    let t = 0;
    let m = 0;
    for (const e of episodes) {
      if (e.dur <= x) continue;
      t += e.dur - x;
      for (const part of e.parts) if (part.end > x) m += part.d;
    }
    return `после ${x} с: ${Math.round(t)} с, ${f1(m)} м`;
  });
  return { bands, episodes, delays };
}

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  const orders = (
    await db.query(
      `SELECT o.id, o.source, o.state, o.total, o.app_total, o.needs_review, o.review_reasons, o.meter, o.receipt,
              o.created_at, o.arrived_at, o.started_at, o.finished_at, o.continues_order_id, o.driver_id,
              t.params AS tariff, t.name AS tariff_name, s.settings
         FROM orders o JOIN tariffs t ON t.id = o.tariff_id JOIN services s ON s.id = o.service_id
        WHERE o.state = 'done' ORDER BY o.finished_at DESC NULLS LAST LIMIT $1`,
      [N],
    )
  ).rows;
  console.log(`завершённых поездок показано: ${orders.length}`);
  for (const o of orders) {
    const tariff = tariffFromJson(o.tariff);
    const idleKmh = tariff.idleSpeedKmh ?? 5;
    const poly = tariff.cityPolygon;
    const center = Array.isArray(o.settings?.center) ? o.settings.center : [40.8087, 69.1988];
    const stored = (await db.query('SELECT points FROM tracks WHERE order_id=$1', [o.id])).rows[0]?.points ?? [];
    const seen = new Set();
    const fixes = [];
    for (const p of [...stored].sort((a, b) => a[0] - b[0])) {
      if (seen.has(p[0])) continue;
      seen.add(p[0]);
      fixes.push({ t: p[0], lat: p[1], lon: p[2], accuracyM: p[3] ?? undefined, mock: p[4] === 1, speed: p[5] ?? undefined });
    }
    const tripMin = o.started_at && o.finished_at ? (new Date(o.finished_at) - new Date(o.started_at)) / 60000 : 0;
    console.log(`\n=== заказ ${o.id} (${o.source}${o.continues_order_id ? ', продолжение ' + o.continues_order_id : ''}), водитель ${o.driver_id}`);
    console.log(`создан ${local(o.created_at)}, начало ${local(o.started_at)}, конец ${local(o.finished_at)}, в пути ${f1(tripMin)} мин`);
    console.log(`тариф «${o.tariff_name}», порог простоя ${idleKmh} км/ч, черта города: ${poly ? poly.length + ' точек' : 'нет'}`);
    console.log(`сумма сервера ${o.total}, сумма телефона ${o.app_total ?? '-'}, на проверку: ${o.needs_review ? 'да (' + (o.review_reasons ?? []).join('; ') + ')' : 'нет'}`);
    const r = o.receipt ?? {};
    console.log(`чек: посадка ${r.boarding}, путь ${r.distance}, ожидание ${r.waiting}, остановки ${r.stops}, простой ${r.idle}, доплаты ${JSON.stringify(r.surcharges ?? [])}, минимум сработал: ${r.minimumApplied ? 'да' : 'нет'}`);
    const m = o.meter ?? {};
    console.log(`таксометр в базе: всего ${f3(m.totalKm ?? 0)} км (город ${f3(m.cityKm ?? 0)}, загород ${f3(m.countryKm ?? 0)}), движение ${Math.round(m.movingS ?? 0)} с, простой ${Math.round(m.idleS ?? 0)} с, отброшено по точности ${m.droppedAccuracy ?? 0}, скачков ${m.droppedJump ?? 0}, разрывов ${m.gaps ?? 0} (${f3(m.gapKm ?? 0)} км)`);
    if (fixes.length < 2) {
      console.log(`трек: точек ${fixes.length}`);
      continue;
    }
    const dts = [];
    for (let i = 1; i < fixes.length; i++) dts.push(fixes[i].t - fixes[i - 1].t);
    const acc = fixes.map((f) => f.accuracyM ?? 0);
    const span = fixes[fixes.length - 1].t - fixes[0].t;
    console.log(`трек: точек ${fixes.length} (в базе ${stored.length}), от первой до последней ${f1(span / 60)} мин, подмена: ${fixes.filter((f) => f.mock).length}`);
    console.log(`  шаг между точками: обычно ${f1(q(dts, 0.5))} с, 95% до ${f1(q(dts, 0.95))} с, самый долгий ${f1(Math.max(...dts))} с; пауз дольше 10 с: ${dts.filter((x) => x > 10).length}, дольше 20 с: ${dts.filter((x) => x > 20).length}, дольше 60 с: ${dts.filter((x) => x > 60).length}`);
    console.log(`  точность: обычно ${f1(q(acc, 0.5))} м, 95% до ${f1(q(acc, 0.95))} м, худшая ${f1(Math.max(...acc))} м; хуже 30 м: ${acc.filter((x) => x > 30).length} точек`);
    if (o.started_at) {
      const st = new Date(o.started_at).getTime() / 1000;
      const en = new Date(o.finished_at).getTime() / 1000;
      console.log(`  первая точка через ${f1(fixes[0].t - st)} с после начала поездки, последняя за ${f1(en - fixes[fixes.length - 1].t)} с до конца`);
    }
    const dist = fixes.map((f) => haversineM(center[0], center[1], f.lat, f.lon) / 1000);
    console.log(`  от центра службы: начало ${f1(dist[0])} км, конец ${f1(dist[dist.length - 1])} км, ближе всего ${f1(Math.min(...dist))} км, дальше всего ${f1(Math.max(...dist))} км`);
    const now = measure(fixes, { idleSpeedKmh: idleKmh }, poly ? (lat, lon) => pointInPolygon(lat, lon, poly) : undefined);
    console.log(`пересчёт нынешним таксометром: в оплату ${f3(now.totalKm)} км (город ${f3(now.cityKm)}, загород ${f3(now.countryKm)}), на простое ${f3(now.idleKm ?? 0)} км, движение ${Math.round(now.movingS)} с, простой ${Math.round(now.idleS)} с`);
    const withSpeed = fixes.filter((f) => f.speed != null);
    if (withSpeed.length > fixes.length / 2) {
      // то же правило, но скорость берётся из приёмника GPS: для сверки, в расчёте не участвует
      let paid = 0;
      let idle = 0;
      let idleS = 0;
      const good = fixes.filter((f) => (f.accuracyM ?? 10) <= 30);
      for (let i = 1; i < good.length; i++) {
        const d = haversineM(good[i - 1].lat, good[i - 1].lon, good[i].lat, good[i].lon);
        const dt = good[i].t - good[i - 1].t;
        if (dt <= 0 || (d / dt) * 3.6 > 160) continue;
        const v = good[i].speed != null ? good[i].speed * 3.6 : (d / dt) * 3.6;
        if (v < idleKmh) {
          idle += d;
          if (v > 0.5) idleS += dt;
        } else paid += d;
      }
      console.log(`по скорости приёмника GPS (точек со скоростью ${withSpeed.length}): в оплату ${f3(paid / 1000)} км, на простое ${f3(idle / 1000)} км, медленное движение ${Math.round(idleS)} с`);
    }
    if (fixes.length >= 200) {
      const e = slowEpisodes(fixes, idleKmh);
      console.log(`шаги по скорости (от точки до точки): ${e.bands.join('; ')}`);
      console.log(`медленных участков (ниже ${idleKmh} км/ч подряд): ${e.episodes.length}; дольше 5 с: ` + e.episodes.filter((x) => x.dur > 5).map((x) => `${f1(x.at / 60)} мин: ${Math.round(x.dur)} с, ${f1(x.path)} м`).join(' | '));
      console.log(`если простой начинается с задержкой: ${e.delays.join('; ')}`);
    }
    for (const w of [1, 3, 5, 8]) {
      const x = replay(fixes, idleKmh, w);
      console.log(`как у Такси Мастер (скорость за ${w} с): общий путь ${f3(x.rawKm)} км, в оплату ${f3(x.paidKm)} км, на простое ${f3(x.idleKm)} км за ${Math.round(x.idleS)} с`);
    }
  }
} finally {
  await db.end();
}
