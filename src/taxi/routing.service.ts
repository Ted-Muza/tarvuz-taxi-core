import { Injectable } from '@nestjs/common';
import { haversineM } from '../core';

export type Turn = 'left' | 'right' | 'slight-left' | 'slight-right' | 'sharp-left' | 'sharp-right' | 'uturn' | 'straight' | 'roundabout' | 'arrive';

/** Манёвр на пути: что сделать, где и через сколько метров от начала маршрута. */
export interface RouteStep {
  /** готовая подпись на языке водителя: «направо, улица Навоий» */
  text: string;
  /** метров от предыдущего манёвра (у первого — от начала маршрута) */
  m: number;
  lat: number;
  lon: number;
  /** метров от начала маршрута до манёвра */
  at: number;
  turn: Turn;
  /** на кольце: номер съезда */
  exit?: number;
  /** название дороги после манёвра */
  name?: string;
}

export interface Route {
  km: number;
  minutes: number;
  /** точная длина и время: навигатор по ним считает остаток пути */
  meters: number;
  seconds: number;
  /** линия пути: [широта, долгота] */
  line: [number, number][];
  /** манёвры по пути: для подсказок водителю и навигатора */
  steps: RouteStep[];
  /** true: сервер маршрутов не ответил, расстояние прикинуто по прямой с поправкой */
  approx: boolean;
}

const TURN_OF: Record<string, Turn> = {
  left: 'left', right: 'right', 'slight left': 'slight-left', 'slight right': 'slight-right', 'sharp left': 'sharp-left', 'sharp right': 'sharp-right', straight: 'straight', uturn: 'uturn',
};

/**
 * Шаги OSRM превращаются в манёвры для водителя. Остаются только те, где надо что-то сделать: повороты, развороты,
 * кольца, развилки и съезды, прибытие. «Дорога сменила название» и «едем прямо через перекрёсток» пропускаются,
 * иначе навигатор говорил бы на каждом перекрёстке.
 */
export function maneuvers(osrmSteps: any[], lang: 'ru' | 'uz'): RouteStep[] {
  const out: RouteStep[] = [];
  let at = 0;
  let prevAt = 0;
  for (const s of osrmSteps ?? []) {
    const type = String(s?.maneuver?.type ?? '');
    const mod = String(s?.maneuver?.modifier ?? '');
    const here = at;
    at += Number(s?.distance) || 0;
    let turn: Turn | null = null;
    if (type === 'arrive') turn = 'arrive';
    else if (type === 'roundabout' || type === 'rotary') turn = 'roundabout';
    else if (type === 'roundabout turn') turn = TURN_OF[mod] ?? 'straight';
    else if (['turn', 'end of road', 'fork', 'on ramp', 'off ramp', 'merge', 'continue', 'new name'].includes(type)) {
      const t = TURN_OF[mod];
      // «прямо» манёвром не считается; смена названия дороги тоже, пока дорога идёт почти прямо.
      // «continue» у OSRM значит «чтобы остаться на своей дороге, здесь надо повернуть»: это подсказка водителю, даже если поворот плавный.
      if (t && t !== 'straight' && !(type === 'new name' && t.startsWith('slight'))) turn = t;
    }
    if (!turn || !Array.isArray(s?.maneuver?.location)) continue;
    const name = s.name ? String(s.name) : undefined;
    const exit = turn === 'roundabout' && Number(s.maneuver.exit) > 0 ? Number(s.maneuver.exit) : undefined;
    const word =
      turn === 'arrive' ? (lang === 'uz' ? 'yetib keldingiz' : 'прибытие')
        : turn === 'roundabout' ? (lang === 'uz' ? `aylanma yo‘l${exit ? `, ${exit}-chiqish` : ''}` : `кольцо${exit ? `, ${exit}-й съезд` : ''}`)
          : (lang === 'uz' ? TURN_UZ : TURN)[mod] ?? (lang === 'uz' ? 'to‘g‘riga' : 'прямо');
    out.push({ text: `${word}${name && turn !== 'arrive' ? `, ${name}` : ''}`, m: Math.round(here - prevAt), lat: s.maneuver.location[1], lon: s.maneuver.location[0], at: Math.round(here), turn, ...(exit ? { exit } : {}), ...(name ? { name } : {}) });
    prevAt = here;
  }
  return out;
}

