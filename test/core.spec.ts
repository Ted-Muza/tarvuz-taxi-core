import boka from '../seed/tariff_boka.json';
import {
  activeTimeSurcharges, Actor, calculate, Candidate, driverDelta, Fix, measure, Order, pointInPolygon,
  rank, State, tariffFromJson, TransitionError,
} from '../src/core';

const BOKA = tariffFromJson(boka);
const up100 = (v: number) => Math.ceil(v / 100) * 100;

describe('тариф', () => {
  it('минимальная стоимость на короткой поездке', () => {
    expect(calculate(BOKA, { cityKm: 0 }).total).toBe(5000);
  });
  it('первый километр дороже, дальше дешевле', () => {
    expect(calculate(BOKA, { cityKm: 3 }).total).toBe(5000 + 3500 + 6000);
  });
  it('округление до 100 вверх', () => {
    expect(calculate(BOKA, { cityKm: 2.83 }).total).toBe(14000);
  });
  it('две минуты ожидания бесплатно', () => {
    expect(calculate(BOKA, { cityKm: 3, waitMin: 2 }).total).toBe(14500);
    expect(calculate(BOKA, { cityKm: 3, waitMin: 5 }).total).toBe(14500 + 3 * 600);
  });
  it('остановки поминутно', () => {
    expect(calculate(BOKA, { cityKm: 3, stopMin: 4 }).total).toBe(14500 + 2400);
  });
  it('загород: своя посадка и ступени', () => {
    const expected = 6000 + (3 - 0.01) * 3500 + 2 * 3400 + 1 * 3300;
    expect(calculate(BOKA, { countryKm: 6 }).total).toBe(up100(expected));
  });
  it('доплаты суммой и процентом', () => {
    const r = calculate(BOKA, { cityKm: 3 }, [{ name: 'Багаж', amount: 2000 }, { name: '5 kishi', percent: 25 }]);
    expect(r.total).toBe(up100(14500 + 2000 + 14500 * 0.25));
    expect(r.surcharges).toContainEqual({ name: 'Багаж', amount: 2000 });
  });
});

describe('ночная надбавка', () => {
  // время Ташкента = UTC+5
  const at = (local: string) => new Date(`${local}:00+05:00`);
  const night = (local: string) => activeTimeSurcharges(BOKA, at(local));

  it('действует с 22:00 до 08:00', () => {
    expect(night('2026-12-23T21:59')).toEqual([]);
    expect(night('2026-12-23T22:00')).toEqual([{ name: 'Ночная надбавка', amount: 1000 }]);
    expect(night('2026-12-24T03:30')).toHaveLength(1);
    expect(night('2026-12-24T07:59')).toHaveLength(1);
    expect(night('2026-12-24T08:00')).toEqual([]);
    expect(night('2026-12-24T14:00')).toEqual([]);
  });
  it('прибавляет 1 000 сум к заказу', () => {
    expect(calculate(BOKA, { cityKm: 3 }, night('2026-12-23T23:10')).total).toBe(15500);
    expect(calculate(BOKA, { cityKm: 3 }, night('2026-12-23T12:00')).total).toBe(14500);
  });
  it('перестаёт действовать с 1 марта', () => {
    expect(night('2027-02-28T23:00')).toHaveLength(1);
    expect(night('2027-03-01T23:00')).toEqual([]);
  });
});

