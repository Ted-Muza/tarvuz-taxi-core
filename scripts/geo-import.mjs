// Свои геоданные: читает файл OpenStreetMap (osm.pbf) и складывает в таблицу geo_objects улицы, дома, места и населённые пункты.
// Запуск внутри контейнера api: node geo-import.mjs /mapdata/uzbekistan.osm.pbf
// Область задаётся GEO_BBOX="южная широта,западная долгота,северная широта,восточная долгота" (по умолчанию Ташкент и Ташкентская область).
import { createOSMStream } from 'osm-pbf-parser-node';
import pg from 'pg';

const file = process.argv[2] || '/mapdata/uzbekistan.osm.pbf';
const BOX = (process.env.GEO_BBOX || '40.2,68.4,41.9,70.9').split(',').map(Number);
const inBox = (lat, lon) => lat >= BOX[0] && lat <= BOX[2] && lon >= BOX[1] && lon <= BOX[3];
const PLACES = ['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood', 'quarter', 'isolated_dwelling'];
const NOT_STREET = ['footway', 'path', 'steps', 'cycleway', 'service', 'track', 'pedestrian', 'bus_stop', 'platform', 'construction', 'proposed', 'corridor', 'bridleway'];
const opts = { withTags: { node: true, way: true, relation: false }, withInfo: false };

/** Что это за объект по его тегам, или null, если он нам не нужен. */
export function classify(t) {
  if (!t) return null;
  const name = t.name || t['name:uz'] || t['name:ru'];
  const alt = [...new Set([t['name:uz'], t['name:ru'], t['name:en'], t.old_name, t.alt_name, t.short_name].filter((x) => x && x !== name))].join('; ') || null;
  if (name && PLACES.includes(t.place)) return { kind: 'place', name, alt, town: ['city', 'town', 'village'].includes(t.place) };
  if (name && t.highway && !NOT_STREET.includes(t.highway)) return { kind: 'street', name, alt };
  if (name && (t.amenity || t.shop || t.office || t.tourism || t.leisure || t.healthcare || t.railway === 'station' || t.public_transport || t.highway === 'bus_stop' || t.building || t.religion || t.craft || t.man_made))
    return { kind: 'poi', name, alt };
  if (t['addr:housenumber'] && t['addr:street']) return { kind: 'house', name: `${t['addr:street']}, ${t['addr:housenumber']}`, alt: null };
  return null;
}

/** Приводит текст к виду для поиска: нижний регистр, одинаковые апострофы, ё как е. То же делает сервер с запросом оператора. */
export const norm = (s) => String(s ?? '').toLowerCase().replace(/[‘’ʻʼ`´]/g, "'").replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

async function main() {
  const t0 = Date.now();
  const objects = []; // {kind, name, alt, lat, lon, town?}
  const pending = []; // объекты из линий и контуров: координаты берутся у одной из их точек
  const need = new Map(); // id точки -> номера в pending
  let nodes = 0, ways = 0;
  for await (const it of createOSMStream(file, opts)) {
    if (it.type === 'node') {
      nodes++;
      if (!it.tags || !inBox(it.lat, it.lon)) continue;
      const c = classify(it.tags);
      if (c) objects.push({ ...c, lat: it.lat, lon: it.lon });
    } else if (it.type === 'way') {
      ways++;
      const c = classify(it.tags);
      if (!c || !it.refs?.length) continue;
      const ref = it.refs[c.kind === 'street' ? Math.floor(it.refs.length / 2) : 0]; // у улицы середина, у здания угол
      const i = pending.push(c) - 1;
      const list = need.get(ref);
      if (list) list.push(i); else need.set(ref, [i]);
    }
  }
  console.log(`первый проход: точек ${nodes}, линий ${ways}, объектов из точек ${objects.length}, ждут координат ${pending.length}, ${Math.round((Date.now() - t0) / 1000)} с`);
  for await (const it of createOSMStream(file, { withTags: false, withInfo: false })) {
    if (it.type === 'way' || it.type === 'relation') break; // точки в файле идут первыми
    if (it.type !== 'node') continue;
    const list = need.get(it.id);
    if (!list || !inBox(it.lat, it.lon)) continue;
    for (const i of list) objects.push({ ...pending[i], lat: it.lat, lon: it.lon });
  }
  // одна улица состоит из многих отрезков: оставляем по одной записи на название в клетке примерно 2 на 2 км
  const seen = new Set();
  const out = [];
  for (const o of objects) {
    const key = o.kind === 'street' ? `s|${o.name}|${Math.round(o.lat * 50)}|${Math.round(o.lon * 40)}` : `${o.kind}|${o.name}|${o.lat.toFixed(4)}|${o.lon.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(o);
  }
  // ближайший город или село (до 8 км): чтобы отличать одноимённые улицы в разных местах
  const towns = out.filter((o) => o.kind === 'place' && o.town);
  const grid = new Map();
  for (const t of towns) {
    const k = `${Math.floor(t.lat * 10)}|${Math.floor(t.lon * 10)}`;
    if (grid.has(k)) grid.get(k).push(t); else grid.set(k, [t]);
  }
  const dist2 = (a, b) => (a.lat - b.lat) ** 2 + ((a.lon - b.lon) * 0.76) ** 2;
  for (const o of out) {
    if (o.kind === 'place' && o.town) continue;
    let best = null, bd = 0.072 ** 2; // около 8 км
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      for (const t of grid.get(`${Math.floor(o.lat * 10) + dy}|${Math.floor(o.lon * 10) + dx}`) ?? []) {
        const d = dist2(o, t);
        if (d < bd) { bd = d; best = t; }
      }
    }
    o.city = best ? best.name : null;
  }
  const count = {};
  for (const o of out) count[o.kind] = (count[o.kind] ?? 0) + 1;
  console.log(`второй проход: всего объектов ${out.length}`, count, `${Math.round((Date.now() - t0) / 1000)} с`);
  if (process.env.GEO_DRY === '1') { console.log(out.slice(0, 5)); return; }
  if (out.length < 50 && process.env.GEO_FORCE !== '1') throw new Error('объектов слишком мало: файл не тот или область пуста, таблица не тронута');

  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query('DELETE FROM geo_objects');
    for (let i = 0; i < out.length; i += 2000) {
      const part = out.slice(i, i + 2000);
      await db.query(
        'INSERT INTO geo_objects (kind, name, alt, city, lat, lon, search) SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::float8[], $6::float8[], $7::text[])',
        [part.map((o) => o.kind), part.map((o) => String(o.name).slice(0, 200)), part.map((o) => (o.alt ? String(o.alt).slice(0, 300) : null)), part.map((o) => o.city ?? null), part.map((o) => o.lat), part.map((o) => o.lon), part.map((o) => norm(`${o.name} ${o.alt ?? ''}`).slice(0, 500))],
      );
    }
    await db.query('COMMIT');
    await db.query('ANALYZE geo_objects');
    console.log(`ГОТОВО: в таблице geo_objects ${out.length} объектов, ${Math.round((Date.now() - t0) / 1000)} с`);
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await db.end();
  }
}

if (process.argv[1] && process.argv[1].endsWith('geo-import.mjs')) main().catch((e) => { console.error('ошибка загрузки геоданных:', e.message ?? e); process.exit(1); });
