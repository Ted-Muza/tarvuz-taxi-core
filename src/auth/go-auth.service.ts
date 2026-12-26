import { HttpException, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'crypto';

/** Сколько помнится ответ сервера Tarvuz Go: «да, это курьер» и «нет, такой сессии нет». */
const YES_MS = 10 * 60_000;
const NO_MS = 60_000;
/** Сколько запросов в минуту принимается от одного курьера (навигатор спрашивает маршрут не чаще раза в 5 секунд). */
const PER_COURIER = 60;
/** Сколько незнакомых сессий в минуту этот сервер согласен проверить на сервере Tarvuz Go (защита от перебора). */
const CHECKS_PER_MINUTE = 60;

/**
 * Курьер службы доставки Tarvuz Go на сервере такси.
 *
 * Своей записи о курьере здесь нет: его сессию выдаёт сервер Tarvuz Go. Поэтому этот сервер спрашивает у него же, чья она
 * (GET /couriers/me с той же сессией), и помнит ответ 10 минут. Сама сессия не хранится: в памяти остаётся только её отпечаток.
 * Курьеру здесь открыт один адрес — маршрут по дорогам для навигатора в Tarvuz Pro; ни заказов такси, ни водителей он не видит.
 *
 * TARVUZ_GO_API — адрес сервера Tarvuz Go (по умолчанию https://api.tarvuzgo.uz/api/v1); «off» закрывает вход курьерам.
 */
@Injectable()
export class GoAuthService {
  private readonly known = new Map<string, { until: number; courierId: string | null }>();
  private readonly used = new Map<string, number[]>();
  private checks: number[] = [];

  private base(): string | null {
    const v = (process.env.TARVUZ_GO_API ?? 'https://api.tarvuzgo.uz/api/v1').trim();
    return !v || v.toLowerCase() === 'off' ? null : v.replace(/\/+$/, '');
  }

  /** Кто пришёл. Отказ: 401 (сессия не курьера), 429 (слишком часто), 503 (сервер Tarvuz Go не ответил или вход выключен). */
  async courier(authorization: string | undefined, now = Date.now()): Promise<{ courierId: string }> {
    const token = /^Bearer ([A-Za-z0-9._~+/=-]{20,4096})$/.exec(authorization ?? '')?.[1];
    if (!token) throw new UnauthorizedException('нужен вход курьера');
    const base = this.base();
    if (!base) throw new ServiceUnavailableException('вход курьеров Tarvuz Go выключен');
    const key = createHash('sha256').update(token).digest('base64');

    let hit = this.known.get(key);
    if (!hit || hit.until <= now) {
      this.checks = this.checks.filter((t) => now - t < 60_000);
      if (this.checks.length >= CHECKS_PER_MINUTE) throw new ServiceUnavailableException('слишком много проверок входа, повторите через минуту');
      this.checks.push(now);
      hit = { until: now + NO_MS, courierId: null };
      let status = 0;
      let body: any = null;
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 5000);
        try {
          const r = await fetch(`${base}/couriers/me`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: ctl.signal });
          status = r.status;
          if (r.ok) body = await r.json();
        } finally {
          clearTimeout(timer);
        }
      } catch {
        status = 0;
      }
      // сервер Tarvuz Go не ответил или отвечает ошибкой: это не отказ курьеру, просто маршрута сейчас нет (ответ не запоминается)
      if (status === 0 || status >= 500 || status === 429 || status === 408) throw new ServiceUnavailableException('сервер Tarvuz Go не отвечает');
      if (status >= 200 && status < 300 && body && typeof body.id === 'string' && body.id && body.status !== 'BLOCKED') hit = { until: now + YES_MS, courierId: body.id };
      if (this.known.size > 5000) this.known.clear();
      this.known.set(key, hit);
    }
    if (!hit.courierId) throw new UnauthorizedException('сессия курьера не принята');

    const times = (this.used.get(hit.courierId) ?? []).filter((t) => now - t < 60_000);
    if (times.length >= PER_COURIER) throw new HttpException('слишком часто', 429);
    times.push(now);
    if (this.used.size > 5000) this.used.clear();
    this.used.set(hit.courierId, times);
    return { courierId: hit.courierId };
  }
}