describe('таксометр', () => {
  // движение на север: 1 градус широты ~ 111.2 км
  const line = (n: number, stepM = 50, dt = 5, lat0 = 40.8, lon0 = 69.2): Fix[] =>
    Array.from({ length: n }, (_, i) => ({ t: i * dt, lat: lat0 + (i * stepM) / 111195, lon: lon0 }));

  it('прямая 2 км', () => {
    const res = measure(line(41));
    expect(res.totalKm).toBeCloseTo(2.0, 2);
    expect(res.idleS).toBe(0);
  });
  it('неточная точка отбрасывается', () => {
    const pts = line(41);
    pts[10] = { ...pts[10], lat: pts[10].lat + 0.01, accuracyM: 200 };
    const res = measure(pts);
    expect(res.droppedAccuracy).toBe(1);
    expect(res.totalKm).toBeCloseTo(2.0, 2);
  });
  it('скачок GPS отбрасывается', () => {
    const pts = line(41);
    pts[20] = { ...pts[20], lat: pts[20].lat + 0.05 };
    const res = measure(pts);
    expect(res.droppedJump).toBe(1);
    expect(res.totalKm).toBeCloseTo(2.0, 2);
  });
  it('дрожание на месте идёт в простой, а не в путь', () => {
    const base = line(11);
    const last = base[base.length - 1];
    const jitter: Fix[] = Array.from({ length: 24 }, (_, i) => ({
      t: last.t + 5 * (i + 1), lat: last.lat + (i % 2 ? 0.00002 : -0.00002), lon: last.lon,
    }));
    const res = measure([...base, ...jitter]);
    expect(res.totalKm).toBeCloseTo(0.5, 2);
    expect(res.idleS).toBeCloseTo(120, 0);
  });
  // точки вдоль меридиана: metres[i] метров от начала, шаг по времени dt секунд
  const along = (metres: number[], dt = 2, t0 = 0): Fix[] => metres.map((m, i) => ({ t: t0 + i * dt, lat: 40.8 + m / 111195, lon: 69.2 }));
  it('метры на скорости ниже порога простоя в оплату не идут, как в Такси Мастер', () => {
    // 1 км на 36 км/ч, минута ползком на 3 км/ч (50 м), ещё 1 км на 36 км/ч
    const a = line(21);
    const crawl: Fix[] = Array.from({ length: 12 }, (_, i) => ({ t: 100 + 5 * (i + 1), lat: a[20].lat + ((i + 1) * 50) / 12 / 111195, lon: 69.2 }));
    const end = crawl[crawl.length - 1];
    const b: Fix[] = Array.from({ length: 20 }, (_, i) => ({ t: end.t + 5 * (i + 1), lat: end.lat + ((i + 1) * 50) / 111195, lon: 69.2 }));
    const res = measure([...a, ...crawl, ...b]);
    expect(res.totalKm).toBeCloseTo(2.0, 3);
    expect(res.idleKm).toBeCloseTo(0.05, 3);
    expect(res.idleS).toBeCloseTo(60, 0);
    expect(res.movingS).toBeCloseTo(200, 0);
  });
  it('путь, пройденный на скорости перед остановкой, оплачивается весь', () => {
    // 21,6 км/ч, последний быстрый шаг 5 м (9 км/ч), затем метр ползком и стоянка
    const res = measure(along([0, 12, 24, 36, 41, 42, 42, 42]));
    expect(res.totalKm).toBeCloseTo(0.041, 4);
    expect(res.idleKm).toBeCloseTo(0.001, 4);
    expect(res.idleS).toBeCloseTo(6, 0);
    expect(res.movingS).toBeCloseTo(8, 0);
  });
  it('скачки GPS на стоянке в путь не идут, а отъезд считается от места стоянки', () => {
    // стоим, GPS прыгает на 6 м и обратно (по шагу это «10 км/ч»), потом машина уезжает
    const res = measure(along([0, 0, 0, 6, 0, 0, 5, 15, 30, 45]));
    expect(res.totalKm).toBeCloseTo(0.045, 4);
    expect(res.idleS).toBeCloseTo(10, 0);
    expect(res.movingS).toBeCloseTo(8, 0);
  });
  it('при точной навигации короткий рывок в пробке идёт в оплату, при плохой точности нет', () => {
    // стоим, рывок на 3,5 м за 2 с (6,3 км/ч), снова стоим
    const pts = along([0, 0, 3.5, 3.5, 3.5]);
    expect(measure(pts.map((f) => ({ ...f, accuracyM: 1.6 }))).totalKm).toBeCloseTo(0.0035, 4);
    expect(measure(pts.map((f) => ({ ...f, accuracyM: 12 }))).totalKm).toBe(0);
    expect(measure(pts).totalKm).toBe(0); // точность неизвестна: считается плохой
  });
  it('время поездки делится на движение и простой без остатка', () => {
    const pts = along([0, 0, 3, 9, 20, 35, 50, 60, 66, 69, 70, 70, 70, 74, 85, 100]);
    const res = measure(pts);
    expect(res.movingS + res.idleS).toBeCloseTo(pts[pts.length - 1].t - pts[0].t, 6);
    expect(res.totalKm + res.idleKm).toBeCloseTo(0.1, 3);
  });
  it('город и загород делятся по границе', () => {
    const square: [number, number][] = [[40.8, 69.19], [40.81, 69.19], [40.81, 69.21], [40.8, 69.21]];
    const res = measure(line(41), {}, (la, lo) => pointInPolygon(la, lo, square));
    expect(res.totalKm).toBeCloseTo(2.0, 2);
    expect(Math.abs(res.cityKm - 1.11)).toBeLessThan(0.06);
    expect(Math.abs(res.countryKm - 0.89)).toBeLessThan(0.06);
  });
  it('разрыв GPS досчитывается и помечается', () => {
    const res = measure([...line(21), { t: 400, lat: 40.8 + 3000 / 111195, lon: 69.2 }]);
    expect(res.gaps).toBe(1);
    expect(res.totalKm).toBeCloseTo(3.0, 1);
    expect(res.needsReview).toBe(true);
  });
  it('подмена координат помечает заказ', () => {
    const pts = line(5);
    pts[2] = { ...pts[2], mock: true };
    expect(measure(pts).needsReview).toBe(true);
  });
});