const TURN_UZ: Record<string, string> = {
  left: 'chapga', right: 'o‘ngga', 'slight left': 'chaproqqa', 'slight right': 'o‘ngroqqa', 'sharp left': 'keskin chapga', 'sharp right': 'keskin o‘ngga', straight: 'to‘g‘riga', uturn: 'orqaga qayrilish',
};
const TURN: Record<string, string> = {
  left: 'налево', right: 'направо', 'slight left': 'левее', 'slight right': 'правее', 'sharp left': 'резко налево', 'sharp right': 'резко направо', straight: 'прямо', uturn: 'разворот',
};

/** Маршруты по дорогам со своего сервера OSRM (OSRM_URL). Никогда не причина отказа: без сервера считается по прямой с поправкой 1,3. */
@Injectable()
export class RoutingService {
  private readonly cache = new Map<string, { at: number; route: Route }>();
  private downUntil = 0;

  /** Название ближайшей дороги к точке (по своим данным карты): для адреса заказа с бордюра и точки, поставленной на карте. */
  async nearestStreet(lat: number, lon: number): Promise<string | null> {
    const base = process.env.OSRM_URL;
    if (!base || process.env.NODE_ENV === 'test' || Date.now() < this.downUntil) return null;
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 2500);
      const r = await fetch(`${base}/nearest/v1/driving/${lon},${lat}?number=3`, { signal: ctl.signal });
      clearTimeout(timer);
      const j: any = await r.json();
      const hit = (j?.waypoints ?? []).find((w: any) => w.name && w.distance < 200);
      return hit ? String(hit.name) : null;
    } catch {
      return null;
    }
  }

  async route(a: { lat: number; lon: number }, b: { lat: number; lon: number }, steps = false, lang: 'ru' | 'uz' = 'ru'): Promise<Route> {
    const straight = haversineM(a.lat, a.lon, b.lat, b.lon) / 1000;
    const fallback: Route = { km: Math.round(straight * 1.3 * 100) / 100, minutes: Math.max(1, Math.round((straight * 1.3) / 0.5)), meters: Math.round(straight * 1300), seconds: Math.max(60, Math.round((straight * 1.3) / 0.5) * 60), line: [[a.lat, a.lon], [b.lat, b.lon]], steps: [], approx: true };
    const base = process.env.OSRM_URL;
    if (!base || process.env.NODE_ENV === 'test' || Date.now() < this.downUntil || straight > 400) return fallback;
    const key = [a.lat, a.lon, b.lat, b.lon].map((n) => n.toFixed(4)).join(',') + (steps ? 's' + lang : '');
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 3600e3) return hit.route;
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 3500);
      const r = await fetch(`${base}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson&steps=${steps}`, { signal: ctl.signal });
      clearTimeout(timer);
      const j: any = await r.json();
      const rt = j?.routes?.[0];
      if (!r.ok || !rt) return fallback;
      const route: Route = {
        km: Math.round(rt.distance / 10) / 100,
        minutes: Math.max(1, Math.round(rt.duration / 60)),
        meters: Math.round(rt.distance),
        seconds: Math.round(rt.duration),
        line: (rt.geometry?.coordinates ?? []).map((c: [number, number]) => [c[1], c[0]]),
        steps: steps ? maneuvers(rt.legs?.[0]?.steps ?? [], lang) : [],
        approx: false,
      };
      if (this.cache.size > 3000) this.cache.clear();
      this.cache.set(key, { at: Date.now(), route });
      return route;
    } catch {
      this.downUntil = Date.now() + 30_000; // сервер маршрутов молчит: полминуты его не трогаем
      return fallback;
    }
  }
}
