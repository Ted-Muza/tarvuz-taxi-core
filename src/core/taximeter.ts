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
  /** скорость по данным приёмника GPS, м/с: пишется в трек для разбора поездок, в расчёте пока не участвует */
  speed?: number;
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
  minMoveM: 8, // при плохой точности после остановки движением считается только отъезд дальше этого: иначе это дрожание GPS
  idleSpeedKmh: 5, // ниже этой скорости идёт простой: время считается, метры в оплату не идут
  gapS: 20, // разрыв GPS дольше этого помечается
};

export interface MeterResult {
  cityKm: number;
  countryKm: number;
  /** участки по зонам в порядке проезда: нужны для расчёта смешанных поездок */
  segments: { zone: 'city' | 'country'; km: number }[];
  /** оплачиваемый путь: город плюс загород */
  totalKm: number;
  /** путь на скорости ниже порога простоя: в оплату не идёт, как в Такси Мастер */
  idleKm: number;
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

/**
 * Километры и минуты по точкам GPS.
 *
 * Правило простоя повторяет Такси Мастер (сверено на поездке 25.12.2026, 52 км: общий путь у обоих 52,03 км,
 * в оплату Такси Мастер взял 51,98): пока машина едет медленнее порога простоя, идёт время простоя, а метры
 * в оплату не попадают. Скорость берётся по шагу между соседними точками.
 *
 * Защита от дрожания GPS: после остановки шаг считается движением, только когда машина отъехала от места
 * остановки дальше порога: от 3 м при точной навигации до minMoveM при плохой или неизвестной точности.
 * Тогда в оплату идёт всё расстояние от места остановки. Остаток пути перед остановкой досчитывается.
 */
export function measure(
  fixes: Fix[],
  config: Partial<MeterConfig> = {},
  inCity?: (lat: number, lon: number) => boolean,
): MeterResult {
  const cfg = { ...DEFAULT_METER, ...config };
  const res = {
    cityKm: 0, countryKm: 0, segments: [] as { zone: 'city' | 'country'; km: number }[], idleKm: 0, movingS: 0, idleS: 0,
    droppedAccuracy: 0, droppedJump: 0, gaps: 0, gapKm: 0, mockDetected: false,
  };
  const bill = (km: number, f: Fix) => {
    const zone = (inCity ? inCity(f.lat, f.lon) : true) ? 'city' : 'country';
    if (zone === 'city') res.cityKm += km;
    else res.countryKm += km;
    const last = res.segments[res.segments.length - 1];
    if (last && last.zone === zone) last.km += km;
    else res.segments.push({ zone, km });
  };
  let prev: Fix | null = null; // предыдущая принятая точка: от неё считаются шаг и его скорость
  let anchor: Fix | null = null; // место, до которого путь уже учтён (оплачен или оставлен в простое)
  let moving = false; // машина едет; после медленного шага движение надо подтвердить отъездом
  let pendingS = 0; // время быстрых шагов, ещё не подтверждённых отъездом
  for (const f of [...fixes].sort((a, b) => a.t - b.t)) {
    if (f.mock) res.mockDetected = true;
    if ((f.accuracyM ?? 10) > cfg.maxAccuracyM) {
      res.droppedAccuracy++;
      continue;
    }
    if (!prev || !anchor) {
      prev = f;
      anchor = f;
      continue;
    }
    const dt = f.t - prev.t;
    if (dt <= 0) continue;
    const step = haversineM(prev.lat, prev.lon, f.lat, f.lon);
    const speed = (step / dt) * 3.6;
    if (speed > cfg.maxSpeedKmh) {
      res.droppedJump++;
      continue;
    }
    if (speed < cfg.idleSpeedKmh) {
      if (moving) {
        // машина докатилась до остановки: остаток пути до предыдущей точки пройден на скорости, он оплачивается
        const rest = haversineM(anchor.lat, anchor.lon, prev.lat, prev.lon) / 1000;
        if (rest > 0) bill(rest, prev);
        res.movingS += pendingS;
        pendingS = 0;
        anchor = prev;
      }
      // стоим или ползём: идёт простой, метры в оплату не попадают
      res.idleS += dt + pendingS;
      res.idleKm += haversineM(anchor.lat, anchor.lon, f.lat, f.lon) / 1000;
      pendingS = 0;
      moving = false;
      anchor = f;
    } else {
      const away = haversineM(anchor.lat, anchor.lon, f.lat, f.lon);
      // сколько надо отъехать, чтобы шаг считался движением: не больше minMoveM и не меньше 3 м,
      // а между ними по точности, которую сообщил телефон (при точности 1-2 м короткий рывок в пробке настоящий)
      const need = Math.min(cfg.minMoveM, Math.max(3, f.accuracyM ?? 10, anchor.accuracyM ?? 10));
      if (away < need) {
        // путь копится до этого порога; после остановки это ещё может быть дрожание GPS
        pendingS += dt;
      } else {
        const km = away / 1000;
        bill(km, f);
        res.movingS += dt + pendingS;
        if (dt > cfg.gapS) {
          res.gaps++;
          res.gapKm += km;
        }
        pendingS = 0;
        moving = true;
        anchor = f;
      }
    }
    prev = f;
  }
  if (moving && prev && anchor) {
    const rest = haversineM(anchor.lat, anchor.lon, prev.lat, prev.lon) / 1000;
    if (rest > 0) bill(rest, prev);
    res.movingS += pendingS;
  } else {
    res.idleS += pendingS;
  }
  const totalKm = res.cityKm + res.countryKm;
  return {
    ...res,
    totalKm,
    needsReview: res.mockDetected || (totalKm > 0 && res.gapKm / totalKm > 0.15),
  };
}