describe('черта города Бука из стартового тарифа', () => {
  const tariff = tariffFromJson(boka);
  const poly = tariff.cityPolygon as [number, number][];
  const inCity = (la: number, lo: number) => pointInPolygon(la, lo, poly);
  it('перенесена из Такси Мастер: 48 точек вокруг города', () => {
    expect(poly).toHaveLength(48);
    for (const [la, lo] of poly) {
      expect(la).toBeGreaterThan(40.79);
      expect(la).toBeLessThan(40.835);
      expect(lo).toBeGreaterThan(69.175);
      expect(lo).toBeLessThan(69.23);
    }
  });
  it('центр города внутри, соседние сёла и трасса снаружи', () => {
    expect(inCity(40.8087, 69.1988)).toBe(true); // центр службы
    expect(inCity(40.814272, 69.201305)).toBe(true); // центр Буки на карте
    expect(inCity(40.8335, 69.185)).toBe(false); // Яхшибайтепа, севернее черты
    expect(inCity(40.8085, 69.245)).toBe(false); // Ачамайли, восточнее
    expect(inCity(40.787, 69.21)).toBe(false); // Джагалбайлы, южнее
    expect(inCity(40.812, 69.165)).toBe(false); // Кульдаштепа, западнее
  });
  it('поездка целиком за чертой считается по загородному тарифу, как у Такси Мастер 25.12.2026', () => {
    // 51,98 км за городом: Такси Мастер насчитал 178 307,55 до округления и 178 400 к оплате
    const r = calculate({ ...tariff, timeSurcharges: [] }, { segments: [{ zone: 'country', km: 51.9826 }] });
    expect(r.boarding).toBe(6000);
    expect(Math.abs(r.boarding + r.distance - 178307.55)).toBeLessThan(1);
    expect(r.total).toBe(178400);
  });
  it('таксометр делит путь по этой черте: из центра на север 5 км', () => {
    const pts: Fix[] = Array.from({ length: 101 }, (_, i) => ({ t: i * 5, lat: 40.812 + (i * 50) / 111195, lon: 69.2 }));
    const res = measure(pts, {}, inCity);
    expect(res.totalKm).toBeCloseTo(5.0, 2);
    expect(res.cityKm).toBeGreaterThan(1.5);
    expect(res.countryKm).toBeGreaterThan(2.5);
    expect(res.segments.map((x) => x.zone)).toEqual(['city', 'country']);
  });
});

describe('заказ', () => {
  it('обычный путь до выполнения', () => {
    const o = new Order(1);
    o.move(State.SEARCHING, Actor.OPERATOR, 0);
    o.move(State.OFFERED, Actor.SYSTEM, 1, { driverId: 7 });
    o.move(State.ASSIGNED, Actor.DRIVER, 2);
    o.move(State.ARRIVED, Actor.DRIVER, 3);
    o.move(State.IN_TRIP, Actor.DRIVER, 4);
    o.move(State.PAYMENT, Actor.DRIVER, 5);
    o.move(State.DONE, Actor.SYSTEM, 6);
    expect(o.state).toBe(State.DONE);
    expect(o.driverId).toBe(7);
    expect(o.events).toHaveLength(7);
  });
  it('отказ водителя возвращает в поиск и запоминается', () => {
    const o = new Order(2);
    o.move(State.SEARCHING, Actor.SYSTEM, 0);
    o.move(State.OFFERED, Actor.SYSTEM, 1, { driverId: 7 });
    o.move(State.SEARCHING, Actor.DRIVER, 2, { reason: 'отказ' });
    expect(o.driverId).toBeUndefined();
    expect([...o.refusedBy]).toEqual([7]);
  });
  it('отмена требует причину и права', () => {
    const o = new Order(3);
    o.move(State.SEARCHING, Actor.SYSTEM, 0);
    expect(() => o.move(State.CANCELLED, Actor.CLIENT, 1)).toThrow(TransitionError);
    o.move(State.OFFERED, Actor.SYSTEM, 1, { driverId: 7 });
    o.move(State.ASSIGNED, Actor.DRIVER, 2);
    o.move(State.ARRIVED, Actor.DRIVER, 3);
    o.move(State.IN_TRIP, Actor.DRIVER, 4);
    expect(() => o.move(State.CANCELLED, Actor.CLIENT, 5, { reason: 'передумал' })).toThrow(TransitionError);
    o.move(State.CANCELLED, Actor.OPERATOR, 6, { reason: 'ДТП' });
    expect(() => o.move(State.SEARCHING, Actor.OPERATOR, 7)).toThrow(TransitionError);
  });
  it('клиент не вышел; заказ с бордюра', () => {
    const o = new Order(4);
    o.move(State.SEARCHING, Actor.SYSTEM, 0);
    o.move(State.ASSIGNED, Actor.OPERATOR, 1, { driverId: 3 });
    o.move(State.ARRIVED, Actor.DRIVER, 2);
    o.move(State.NO_SHOW, Actor.DRIVER, 3);
    expect(o.state).toBe(State.NO_SHOW);
    const s = new Order(5);
    s.move(State.IN_TRIP, Actor.DRIVER, 0, { driverId: 9 });
    expect(s.driverId).toBe(9);
  });
  it('запрещённый прыжок', () => {
    expect(() => new Order(6).move(State.DONE, Actor.OPERATOR, 0)).toThrow(TransitionError);
  });
});

