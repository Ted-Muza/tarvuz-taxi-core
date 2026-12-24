/**
 * Расчёт стоимости поездки.
 * Параметры повторяют действующие тарифы службы: посадка, минимальная стоимость,
 * ступенчатая цена километра (до пяти порогов), отдельные цены по городу и за городом,
 * ожидание, остановки, простой, доплаты суммой или процентом, округление.
 */
export interface KmStep {
  /** порог расстояния от начала поездки (общего, по всем зонам), км */
  upToKm: number;
  price: number;
}

export interface ZoneRate {
  minCost: number;
  boarding: number;
  includedKm?: number;
  steps?: KmStep[];
  priceAfter: number;
}

export interface Tariff {
  name: string;
  city: ZoneRate;
  country: ZoneRate;
  /** граница города: точки [широта, долгота]. Внутри действует городская зона, снаружи загородная. Без границы всё считается городом. */
  cityPolygon?: [number, number][];
  /** бесплатное ожидание клиента, мин */
  freeWaitMin?: number;
  waitPriceMin?: number;
  /** ожидание входит в минимальную стоимость */
  waitInMinimum?: boolean;
  stopPriceMin?: number;
  idlePriceMin?: number;
  idleSpeedKmh?: number;
  roundTo?: number;
  roundUp?: boolean;
  currency?: string;
  /** надбавки по времени суток, например ночная */
  timeSurcharges?: TimeSurcharge[];
}

/**
 * Надбавка по времени суток: фиксированная сумма к заказу, созданному в окне [from, to).
 * Окно может переходить через полночь (22:00–08:00). Время и даты местные.
 */
export interface TimeSurcharge {
  name: string;
  /** 'HH:MM', включительно */
  from: string;
  /** 'HH:MM', не включая */
  to: string;
  amount: number;
  /** 'YYYY-MM-DD', с этой даты включительно */
  validFrom?: string;
  /** 'YYYY-MM-DD', до этой даты, не включая её */
  validUntil?: string;
}

/** Доплата (атрибут заказа): фиксированная сумма и/или процент от суммы. */
export interface Surcharge {
  name: string;
  amount?: number;
  percent?: number;
}

/** Участок поездки в одной зоне. */
export interface TripSegment {
  zone: 'city' | 'country';
  km: number;
}

/** Показания таксометра по завершении поездки. */
export interface TripMeter {
  cityKm?: number;
  countryKm?: number;
  /**
   * Участки в порядке проезда. Нужны для смешанных поездок: цена километра зависит от того,
   * сколько уже проехано с начала поездки. Если не заданы, считается, что город был первым.
   */
  segments?: TripSegment[];
  waitMin?: number;
  stopMin?: number;
  idleMin?: number;
}

export interface Receipt {
  boarding: number;
  distance: number;
  waiting: number;
  stops: number;
  idle: number;
  surcharges: { name: string; amount: number }[];
  minimumApplied: boolean;
  total: number;
}

const rateAt = (zone: ZoneRate, km: number): { price: number; until: number } => {
  const steps = [...(zone.steps ?? [])].sort((x, y) => x.upToKm - y.upToKm);
  for (const step of steps) if (km < step.upToKm - 1e-9) return { price: step.price, until: step.upToKm };
  return { price: zone.priceAfter, until: Infinity };
};

/**
 * Стоимость расстояния по участкам. Пороги ступеней отсчитываются от начала всей поездки,
 * а цена берётся из таблицы той зоны, где машина едет сейчас. Так считает Такси Мастер:
 * проверено на чеках смешанных поездок за 22.12.2026.
 */
export function segmentsCost(tariff: Tariff, segments: TripSegment[]): number {
  const list = segments.filter((x) => x.km > 0);
  if (!list.length) return 0;
  let pos = 0;
  let cost = 0;
  let free = tariff[list[0].zone].includedKm ?? 0; // бесплатные метры в начале поездки
  for (const seg of list) {
    const zone = tariff[seg.zone];
    const end = pos + seg.km;
    while (pos < end - 1e-12) {
      if (free > 0) {
        const skip = Math.min(free, end - pos);
        free -= skip;
        pos += skip;
        continue;
      }
      const { price, until } = rateAt(zone, pos);
      const next = Math.min(end, until);
      cost += (next - pos) * price;
      pos = next;
    }
  }
  return cost;
}

/** Стоимость расстояния для поездки в одной зоне. */
export function distanceCost(zone: ZoneRate, km: number): number {
  const t = { city: zone, country: zone } as Tariff;
  return segmentsCost(t, [{ zone: 'city', km }]);
}

export function roundMoney(value: number, step = 100, up = true): number {
  const v = Math.round(value * 10000) / 10000;
  if (step <= 1) return up ? Math.ceil(v - 1e-9) : Math.round(v);
  const q = v / step;
  return (up ? Math.ceil(q - 1e-9) : Math.round(q)) * step;
}

