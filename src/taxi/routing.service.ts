import { Injectable } from '@nestjs/common';
import { haversineM } from '../core';

export interface Route {
  km: number;
  minutes: number;
  /** линия пути: [широта, долгота] */
  line: [number, number][];
  /** повороты по пути: для подсказок водителю */
  steps: { text: string; m: number; lat: number; lon: number }[];
  /** true: сервер маршрутов не ответил, расстояние прикинуто по прямой с поправкой */
  approx: boolean;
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
    const fallback: Route = { km: Math.round(straight * 1.3 * 100) / 100, minutes: Math.max(1, Math.round((straight * 1.3) / 0.5)), line: [[a.lat, a.lon], [b.lat, b.lon]], steps: [], approx: true };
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
        line: (rt.geometry?.coordinates ?? []).map((c: [number, number]) => [c[1], c[0]]),
        steps: steps
          ? (rt.legs?.[0]?.steps ?? []).filter((s: any) => s.maneuver?.type !== 'depart').map((s: any) => ({
              text: s.maneuver?.type === 'arrive' ? (lang === 'uz' ? 'yetib keldingiz' : 'прибытие') : `${(lang === 'uz' ? TURN_UZ : TURN)[s.maneuver?.modifier] ?? (lang === 'uz' ? 'to‘g‘riga' : 'прямо')}${s.name ? `, ${s.name}` : ''}`,
              m: Math.round(s.distance), lat: s.maneuver.location[1], lon: s.maneuver.location[0],
            }))
          : [],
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