describe('подбор водителя', () => {
  const P: [number, number] = [40.8, 69.2];
  const c = (driverId: number, dm: number, extra: Partial<Candidate> = {}): Candidate => ({
    driverId, lat: P[0] + dm / 111195, lon: P[1], groupId: 1, ...extra,
  });
  const ids = (r: { candidate: Candidate }[]) => r.map((x) => x.candidate.driverId);

  it('ближайший первым, лишние отсеяны', () => {
    const cands = [c(1, 900), c(2, 300), c(3, 100, { busy: true }), c(4, 50, { groupId: 2 }),
      c(5, 200, { online: false }), c(6, 150, { onBreak: true })];
    expect(ids(rank(P, 1, cands))).toEqual([2, 1]);
  });
  it('приоритет даёт фору 200 м', () => {
    expect(ids(rank(P, 1, [c(1, 300), c(2, 450, { priority: 2 })]))).toEqual([2, 1]);
  });
  it('обязательный атрибут, исключённые и радиус', () => {
    const cands = [c(1, 300), c(2, 500, { attributes: ['Кондиционер'] }), c(3, 9000, { attributes: ['Кондиционер'] })];
    expect(ids(rank(P, 1, cands, { required: ['Кондиционер'] }))).toEqual([2]);
    expect(ids(rank(P, 1, cands, { excluded: [1] }))).toEqual([2]);
  });
});

describe('расчёты с водителем', () => {
  it('комиссия 10%', () => {
    expect(driverDelta({ name: 'Комфорт', percent: 10 }, 14000)).toBe(-1400);
    expect(driverDelta({ name: 'Комфорт', percent: 10 }, 14000, true)).toBe(14000 - 1400);
  });
  it('призовой заказ начисляется', () => {
    expect(driverDelta({ name: 'prizavoy', fixed: 5000, credit: true }, 14000)).toBe(5000);
  });
});

/**
 * Сверка с настоящими чеками Такси Мастер за 22.12.2026 (тариф «Бўка»).
 * Километры в чеке показаны с двумя знаками, поэтому допуск до 40 сум до округления.
 * Порядок зон в смешанных поездках в чеке не указан: он подобран по сумме.
 */
describe('сверка с чеками Такси Мастер', () => {
  const boka = tariffFromJson(require('../seed/tariff_boka.json'));
  const noNight = { ...boka, timeSurcharges: [] };
  const cases: { id: number; segments: { zone: 'city' | 'country'; km: number }[]; stopS?: number; extra?: number; distance: number; total: number; paid: number }[] = [
    { id: 231148, segments: [{ zone: 'city', km: 3.8 }], stopS: 59, distance: 16883.36, total: 17473.36, paid: 17500 },
    { id: 231142, segments: [{ zone: 'city', km: 3.24 }], extra: 1000, distance: 15205.97, total: 16205.97, paid: 16300 },
    { id: 231174, segments: [{ zone: 'city', km: 6.42 }], stopS: 19, distance: 24764.29, total: 24954.29, paid: 25000 },
    { id: 231116, segments: [{ zone: 'city', km: 1.71 }, { zone: 'country', km: 2.05 }], extra: 1000, distance: 18704.13, total: 19704.13, paid: 19800 },
    { id: 231141, segments: [{ zone: 'country', km: 0.59 }, { zone: 'city', km: 6.14 }], stopS: 144, extra: 1000, distance: 26657.77, total: 29097.77, paid: 29100 },
    { id: 231172, segments: [{ zone: 'country', km: 1.46 }, { zone: 'city', km: 3.88 }], stopS: 67, extra: 1000, distance: 22709.33, total: 24379.33, paid: 24400 },
  ];
  it.each(cases)('чек №$id', (c) => {
    const r = calculate(noNight, { segments: c.segments, stopMin: (c.stopS ?? 0) / 60 }, c.extra ? [{ name: 'shaxar 2000', amount: c.extra }] : []);
    expect(Math.abs(r.boarding + r.distance - c.distance)).toBeLessThan(40);
    expect(Math.abs(r.total - c.paid)).toBeLessThanOrEqual(100);
  });
});