/** Поездка, задевшая загород, берёт посадку и минимум загородной зоны. */
export function calculate(tariff: Tariff, trip: TripMeter, surcharges: Surcharge[] = []): Receipt {
  const segments: TripSegment[] = trip.segments ?? [
    { zone: 'city', km: trip.cityKm ?? 0 },
    { zone: 'country', km: trip.countryKm ?? 0 },
  ];
  const outOfTown = segments.some((x) => x.zone === 'country' && x.km > 0);
  const base = outOfTown ? tariff.country : tariff.city;
  const distance = segmentsCost(tariff, segments);

  const paidWait = Math.max(0, (trip.waitMin ?? 0) - (tariff.freeWaitMin ?? 0));
  const waiting = paidWait * (tariff.waitPriceMin ?? 0);
  const stops = (trip.stopMin ?? 0) * (tariff.stopPriceMin ?? 0);
  const idle = (trip.idleMin ?? 0) * (tariff.idlePriceMin ?? 0);
  const waitInMinimum = tariff.waitInMinimum ?? true;

  let core = base.boarding + distance + stops + idle;
  if (waitInMinimum) core += waiting;
  const minimumApplied = core < base.minCost;
  let subtotal = Math.max(core, base.minCost);
  if (!waitInMinimum) subtotal += waiting;

  const lines: { name: string; amount: number }[] = [];
  let extra = 0;
  for (const s of surcharges) {
    const value = (s.amount ?? 0) + (subtotal * (s.percent ?? 0)) / 100;
    extra += value;
    lines.push({ name: s.name, amount: Math.round(value) });
  }

  return {
    boarding: base.boarding,
    distance: Math.round(distance),
    waiting: Math.round(waiting),
    stops: Math.round(stops),
    idle: Math.round(idle),
    surcharges: lines,
    minimumApplied,
    total: roundMoney(subtotal + extra, tariff.roundTo ?? 100, tariff.roundUp ?? true),
  };
}

/**
 * Продолжение поездки: водитель по ошибке закрыл заказ и везёт того же клиента дальше.
 * Посадка и минимальная стоимость второй раз не берутся, а цена километра продолжается с того места,
 * где закончился закрытый заказ (prevSegments), как если бы поездку не прерывали.
 * Из доплат повторяются только процентные (например «5 kishi +25%»): суммы уже взяты в первом заказе.
 */
export function calculateContinuation(tariff: Tariff, prevSegments: TripSegment[], trip: TripMeter, surcharges: Surcharge[] = []): Receipt {
  const now: TripSegment[] = trip.segments ?? [
    { zone: 'city', km: trip.cityKm ?? 0 },
    { zone: 'country', km: trip.countryKm ?? 0 },
  ];
  const distance = Math.max(0, segmentsCost(tariff, [...prevSegments, ...now]) - segmentsCost(tariff, prevSegments));
  const stops = (trip.stopMin ?? 0) * (tariff.stopPriceMin ?? 0);
  const idle = (trip.idleMin ?? 0) * (tariff.idlePriceMin ?? 0);
  const subtotal = distance + stops + idle;
  const lines: { name: string; amount: number }[] = [];
  let extra = 0;
  for (const s of surcharges) {
    if (!s.percent) continue;
    const value = (subtotal * s.percent) / 100;
    extra += value;
    lines.push({ name: s.name, amount: Math.round(value) });
  }
  return {
    boarding: 0,
    distance: Math.round(distance),
    waiting: 0,
    stops: Math.round(stops),
    idle: Math.round(idle),
    surcharges: lines,
    minimumApplied: false,
    total: subtotal + extra > 0 ? roundMoney(subtotal + extra, tariff.roundTo ?? 100, tariff.roundUp ?? true) : 0,
  };
}

const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m || 0);
};

/**
 * Какие надбавки по времени действуют для заказа, созданного в момент `at`.
 * `utcOffsetMin` — смещение местного времени от UTC в минутах (Ташкент: +300, без перевода часов).
 */
export function activeTimeSurcharges(tariff: Tariff, at: Date, utcOffsetMin = 300): Surcharge[] {
  const local = new Date(at.getTime() + utcOffsetMin * 60_000);
  const day = local.toISOString().slice(0, 10);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const out: Surcharge[] = [];
  for (const r of tariff.timeSurcharges ?? []) {
    if (r.validFrom && day < r.validFrom) continue;
    if (r.validUntil && day >= r.validUntil) continue;
    const from = minutesOf(r.from);
    const to = minutesOf(r.to);
    const inside = from <= to ? minute >= from && minute < to : minute >= from || minute < to;
    if (inside) out.push({ name: r.name, amount: r.amount });
  }
  return out;
}

/** Тариф в том виде, в каком он хранится в базе (seed/tariff_boka.json). */
export function tariffFromJson(d: any): Tariff {
  const zone = (z: any): ZoneRate => ({
    minCost: z.min_cost,
    boarding: z.boarding,
    includedKm: z.included_km ?? 0,
    steps: (z.steps ?? []).map((s: any) => ({ upToKm: s.up_to_km, price: s.price })),
    priceAfter: z.price_after,
  });
  return {
    name: d.name,
    city: zone(d.city),
    country: zone(d.country),
    freeWaitMin: d.free_wait_min,
    waitPriceMin: d.wait_price_min,
    waitInMinimum: d.wait_in_minimum,
    stopPriceMin: d.stop_price_min,
    idlePriceMin: d.idle_price_min,
    idleSpeedKmh: d.idle_speed_kmh,
    roundTo: d.round_to,
    roundUp: d.round_up,
    currency: d.currency,
    cityPolygon: Array.isArray(d.city_polygon) && d.city_polygon.length >= 3 ? d.city_polygon.map((p: any) => [Number(p[0]), Number(p[1])] as [number, number]) : undefined,
    timeSurcharges: (d.time_surcharges ?? []).map((r: any) => ({
      name: r.name,
      from: r.from,
      to: r.to,
      amount: r.amount,
      validFrom: r.valid_from,
      validUntil: r.valid_until,
    })),
  };
}
