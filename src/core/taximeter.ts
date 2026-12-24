/**
 * Таксометр: превращает точки GPS в километры и минуты.
 * Сервер пересчитывает записанный трек этим же алгоритмом и сверяет сумму.
 */
const EARTH_M = 6_371_008.8;

export interface Fix {
  /** время, секунды (unix) */
  t: number;
  lat: number;
  lon: number;
  accuracyM?: number;
  /** телефон сообщил о подмене координат */
  mock?: boolean;
}

export interface MeterConfig {
  maxAccuracyM: number;
  maxSpeedKmh: number;
  minMoveM: number;
  idleSpeedKmh: number;
  gapS: number;
}

export const DEFAULT_METER: MeterConfig = {
  maxAccuracyM: 30, // точки хуже отбрасываются
  maxSpeedKmh: 160, // скачок быстрее считается ошибкой GPS
  minMoveM: 8, // меньше этого считается дрожанием на месте
  idleSpeedKmh: 5, // ниже этой скорости идёт простой
  gapS: 20, // разрыв GPS дольше этого помечается
};

export interface MeterResult {
  cityKm: number;
  countryKm: number;
  /** участки по зонам в порядке проезда: нужны для расчёта смешанных поездок */
  segments: { zone: 'city' | 'country'; km: number }[];
  totalKm: number;
  movingS: number;
  idleS: number;
  droppedAccuracy: number;
  droppedJump: number;
  gaps: number;
  /** километры, досчитанные через разрывы по прямой */
  gapKm: number;
  mockDetected: boolean;
  /** заказ уходит оператору на проверку */
  needsReview: boolean;
}

const rad = (d: number) => (d * Math.PI) / 180;

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = rad(lat1);
  const p2 = rad(lat2);
  const dp = p2 - p1;
  const dl = rad(lon2 - lon1);
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.sqrt(a));
}

/** polygon — список [lat, lon]; используется для границы города. */
export function pointInPolygon(lat: number, lon: number, polygon: [number, number][]): boolean {
  let inside = false;
  for (let i = 0; i < polygon.length; i++) {
    const [la1, lo1] = polygon[i];
    const [la2, lo2] = polygon[(i + 1) % polygon.length];
    if (lo1 > lon !== lo2 > lon) {
      const cross = la1 + ((lon - lo1) * (la2 - la1)) / (lo2 - lo1);
      if (lat < cross) inside = !inside;
    }
  }
  return inside;
}

/**
 * Делит линию маршрута на участки по зонам в порядке проезда: нужна для примерной стоимости до поездки.
 * Зона участка определяется по его середине. line — точки [широта, долгота].
 */
export function segmentsOfLine(line: [number, number][], inCity: (lat: number, lon: number) => boolean): { zone: 'city' | 'country'; km: number }[] {
  const out: { zone: 'city' | 'country'; km: number }[] = [];
  for (let i = 1; i < line.length; i++) {
    const [la1, lo1] = line[i - 1];
    const [la2, lo2] = line[i];
    const km = haversineM(la1, lo1, la2, lo2) / 1000;
    if (!(km > 0)) continue;
    const zone = inCity((la1 + la2) / 2, (lo1 + lo2) / 2) ? 'city' : 'country';
    const last = out[out.length - 1];
    if (last && last.zone === zone) last.km += km;
    else out.push({ zone, km });
  }
  return out;
}

export function measure(
  fixes: Fix[],
  config: Partial<MeterConfig> = {},
  inCity?: (lat: number, lon: number) => boolean,
): MeterResult {
  const cfg = { ...DEFAULT_METER, ...config };
  const res = {
    cityKm: 0, countryKm: 0, segments: [] as { zone: 'city' | 'country'; km: number }[], movingS: 0, idleS: 0,
    droppedAccuracy: 0, droppedJump: 0, gaps: 0, gapKm: 0, mockDetected: false,
  };
  let anchor: Fix | null = null; // последняя принятая точка, от которой меряем путь
  let lastT = 0;
  for (const f of [...fixes].sort((a, b) => a.t - b.t)) {
    if (f.mock) res.mockDetected = true;
    if ((f.accuracyM ?? 10) > cfg.maxAccuracyM) {
      res.droppedAccuracy++;
      continue;
    }
    if (!anchor) {
      anchor = f;
      lastT = f.t;
      continue;
    }
    const dt = f.t - lastT;
    if (dt <= 0) continue;
    const dist = haversineM(anchor.lat, anchor.lon, f.lat, f.lon);
    const dtAnchor = f.t - anchor.t;
    const speed = dtAnchor > 0 ? (dist / dtAnchor) * 3.6 : 0;
    if (speed > cfg.maxSpeedKmh) {
      res.droppedJump++;
      continue;
    }
    if (dist < cfg.minMoveM) {
      // стоим на месте: время идёт в простой, путь не прибавляется
      res.idleS += dt;
      lastT = f.t;
      continue;
    }
    const km = dist / 1000;
    const zone = (inCity ? inCity(f.lat, f.lon) : true) ? 'city' : 'country';
    if (zone === 'city') res.cityKm += km;
    else res.countryKm += km;
    const last = res.segments[res.segments.length - 1];
    if (last && last.zone === zone) last.km += km;
    else res.segments.push({ zone, km });
    if (dtAnchor > cfg.gapS && dt > cfg.gapS) {
      res.gaps++;
      res.gapKm += km;
    }
    if (speed < cfg.idleSpeedKmh) res.idleS += dt;
    else res.movingS += dt;
    anchor = f;
    lastT = f.t;
  }
  const totalKm = res.cityKm + res.countryKm;
  return {
    ...res,
    totalKm,
    needsReview: res.mockDetected || (totalKm > 0 && res.gapKm / totalKm > 0.15),
  };
}
