/**
 * Расчёт стоимости поездки.
 * Параметры повторяют действующие тарифы службы: посадка, минимальная стоимость,
 * ступенчатая цена километра (до пяти порогов), отдельные цены по городу и за городом,
 * ожидание, остановки, простой, доплаты суммой или процентом, округление.
 */
export interface KmStep {
  /** порог расстояния от начала поездки в этой зоне, км */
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
}

/** Доплата (атрибут заказа): фиксированная сумма и/или процент от суммы. */
export interface Surcharge {
  name: string;
  amount?: number;
  percent?: number;
}

/** Показания таксометра по завершении поездки. */
export interface TripMeter {
  cityKm?: number;
  countryKm?: number;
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

export function distanceCost(zone: ZoneRate, km: number): number {
  const included = zone.includedKm ?? 0;
  if (km <= included) return 0;
  let cost = 0;
  let start = included;
  const steps = [...(zone.steps ?? [])].sort((a, b) => a.upToKm - b.upToKm);
  for (const step of steps) {
    if (step.upToKm <= start) continue;
    const end = Math.min(km, step.upToKm);
    if (end > start) {
      cost += (end - start) * step.price;
      start = end;
    }
    if (start >= km) return cost;
  }
  if (km > start) cost += (km - start) * zone.priceAfter;
  return cost;
}

export function roundMoney(value: number, step = 100, up = true): number {
  const v = Math.round(value * 10000) / 10000;
  if (step <= 1) return up ? Math.ceil(v - 1e-9) : Math.round(v);
  const q = v / step;
  return (up ? Math.ceil(q - 1e-9) : Math.round(q)) * step;
}

/** Поездка, задевшая загород, берёт посадку и минимум загородной зоны. */
export function calculate(tariff: Tariff, trip: TripMeter, surcharges: Surcharge[] = []): Receipt {
  const cityKm = trip.cityKm ?? 0;
  const countryKm = trip.countryKm ?? 0;
  const outOfTown = countryKm > 0;
  const base = outOfTown ? tariff.country : tariff.city;

  let distance = distanceCost(tariff.city, cityKm);
  if (outOfTown) distance += distanceCost(tariff.country, countryKm);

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
  };
}
