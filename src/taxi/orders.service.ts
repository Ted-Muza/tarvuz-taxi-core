import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  activeTimeSurcharges, Actor, calculate, calculateContinuation, Candidate, driverDelta, Fix, haversineM, measure, Order, pointInPolygon, rank, Receipt,
  segmentsOfLine, State, Surcharge, Tariff, tariffFromJson, TransitionError, TripMeter, TripSegment,
} from '../core';
import { Db, DbService } from '../db/db.service';
import { Notifier } from '../realtime/notifier';
import { savePositions } from './positions';

export interface CreateOrderDto {
  serviceId: number;
  groupId: number;
  /** метка запроса: повтор с той же меткой вернёт уже созданный заказ, а не создаст второй */
  requestId?: string;
  clientPhone: string;
  clientName?: string;
  /** «звонить на», если заказ для другого человека */
  contactPhone?: string;
  passenger?: string;
  source?: 'phone' | 'app' | 'partner' | 'ivr' | 'street';
  pickup: { text: string; lat?: number; lon?: number };
  destination?: { text: string; lat?: number; lon?: number };
  comment?: string;
  /** названия доплат из справочника атрибутов службы */
  attributes?: string[];
  /** расстояние по дорогам, если его посчитал сервер маршрутов; иначе берётся прямая с поправкой */
  routeKm?: number;
  /** линия пути [широта, долгота]: по ней путь делится на город и загород */
  routeLine?: [number, number][];
  /** к какому времени подать машину (ISO). Если до этого времени далеко, заказ ждёт как предварительный. */
  pickupAt?: string;
}

export interface FinishDto {
  /** последние точки трека; остальные приходят по ходу поездки через addTrack */
  fixes?: Fix[];
  stopMin?: number;
  payMethod?: 'cash' | 'card';
  /** сумма, которую показал телефон водителя: расхождение с расчётом сервера отправляет заказ на проверку */
  appTotal?: number;
}

/** Показания для примерной стоимости до поездки: длина пути по дороге (или прямая с поправкой), разложенная по зонам тарифа. */
export function estimateTrip(tariff: Tariff, a: { lat: number; lon: number }, b: { lat: number; lon: number }, routeKm?: number, routeLine?: [number, number][]): TripMeter {
  const km = routeKm != null && routeKm > 0 ? routeKm : (haversineM(a.lat, a.lon, b.lat, b.lon) / 1000) * 1.3;
  const poly = tariff.cityPolygon;
  if (!poly) return { cityKm: km };
  const line: [number, number][] = routeLine && routeLine.length > 1 ? routeLine : Array.from({ length: 41 }, (_, i) => [a.lat + ((b.lat - a.lat) * i) / 40, a.lon + ((b.lon - a.lon) * i) / 40] as [number, number]);
  const segs = segmentsOfLine(line, (lat, lon) => pointInPolygon(lat, lon, poly));
  const total = segs.reduce((x, y) => x + y.km, 0);
  if (!(total > 0)) return { cityKm: km };
  const k = km / total; // длина линии подгоняется под длину пути
  return { segments: segs.map((x) => ({ zone: x.zone, km: x.km * k })) };
}

type Packed = [number, number, number, number | null, number] | [number, number, number, number | null, number, number];
const MAX_TRACK_POINTS = 40000;

/**
 * Точки трека в компактном виде для хранения: [время, широта, долгота, точность, признак подмены, скорость].
 * Скорость (м/с, по данным приёмника GPS) пишется, только если телефон её прислал. Битые точки отбрасываются.
 */
function pack(fixes: Fix[]): Packed[] {
  const out: Packed[] = [];
  for (const f of fixes) {
    if (!f || !Number.isFinite(f.t) || !Number.isFinite(f.lat) || !Number.isFinite(f.lon) || Math.abs(f.lat) > 90 || Math.abs(f.lon) > 180) continue;
    const acc = Number.isFinite(f.accuracyM) ? (f.accuracyM as number) : null;
    const speed = Number.isFinite(f.speed) && (f.speed as number) >= 0 && (f.speed as number) < 100 ? Math.round((f.speed as number) * 100) / 100 : null;
    out.push(speed == null ? [f.t, f.lat, f.lon, acc, f.mock ? 1 : 0] : [f.t, f.lat, f.lon, acc, f.mock ? 1 : 0, speed]);
  }
  return out;
}

/** Обратно в точки, по порядку времени и без повторов: части трека могут прийти дважды или не по порядку. */
function unpack(points: Packed[]): Fix[] {
  const seen = new Set<number>();
  const out: Fix[] = [];
  for (const p of [...points].sort((a, b) => a[0] - b[0])) {
    if (seen.has(p[0])) continue;
    seen.add(p[0]);
    out.push({ t: p[0], lat: p[1], lon: p[2], accuracyM: p[3] ?? undefined, mock: p[4] === 1, speed: p[5] ?? undefined });
  }
  return out;
}

/** Пока нет маршрутизатора, расстояние по дорогам оценивается как прямая × этот коэффициент. */
const ROAD_FACTOR = 1.3;
const ACTIVE = `state NOT IN ('done','cancelled','no_show')`;
/** Правила подбора по умолчанию; у группы экипажей могут быть свои (crew_groups.dispatch). */
export const DISPATCH_DEFAULTS = {
  radius_m: 500, // в каком радиусе заказ предлагается автоматически
  offer_timeout_s: 15, // сколько секунд водитель думает
  max_offers: 3, // скольким водителям по очереди предлагается заказ до эфира
  min_balance: -5000, // при балансе ниже этого водитель заказов не получает и не берёт
  prelim_lead_min: 15, // за сколько минут до времени подачи предварительный заказ уходит водителям
  refuse_window_s: 300, // после принятия отказаться можно только в это время
  next_radius_m: 500, // следующий заказ во время поездки: не дальше этого от точки Б; 0 — выключено
  next_from_m: 1500, // сам предлагается, когда до точки Б осталось не больше этого
  air_radius_m: 8000, // свободные заказы видны и доступны водителю в этом радиусе
};
type Rules = typeof DISPATCH_DEFAULTS;

export const normPhone = (raw: string): string => {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length < 9) throw new BadRequestException('неверный номер телефона');
  return '+' + (digits.length === 9 ? '998' + digits : digits);
};

@Injectable()
export class OrdersService {
  constructor(private readonly db: DbService, private readonly notifier: Notifier = new Notifier()) {}

  // ---------- создание ----------
  async create(dto: CreateOrderDto, operatorId?: number) {
    if (!dto?.pickup?.text) throw new BadRequestException('не указан адрес подачи');
    const phone = normPhone(dto.clientPhone);
    const requestId = dto.requestId ? String(dto.requestId).slice(0, 80) : null;
    const repeated = async () => (requestId ? (await this.db.query('SELECT id FROM orders WHERE service_id=$1 AND request_id=$2', [dto.serviceId, requestId])).rows[0] : undefined);
    const before = await repeated();
    if (before) return this.get(Number(before.id));
    let id: number;
    try {
      id = await this.createTx(dto, phone, requestId, operatorId);
    } catch (e) {
      // два одинаковых запроса пришли одновременно: второй получает заказ, созданный первым
      const again = (e as { code?: string })?.code === '23505' ? await repeated() : undefined;
      if (!again) throw e;
      return this.get(Number(again.id));
    }
    return this.announce(id);
  }

  private createTx(dto: CreateOrderDto, phone: string, requestId: string | null, operatorId?: number): Promise<number> {
    return this.db.tx(async (db) => {
      const group = (await db.query('SELECT id, service_id, tariff_id, dispatch FROM crew_groups WHERE id=$1 AND service_id=$2', [dto.groupId, dto.serviceId])).rows[0];
      if (!group) throw new BadRequestException('группа экипажей не найдена');
      const client = (
        await db.query(
          `INSERT INTO clients (phone, name) VALUES ($1, $2)
           ON CONFLICT (phone) DO UPDATE SET name = COALESCE(NULLIF(EXCLUDED.name, ''), clients.name) RETURNING id, category`,
          [phone, dto.clientName ?? null],
        )
      ).rows[0];
      if (client.category === 'black') throw new ConflictException('клиент в чёрном списке');

      const { surcharges, required } = await this.attributeSurcharges(db, dto.serviceId, dto.attributes ?? []);
      const tariff = await this.tariff(db, group.tariff_id);
      const now = new Date();
      let pickupAt: Date | null = null;
      if (dto.pickupAt) {
        pickupAt = new Date(dto.pickupAt);
        if (Number.isNaN(pickupAt.getTime())) throw new BadRequestException('время подачи указано неверно');
        if (pickupAt.getTime() < now.getTime() - 5 * 60_000) throw new BadRequestException('время подачи уже прошло');
        if (pickupAt.getTime() > now.getTime() + 30 * 86400_000) throw new BadRequestException('время подачи дальше 30 дней');
      }
      let estimate: number | null = null;
      const { pickup: a, destination: b } = dto;
      if (a.lat != null && a.lon != null && b?.lat != null && b?.lon != null) {
        estimate = calculate(tariff, estimateTrip(tariff, { lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon }, dto.routeKm, dto.routeLine), [...activeTimeSurcharges(tariff, pickupAt ?? now), ...surcharges]).total;
      }
      const row = (
        await db.query(
          `INSERT INTO orders (service_id, group_id, tariff_id, client_id, contact_phone, passenger, source, pickup_text, pickup_lat, pickup_lon,
                               dest_text, dest_lat, dest_lon, comment, surcharges, estimate, created_at, required_attrs, request_id, pickup_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
          [dto.serviceId, dto.groupId, group.tariff_id, client.id, dto.contactPhone ? normPhone(dto.contactPhone) : null, dto.passenger ?? null,
            dto.source ?? 'phone', a.text, a.lat ?? null, a.lon ?? null, b?.text ?? null, b?.lat ?? null, b?.lon ?? null, dto.comment ?? null,
            JSON.stringify(surcharges), estimate, now, required, requestId, pickupAt],
        )
      ).rows[0];
      const who = operatorId ? Actor.OPERATOR : Actor.SYSTEM;
      const lead = Number(({ ...DISPATCH_DEFAULTS, ...(group.dispatch ?? {}) }).prelim_lead_min);
      if (pickupAt && pickupAt.getTime() - now.getTime() > lead * 60_000) {
        // до времени подачи далеко: заказ ждёт как предварительный и уйдёт водителям сам (activatePreliminary)
        await this.move(db, row.id, State.PRELIMINARY, who, { actorId: operatorId });
      } else {
        await this.move(db, row.id, State.SEARCHING, who, { actorId: operatorId });
        await this.dispatch(db, row.id);
      }
      return Number(row.id);
    });
  }

  // ---------- действия водителя ----------
  /** Водитель принимает предложенный ему заказ или берёт свободный из эфира. */
  accept(orderId: number, driverId: number) {
    return this.act(orderId, async (db, o) => {
      if (o.state === State.OFFERED && o.driver_id !== driverId) throw new ConflictException('заказ предложен другому водителю');
      if (o.state === State.SEARCHING) await this.reserveDriver(db, driverId, orderId, o.group_id, true);
      await this.move(db, orderId, State.ASSIGNED, Actor.DRIVER, { actorId: driverId, driverId });
      await db.query('UPDATE orders SET assigned_at = now() WHERE id=$1', [orderId]);
    });
  }

  /** Отказ: заказ уходит следующему водителю, отказавшемуся больше не предлагается. */
  refuse(orderId: number, driverId: number, reason = 'отказ водителя') {
    return this.act(orderId, async (db, o) => {
      this.own(o, driverId);
      if (o.state !== State.OFFERED && o.assigned_at) {
        const rules = await this.rules(db, o.group_id);
        const passed = (Date.now() - new Date(o.assigned_at).getTime()) / 1000;
        if (passed > rules.refuse_window_s) throw new ConflictException(`отказаться от принятого заказа можно только в первые ${Math.round(rules.refuse_window_s / 60)} мин; позвоните оператору`);
      }
      await this.move(db, orderId, State.SEARCHING, Actor.DRIVER, { actorId: driverId, reason });
      await this.freeDriver(db, driverId, orderId);
      await this.dispatch(db, orderId);
    });
  }

  arrived(orderId: number, driverId: number) {
    return this.act(orderId, async (db, o) => {
      this.own(o, driverId);
      await this.current(db, driverId, orderId);
      await this.move(db, orderId, State.ARRIVED, Actor.DRIVER, { actorId: driverId });
      await db.query('UPDATE orders SET arrived_at = now() WHERE id=$1', [orderId]);
    });
  }

  start(orderId: number, driverId: number) {
    return this.act(orderId, async (db, o) => {
      this.own(o, driverId);
      await this.current(db, driverId, orderId);
      await this.move(db, orderId, State.IN_TRIP, Actor.DRIVER, { actorId: driverId });
      await db.query('UPDATE orders SET started_at = now() WHERE id=$1', [orderId]);
    });
  }

  noShow(orderId: number, driverId: number) {
    return this.act(orderId, async (db, o) => {
      this.own(o, driverId);
      await this.move(db, orderId, State.NO_SHOW, Actor.DRIVER, { actorId: driverId, reason: 'клиент не вышел' });
      await db.query('UPDATE orders SET finished_at = now() WHERE id=$1', [orderId]);
      await this.freeDriver(db, driverId, orderId);
    });
  }

  /**
   * Часть трека по ходу поездки. Телефон отправляет точки каждые полминуты-минуту: если он разрядится
   * или приложение закроется, поездка не потеряется, а оператор видит машину на карте.
   */
  async addTrack(orderId: number, driverId: number, fixes: Fix[]) {
    if (!Array.isArray(fixes) || fixes.length > 5000) throw new BadRequestException('нужен список точек (fixes), не больше 5000 за раз');
    const points = pack(fixes);
    await this.db.tx(async (db) => {
      const o = await this.lock(db, orderId);
      this.own(o, driverId);
      if (o.state !== State.IN_TRIP) throw new ConflictException('трек принимается только во время поездки');
      await this.appendTrack(db, orderId, points);
      await this.history(db, driverId, orderId, points);
      const last = points[points.length - 1];
      if (last) await db.query('UPDATE drivers SET lat=$2, lon=$3, seen_at=now() WHERE id=$1', [driverId, last[1], last[2]]);
    });
    return { ok: true, received: points.length };
  }

  /** Точки поездки попадают и в историю дня водителя: только точные и не подменённые. */
  private history(db: Db, driverId: number, orderId: number, points: Packed[]) {
    const good = points.filter((p) => (p[3] ?? 0) <= 30 && p[4] !== 1).map((p) => ({ t: p[0], lat: p[1], lon: p[2] }));
    return savePositions(db, driverId, good, 'with_client', orderId);
  }

  private async appendTrack(db: Db, orderId: number, points: Packed[]) {
    if (!points.length) return;
    const have = (await db.query('SELECT jsonb_array_length(points) AS n FROM tracks WHERE order_id=$1', [orderId])).rows[0]?.n ?? 0;
    if (have + points.length > MAX_TRACK_POINTS) throw new BadRequestException('слишком длинный трек');
    await db.query(
      `INSERT INTO tracks (order_id, points) VALUES ($1, $2::jsonb) ON CONFLICT (order_id) DO UPDATE SET points = tracks.points || EXCLUDED.points`,
      [orderId, JSON.stringify(points)],
    );
  }

  /**
   * Завершение: сервер сам считает километры по всему треку и сумму по тарифу, списывает комиссию и налог.
   * Ожидание клиента считается по времени сервера (от «на месте» до «клиент в машине»), а не со слов телефона.
   * Оплата картой зачисляется водителю только после подтверждения платёжной системы (confirmPayment).
   */
  finish(orderId: number, driverId: number, dto: FinishDto = {}) {
    const last = dto?.fixes ?? [];
    if (!Array.isArray(last)) throw new BadRequestException('fixes должен быть списком точек');
    if (last.length > 20000) throw new BadRequestException('слишком длинный трек');
    return this.act(orderId, async (db, o) => {
      this.own(o, driverId);
      await this.appendTrack(db, orderId, pack(last));
      await this.history(db, driverId, orderId, pack(last));
      const stored = ((await db.query('SELECT points FROM tracks WHERE order_id=$1', [orderId])).rows[0]?.points ?? []) as Packed[];
      const fixes = unpack(stored);
      const tariff = await this.tariff(db, o.tariff_id);
      const poly = tariff.cityPolygon;
      const meter = measure(fixes, { idleSpeedKmh: tariff.idleSpeedKmh ?? 5 }, poly ? (lat, lon) => pointInPolygon(lat, lon, poly) : undefined);

      const now = Date.now();
      const started = o.started_at ? new Date(o.started_at).getTime() : now;
      const waitMin = o.arrived_at ? Math.max(0, (started - new Date(o.arrived_at).getTime()) / 60000) : 0;
      const tripMin = Math.max(0, (now - started) / 60000);
      const askedStop = Number.isFinite(dto.stopMin) ? Math.max(0, dto.stopMin as number) : 0;
      const stopMin = Math.min(askedStop, tripMin + 1);

      const trip: TripMeter = { cityKm: meter.cityKm, countryKm: meter.countryKm, segments: meter.segments, idleMin: meter.idleS / 60, waitMin, stopMin };
      let receipt: Receipt;
      if (o.continues_order_id != null) {
        // продолжение закрытого по ошибке заказа: без посадки и минимума, цена км продолжается с прежнего места
        const prev = (await db.query('SELECT meter FROM orders WHERE id=$1', [o.continues_order_id])).rows[0];
        receipt = calculateContinuation(tariff, ((prev?.meter?.segments ?? []) as TripSegment[]), trip, o.surcharges as Surcharge[]);
      } else {
        receipt = calculate(tariff, trip, [...activeTimeSurcharges(tariff, new Date(o.pickup_at ?? o.created_at)), ...(o.surcharges as Surcharge[])]);
      }

      // причины, по которым заказ должен посмотреть оператор
      const reasons: string[] = [];
      if (fixes.length < 2) reasons.push('нет трека');
      if (meter.mockDetected) reasons.push('подмена GPS');
      else if (meter.needsReview) reasons.push('разрывы GPS');
      const outside = fixes.filter((f) => f.t * 1000 < started - 30 * 60_000 || f.t * 1000 > now + 30 * 60_000).length;
      if (fixes.length && outside / fixes.length > 0.2) reasons.push('время трека не совпадает с поездкой');
      if (askedStop > tripMin + 1) reasons.push('остановки дольше поездки');
      const appTotal = Number.isFinite(dto.appTotal) ? (dto.appTotal as number) : null;
      if (appTotal != null && Math.abs(appTotal - receipt.total) > 100) reasons.push('сумма на телефоне отличается от расчёта сервера');

      const card = dto.payMethod === 'card';
      await this.move(db, orderId, State.DONE, Actor.DRIVER, { actorId: driverId });
      await db.query(
        `UPDATE orders SET meter=$2, receipt=$3, total=$4, pay_method=$5, pay_status=$6, needs_review=$7, review_reasons=$8, app_total=$9, finished_at=now() WHERE id=$1`,
        [orderId, JSON.stringify(meter), JSON.stringify(receipt), receipt.total, card ? 'card' : 'cash', card ? 'pending' : 'none', reasons.length > 0, reasons, appTotal],
      );

      const rule = (await db.query('SELECT r.name, r.fixed, r.percent, r.credit FROM settlement_rules r JOIN crew_groups g ON g.settlement_rule_id = r.id WHERE g.id=$1', [o.group_id])).rows[0];
      const settle = { name: rule.name, fixed: Number(rule.fixed), percent: Number(rule.percent), credit: rule.credit };
      const fee = driverDelta(settle, receipt.total, false);
      if (fee !== 0) await this.ledger(db, driverId, fee, fee > 0 ? 'bonus' : 'commission', orderId, settle.name);
      // налог с оборота водителя: служба удерживает его как налоговый агент, если это включено в настройках службы
      const settings = ((await db.query('SELECT settings FROM services WHERE id=$1', [o.service_id])).rows[0]?.settings ?? {}) as { tax_percent?: number };
      const tax = Math.round((receipt.total * Number(settings.tax_percent ?? 0)) / 100);
      if (tax > 0) await this.ledger(db, driverId, -tax, 'tax', orderId, `налог с оборота ${settings.tax_percent}%`);
      await this.freeDriver(db, driverId, orderId);
    });
  }

  /**
   * Платёжная система подтвердила оплату картой: сумма зачисляется на баланс водителя.
   * Повторное подтверждение ничего не меняет. Со слов водителя деньги не зачисляются никогда.
   */
  async confirmPayment(orderId: number, ref: string) {
    if (!ref) throw new BadRequestException('нужен номер платежа');
    await this.db.tx(async (db) => {
      const o = await this.lock(db, orderId);
      if (o.state !== State.DONE || o.pay_method !== 'card') throw new ConflictException('заказ не ждёт оплаты картой');
      if (o.pay_status === 'paid') return;
      await db.query(`UPDATE orders SET pay_status='paid', pay_ref=$2 WHERE id=$1`, [orderId, String(ref).slice(0, 120)]);
      await this.ledger(db, o.driver_id, Number(o.total), 'card_income', orderId, `оплата картой ${String(ref).slice(0, 60)}`);
    });
    return this.announce(orderId);
  }

  /** Отзыв клиента. Один на заказ и без правок: так требует закон об электронной коммерции. */
  async review(orderId: number, rating: number, text?: string) {
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new BadRequestException('оценка от 1 до 5');
    await this.db.tx(async (db) => {
      const o = await this.lock(db, orderId);
      if (![State.DONE, State.CANCELLED, State.NO_SHOW].includes(o.state)) throw new ConflictException('отзыв можно оставить после завершения заказа');
      const ins = await db.query('INSERT INTO order_reviews (order_id, rating, text) VALUES ($1,$2,$3) ON CONFLICT (order_id) DO NOTHING', [orderId, rating, text ? String(text).slice(0, 2000) : null]);
      if (!ins.rowCount) throw new ConflictException('отзыв на этот заказ уже оставлен');
      if (o.driver_id != null) {
        await db.query(
          `UPDATE drivers SET rating = COALESCE((SELECT round(avg(rating), 2) FROM (SELECT r.rating FROM order_reviews r JOIN orders x ON x.id = r.order_id
                                                 WHERE x.driver_id = $1 ORDER BY r.created_at DESC LIMIT 100) t), rating) WHERE id=$1`,
          [o.driver_id],
        );
      }
    });
    return { ok: true };
  }

  /**
   * Заказ «с бордюра»: водитель сам взял клиента на улице. Считается по тарифу его группы, таксометр идёт сразу.
   * continueOf: водитель по ошибке закрыл заказ и везёт того же клиента дальше; тогда посадка второй раз не берётся.
   */
  async street(driverId: number, body: { lat?: number; lon?: number; text?: string; continueOf?: number }) {
    const num = (v: unknown, max: number) => (v != null && Number.isFinite(Number(v)) && Math.abs(Number(v)) <= max ? Number(v) : null);
    const lat = num(body?.lat, 90), lon = num(body?.lon, 180);
    const id = await this.db.tx(async (db) => {
      // прежний заказ блокируется раньше водителя, как и во всех других действиях: иначе два действия могли бы ждать друг друга
      if (body?.continueOf != null) await db.query('SELECT 1 FROM orders WHERE id=$1 FOR UPDATE', [Number(body.continueOf)]);
      const d = (await db.query('SELECT service_id, group_id, active, online, on_break, break_reason, busy_order_id, next_order_id, balance FROM drivers WHERE id=$1 FOR UPDATE', [driverId])).rows[0];
      if (!d || !d.active) throw new NotFoundException('водитель не найден');
      if (!d.online) throw new ConflictException('сначала выйдите на линию');
      if (d.on_break && d.break_reason === 'delivery') throw new ConflictException('сначала закончите доставку');
      // клиент едет дальше, а следующий заказ уже встал на его место: пока к нему не приехали, он снова становится следующим
      const waits = d.busy_order_id != null && d.next_order_id == null && body?.continueOf != null
        && (await db.query(`SELECT 1 FROM orders WHERE id=$1 AND state='assigned'`, [d.busy_order_id])).rowCount;
      if (d.busy_order_id != null && !waits) throw new ConflictException('у вас уже есть заказ');
      const rules = await this.rules(db, d.group_id);
      if (Number(d.balance) < rules.min_balance) throw new ConflictException(`баланс ниже ${rules.min_balance}: пополните счёт`);
      let groupId = d.group_id as number;
      let tariffId = (await db.query('SELECT tariff_id FROM crew_groups WHERE id=$1', [groupId])).rows[0].tariff_id as number;
      let clientId: number;
      let surcharges: Surcharge[] = [];
      let dest: { text: string | null; lat: number | null; lon: number | null } = { text: null, lat: null, lon: null };
      if (body?.continueOf != null) {
        const prev = (
          await db.query(
            `SELECT id, client_id, group_id, tariff_id, surcharges, dest_text, dest_lat, dest_lon FROM orders
             WHERE id=$1 AND driver_id=$2 AND state='done' AND finished_at > now() - interval '20 minutes'`,
            [Number(body.continueOf), driverId],
          )
        ).rows[0];
        if (!prev) throw new ConflictException('продолжить можно только свой заказ, закрытый не больше 20 минут назад');
        if ((await db.query(`SELECT 1 FROM orders WHERE continues_order_id=$1 AND state <> 'cancelled'`, [prev.id])).rowCount) throw new ConflictException('этот заказ уже продолжен');
        groupId = prev.group_id; tariffId = prev.tariff_id; clientId = Number(prev.client_id);
        surcharges = (prev.surcharges as Surcharge[]).filter((x) => (x.percent ?? 0) > 0).map((x) => ({ name: x.name, percent: x.percent }));
        dest = { text: prev.dest_text, lat: prev.dest_lat, lon: prev.dest_lon };
      } else {
        clientId = Number((await db.query(`INSERT INTO clients (phone, name) VALUES ('street', 'С улицы') ON CONFLICT (phone) DO UPDATE SET name = clients.name RETURNING id`)).rows[0].id);
      }
      const text = (String(body?.text ?? '').trim() || (body?.continueOf != null ? 'Продолжение поездки' : 'С улицы')).slice(0, 200);
      const row = (
        await db.query(
          `INSERT INTO orders (service_id, group_id, tariff_id, client_id, source, pickup_text, pickup_lat, pickup_lon, dest_text, dest_lat, dest_lon, surcharges, continues_order_id)
           VALUES ($1,$2,$3,$4,'street',$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
          [d.service_id, groupId, tariffId, clientId, text, lat, lon, dest.text, dest.lat, dest.lon, JSON.stringify(surcharges), body?.continueOf != null ? Number(body.continueOf) : null],
        )
      ).rows[0];
      await this.move(db, row.id, State.IN_TRIP, Actor.DRIVER, { actorId: driverId, driverId });
      await db.query('UPDATE orders SET assigned_at = now(), started_at = now() WHERE id=$1', [row.id]);
      await db.query('UPDATE drivers SET busy_order_id=$2, next_order_id=$3 WHERE id=$1', [driverId, row.id, waits ? d.busy_order_id : null]);
      return Number(row.id);
    });
    return this.announce(id);
  }

  /** Предварительные заказы, до времени подачи которых осталось меньше положенного, уходят водителям. Вызывается по таймеру. */
  async activatePreliminary(): Promise<number> {
    const due = (
      await this.db.query(
        `SELECT o.id FROM orders o JOIN crew_groups g ON g.id = o.group_id
         WHERE o.state='preliminary' AND o.pickup_at <= now() + make_interval(mins => COALESCE((g.dispatch->>'prelim_lead_min')::int, $1))`,
        [DISPATCH_DEFAULTS.prelim_lead_min],
      )
    ).rows;
    for (const r of due) {
      await this.act(Number(r.id), async (db, o) => {
        if (o.state !== State.PRELIMINARY) return;
        await this.move(db, Number(r.id), State.SEARCHING, Actor.SYSTEM);
        await this.dispatch(db, Number(r.id));
      }).catch(() => undefined);
    }
    return due.length;
  }

  /**
   * Оператор правит заказ, пока поездка не закончена: куда ехать, комментарий, «звонить на», пассажир.
   * Примерная сумма пересчитывается, водитель видит правку сразу. Адрес подачи и доплаты меняются, пока водитель не приехал.
   */
  edit(orderId: number, b: { destination?: { text?: string; lat?: number; lon?: number } | null; comment?: string; contactPhone?: string; passenger?: string; routeKm?: number; routeLine?: [number, number][]; pickup?: { text?: string; lat?: number; lon?: number }; attributes?: string[] }) {
    return this.act(orderId, async (db, o) => {
      if ([State.DONE, State.CANCELLED, State.NO_SHOW].includes(o.state)) throw new ConflictException('заказ уже закрыт');
      const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max) || null;
      const num = (v: unknown, max: number) => (v != null && Number.isFinite(Number(v)) && Math.abs(Number(v)) <= max ? Number(v) : null);
      let dest = { text: o.dest_text as string | null, lat: o.dest_lat as number | null, lon: o.dest_lon as number | null };
      if (b.destination !== undefined) dest = b.destination && text(b.destination.text, 200) ? { text: text(b.destination.text, 200), lat: num(b.destination.lat, 90), lon: num(b.destination.lon, 180) } : { text: null, lat: null, lon: null };
      // адрес подачи и доплаты меняются, пока клиент не сел в машину
      const early = [State.PRELIMINARY, State.SEARCHING, State.OFFERED, State.ASSIGNED].includes(o.state);
      if (b.pickup !== undefined) {
        if (!early) throw new ConflictException('водитель уже на месте: адрес подачи не меняется');
        if (!text(b.pickup?.text, 200)) throw new BadRequestException('не указан адрес подачи');
        o.pickup_text = text(b.pickup.text, 200);
        o.pickup_lat = num(b.pickup.lat, 90); o.pickup_lon = num(b.pickup.lon, 180);
        await db.query('UPDATE orders SET pickup_text=$2, pickup_lat=$3, pickup_lon=$4 WHERE id=$1', [orderId, o.pickup_text, o.pickup_lat, o.pickup_lon]);
      }
      if (b.attributes !== undefined) {
        if (!early) throw new ConflictException('водитель уже на месте: доплаты не меняются');
        if (!Array.isArray(b.attributes)) throw new BadRequestException('attributes должен быть списком');
        const { surcharges, required } = await this.attributeSurcharges(db, o.service_id, [...new Set(b.attributes.map(String))]);
        if (o.driver_id != null) {
          const has = (await db.query('SELECT attributes FROM drivers WHERE id=$1', [o.driver_id])).rows[0]?.attributes as string[];
          const missing = required.filter((a) => !has.includes(a));
          if (missing.length) throw new ConflictException(`у назначенного водителя нет: ${missing.join(', ')}. Сначала назначьте другого`);
        }
        o.surcharges = surcharges;
        await db.query('UPDATE orders SET surcharges=$2, required_attrs=$3 WHERE id=$1', [orderId, JSON.stringify(surcharges), required]);
      }
      let estimate = o.estimate as number | null;
      if (b.destination !== undefined || b.pickup !== undefined || b.attributes !== undefined) {
        estimate = null;
        if (o.pickup_lat != null && o.pickup_lon != null && dest.lat != null && dest.lon != null) {
          const tariff = await this.tariff(db, o.tariff_id);
          const trip = estimateTrip(tariff, { lat: o.pickup_lat, lon: o.pickup_lon }, { lat: dest.lat, lon: dest.lon }, b.routeKm, b.routeLine);
          estimate = calculate(tariff, trip, [...activeTimeSurcharges(tariff, new Date(o.pickup_at ?? o.created_at)), ...(o.surcharges as Surcharge[])]).total;
        }
      }
      await db.query('UPDATE orders SET dest_text=$2, dest_lat=$3, dest_lon=$4, comment=$5, contact_phone=$6, passenger=$7, estimate=$8 WHERE id=$1', [
        orderId, dest.text, dest.lat, dest.lon, b.comment === undefined ? o.comment : text(b.comment, 500),
        b.contactPhone === undefined ? o.contact_phone : b.contactPhone ? normPhone(b.contactPhone) : null, b.passenger === undefined ? o.passenger : text(b.passenger, 80), estimate,
      ]);
      // у заказа появилась или сменилась точка подачи: его снова есть кому предложить
      if (b.pickup !== undefined && o.state === State.SEARCHING) await this.dispatch(db, orderId);
    });
  }

  /** Оператор посмотрел заказ, отмеченный на проверку, и снял отметку. Сумма заказа не меняется. */
  async reviewDone(orderId: number) {
    await this.db.query('UPDATE orders SET needs_review=false WHERE id=$1', [orderId]);
    return this.get(orderId);
  }

  /** Заказы службы за сутки по времени Ташкента: для журнала заказов в управлении. */
  async byDate(serviceId: number, day: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new BadRequestException('дата в виде ГГГГ-ММ-ДД');
    const rows = (
      await this.db.query(
        `SELECT o.*, c.phone AS client_phone, c.name AS client_name, d.full_name AS driver_name, d.callsign AS driver_callsign, d.car AS driver_car
         FROM orders o JOIN clients c ON c.id = o.client_id LEFT JOIN drivers d ON d.id = o.driver_id
         WHERE o.service_id=$1 AND o.created_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Tashkent') AND o.created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent')
         ORDER BY o.id DESC LIMIT 2000`,
        [serviceId, day],
      )
    ).rows;
    return rows.map(view);
  }

  // ---------- действия оператора и клиента ----------
  cancel(orderId: number, actor: Actor, reason: string, actorId?: number) {
    return this.act(orderId, async (db, o) => {
      await this.move(db, orderId, State.CANCELLED, actor, { actorId, reason });
      await db.query('UPDATE orders SET cancel_reason=$2, cancelled_by=$3, finished_at=now() WHERE id=$1', [orderId, reason, actor]);
      if (o.driver_id != null) await this.freeDriver(db, o.driver_id, orderId);
    });
  }

  /** Ручное назначение оператором. */
  assign(orderId: number, driverId: number, operatorId?: number) {
    return this.act(orderId, async (db, o) => {
      if (o.driver_id === driverId && o.state !== State.OFFERED) throw new ConflictException('этот водитель уже назначен');
      if (o.driver_id != null && o.driver_id !== driverId) {
        await this.move(db, orderId, State.SEARCHING, Actor.OPERATOR, { actorId: operatorId, reason: 'снят оператором' });
        await this.freeDriver(db, o.driver_id, orderId);
      }
      if (o.driver_id !== driverId) await this.reserveDriver(db, driverId, orderId, o.group_id);
      await this.move(db, orderId, State.ASSIGNED, Actor.OPERATOR, { actorId: operatorId, driverId });
      await db.query('UPDATE orders SET assigned_at = now() WHERE id=$1', [orderId]);
    });
  }

  /** Повторный поиск для заказов, которым не нашлось водителя (вызывается по таймеру и при выходе водителя на линию). */
  async redispatch(serviceId: number): Promise<number> {
    const ids = (await this.db.query(`SELECT id FROM orders WHERE service_id=$1 AND state='searching' ORDER BY created_at`, [serviceId])).rows.map((r) => Number(r.id));
    let offered = 0;
    for (const id of ids) {
      const got = await this.db.tx(async (db) => {
        const o = await this.lock(db, id);
        return o.state === State.SEARCHING && (await this.dispatch(db, id)) ? 1 : 0;
      });
      if (got) await this.announce(id);
      offered += got;
    }
    return offered;
  }

  // ---------- чтение ----------
  async get(orderId: number) {
    const o = (
      await this.db.query(
        `SELECT o.*, c.phone AS client_phone, c.name AS client_name, d.full_name AS driver_name, d.callsign AS driver_callsign, d.car AS driver_car
         FROM orders o JOIN clients c ON c.id = o.client_id LEFT JOIN drivers d ON d.id = o.driver_id WHERE o.id=$1`,
        [orderId],
      )
    ).rows[0];
    if (!o) throw new NotFoundException('заказ не найден');
    const events = (await this.db.query('SELECT at, actor, actor_id, from_state, to_state, reason FROM order_events WHERE order_id=$1 ORDER BY id', [orderId])).rows;
    return { ...view(o), events };
  }

  async active(serviceId: number) {
    const rows = (
      await this.db.query(
        `SELECT o.*, c.phone AS client_phone, c.name AS client_name, d.full_name AS driver_name, d.callsign AS driver_callsign, d.car AS driver_car
         FROM orders o JOIN clients c ON c.id = o.client_id LEFT JOIN drivers d ON d.id = o.driver_id
         WHERE o.service_id=$1 AND o.${ACTIVE} ORDER BY o.created_at`,
        [serviceId],
      )
    ).rows;
    return rows.map(view);
  }

  /** Последние заказы службы за двое суток, в том числе завершённые и отменённые: для списка в панели оператора. */
  async recent(serviceId: number, limit = 60) {
    const rows = (
      await this.db.query(
        `SELECT o.*, c.phone AS client_phone, c.name AS client_name, d.full_name AS driver_name, d.callsign AS driver_callsign, d.car AS driver_car
         FROM orders o JOIN clients c ON c.id = o.client_id LEFT JOIN drivers d ON d.id = o.driver_id
         WHERE o.service_id=$1 AND (o.${ACTIVE} OR o.id IN (SELECT id FROM orders WHERE service_id=$1 AND created_at > now() - interval '2 days' AND NOT ${ACTIVE} ORDER BY id DESC LIMIT $2))
         ORDER BY o.id DESC`,
        [serviceId, Math.min(Math.max(limit, 1), 200)],
      )
    ).rows;
    return rows.map(view); // все заказы в работе (сколько бы их ни было) и последние завершённые
  }

  /** Свободные заказы группы: «эфир», из которого водитель может взять заказ сам. */
  async air(groupIds: number | number[], from?: { lat: number | null; lon: number | null }) {
    const ids = Array.isArray(groupIds) ? groupIds : [groupIds];
    const rows = (
      await this.db.query(
        `SELECT o.id, o.group_id, o.pickup_text, o.pickup_lat, o.pickup_lon, o.dest_text, o.dest_lat, o.dest_lon, o.pay_method, o.pickup_at, o.estimate, o.required_attrs, o.created_at, g.dispatch
         FROM orders o JOIN crew_groups g ON g.id = o.group_id WHERE o.group_id = ANY($1) AND o.state='searching' ORDER BY o.created_at`,
        [ids],
      )
    ).rows;
    return rows
      .map((r) => ({ r, distanceM: from?.lat != null && from.lon != null && r.pickup_lat != null ? Math.round(haversineM(from.lat, from.lon, r.pickup_lat, r.pickup_lon)) : null }))
      .filter(({ r, distanceM }) => distanceM == null || distanceM <= ({ ...DISPATCH_DEFAULTS, ...(r.dispatch ?? {}) }).air_radius_m)
      .map(({ r, distanceM }) => ({ id: Number(r.id), groupId: r.group_id, pickup: r.pickup_text, lat: r.pickup_lat, lon: r.pickup_lon, destination: r.dest_text, estimate: r.estimate == null ? null : Number(r.estimate), requiredAttrs: r.required_attrs, payMethod: r.pay_method, pickupAt: r.pickup_at,
        // длина поездки по прямой с поправкой на дороги: водителю важно, куда и как далеко везти
        tripM: r.pickup_lat != null && r.dest_lat != null ? Math.round(haversineM(r.pickup_lat, r.pickup_lon, r.dest_lat, r.dest_lon) * ROAD_FACTOR) : null, distanceM, createdAt: r.created_at }));
  }

  /** Свободные заказы не дальше radiusM от точки, где водитель закончит поездку: их можно взять следующими. distanceM — от этой точки. */
  async airNear(groupIds: number[], to: { lat: number; lon: number }) {
    const list = await this.air(groupIds, to);
    const limits = new Map((await this.db.query('SELECT id, dispatch FROM crew_groups WHERE id = ANY($1)', [groupIds])).rows.map((g) => [g.id as number, ({ ...DISPATCH_DEFAULTS, ...(g.dispatch ?? {}) }).next_radius_m]));
    return list.filter((a) => a.distanceM != null && a.distanceM <= (limits.get(a.groupId) ?? 0));
  }

  // ---------- внутреннее ----------
  private async act(orderId: number, fn: (db: Db, order: any) => Promise<void>) {
    let before: number | null = null;
    try {
      await this.db.tx(async (db) => {
        const order = await this.lock(db, orderId);
        before = order.driver_id;
        await fn(db, order);
      });
    } catch (e) {
      if (e instanceof TransitionError) throw new ConflictException(e.message);
      throw e;
    }
    return this.announce(orderId, before);
  }

  /** Рассылает новое состояние заказа операторам службы, водителю заказа и тому, с кого заказ сняли. */
  private async announce(orderId: number, previousDriver: number | null = null) {
    const order = await this.get(orderId);
    const driverIds = [...new Set([order.driver?.id, previousDriver].filter((x): x is number => x != null))];
    this.notifier.order({ serviceId: order.serviceId, driverIds, airGroupId: order.state === State.SEARCHING ? order.groupId : null, order });
    return order;
  }

  /** Служба заказа: по ней проверяется, что оператор работает со своими заказами. */
  async serviceOf(orderId: number): Promise<number> {
    const r = (await this.db.query('SELECT service_id FROM orders WHERE id=$1', [orderId])).rows[0];
    if (!r) throw new NotFoundException('заказ не найден');
    return r.service_id;
  }

  /** Снимает предложения, на которые водитель не ответил за отведённое время, и предлагает заказ следующему. */
  async expireOffers(defaultS = DISPATCH_DEFAULTS.offer_timeout_s): Promise<number> {
    const rows = (
      await this.db.query(
        `SELECT o.id, o.driver_id FROM orders o JOIN crew_groups g ON g.id = o.group_id
         WHERE o.state='offered' AND o.offered_at < now() - make_interval(secs => COALESCE((g.dispatch->>'offer_timeout_s')::int, $1))`,
        [defaultS],
      )
    ).rows;
    let n = 0;
    for (const r of rows) {
      const done = await this.db.tx(async (db) => {
        const o = await this.lock(db, Number(r.id));
        if (o.state !== State.OFFERED || o.driver_id !== r.driver_id) return false;
        await this.move(db, o.id, State.SEARCHING, Actor.SYSTEM, { reason: 'водитель не ответил' });
        await this.freeDriver(db, r.driver_id, Number(o.id));
        await this.dispatch(db, o.id);
        return true;
      });
      if (done) {
        n++;
        await this.announce(Number(r.id), r.driver_id);
      }
    }
    return n;
  }

  private async lock(db: Db, orderId: number) {
    const o = (await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [orderId])).rows[0];
    if (!o) throw new NotFoundException('заказ не найден');
    return o;
  }

  private own(o: any, driverId: number) {
    if (o.driver_id !== driverId) throw new ConflictException('заказ назначен другому водителю');
  }

  /** Проводит переход через правила ядра и записывает его в заказ и журнал. */
  private async move(db: Db, orderId: number, to: State, actor: Actor, opts: { actorId?: number; reason?: string; driverId?: number } = {}) {
    const row = (await db.query('SELECT state, driver_id, refused_by FROM orders WHERE id=$1 FOR UPDATE', [orderId])).rows[0];
    const order = new Order(orderId);
    order.state = row.state as State;
    order.driverId = row.driver_id ?? undefined;
    for (const id of row.refused_by as number[]) order.refusedBy.add(id);
    const ev = order.move(to, actor, Date.now() / 1000, { reason: opts.reason, driverId: opts.driverId });
    await db.query('UPDATE orders SET state=$2, driver_id=$3, refused_by=$4 WHERE id=$1', [orderId, order.state, order.driverId ?? null, [...order.refusedBy]]);
    // водитель, которого касается событие: новый при предложении и назначении, прежний при отказе и снятии
    const eventDriver = order.driverId ?? row.driver_id ?? null;
    await db.query('INSERT INTO order_events (order_id, actor, actor_id, from_state, to_state, reason, driver_id) VALUES ($1,$2,$3,$4,$5,$6,$7)', [orderId, actor, opts.actorId ?? null, ev.from, ev.to, opts.reason ?? null, eventDriver]);
  }

  /**
   * Предлагает заказ одному водителю: ближайшему в радиусе группы, у которого есть нужные атрибуты.
   * Если подходящих нет или заказ уже предлагали положенное число раз, он остаётся в эфире.
   */
  private async dispatch(db: Db, orderId: number): Promise<boolean> {
    const o = (
      await db.query(
        `SELECT o.group_id, o.pickup_lat, o.pickup_lon, o.refused_by, o.required_attrs, o.offers_count, g.dispatch
         FROM orders o JOIN crew_groups g ON g.id = o.group_id WHERE o.id=$1`,
        [orderId],
      )
    ).rows[0];
    if (o.pickup_lat == null || o.pickup_lon == null) return false; // адрес без координат: назначает оператор или берут из эфира
    const rules = { ...DISPATCH_DEFAULTS, ...(o.dispatch ?? {}) };
    if (o.offers_count >= rules.max_offers) return false;
    const drivers = (
      await db.query(
        `SELECT id, lat, lon, group_id, priority, balance, attributes FROM drivers
         WHERE EXISTS (SELECT 1 FROM driver_takes x WHERE x.driver_id = drivers.id AND x.group_id=$1)
           AND active AND online AND NOT on_break AND busy_order_id IS NULL AND lat IS NOT NULL
           AND seen_at > now() - interval '3 minutes' FOR UPDATE SKIP LOCKED`,
        [o.group_id],
      )
    ).rows;
    const candidates: Candidate[] = drivers.map((d) => ({ driverId: d.id, lat: d.lat, lon: d.lon, groupId: o.group_id, priority: d.priority, balance: Number(d.balance), attributes: d.attributes }));
    const best = rank([o.pickup_lat, o.pickup_lon], o.group_id, candidates, {
      excluded: o.refused_by,
      required: o.required_attrs,
      config: { minBalance: rules.min_balance, maxRadiusM: rules.radius_m },
    })[0];
    if (!best) return this.dispatchNext(db, orderId, o, rules);
    await db.query('UPDATE drivers SET busy_order_id=$2 WHERE id=$1', [best.candidate.driverId, orderId]);
    await this.move(db, orderId, State.OFFERED, Actor.SYSTEM, { driverId: best.candidate.driverId });
    await db.query('UPDATE orders SET offered_at = now(), offers_count = offers_count + 1 WHERE id=$1', [orderId]);
    return true;
  }

  /** Свободных рядом нет: заказ предлагается водителю, который вот-вот довезёт клиента и окажется рядом с точкой подачи. */
  private async dispatchNext(db: Db, orderId: number, o: any, rules: Rules): Promise<boolean> {
    if (!(rules.next_radius_m > 0)) return false;
    const rows = (
      await db.query(
        `SELECT d.id, d.lat, d.lon, c.dest_lat, c.dest_lon FROM drivers d JOIN orders c ON c.id = d.busy_order_id
         WHERE EXISTS (SELECT 1 FROM driver_takes x WHERE x.driver_id = d.id AND x.group_id=$1)
           AND d.active AND d.online AND d.app_next AND d.next_order_id IS NULL AND c.state='in_trip' AND c.dest_lat IS NOT NULL AND d.lat IS NOT NULL
           AND d.seen_at > now() - interval '3 minutes' AND d.balance >= $2 AND d.attributes @> $3::text[] AND NOT (d.id = ANY($4::int[]))
         FOR UPDATE OF d SKIP LOCKED`,
        [o.group_id, rules.min_balance, o.required_attrs, o.refused_by],
      )
    ).rows;
    const best = rows
      .map((d) => ({ id: d.id as number, left: haversineM(d.lat, d.lon, d.dest_lat, d.dest_lon), off: haversineM(d.dest_lat, d.dest_lon, o.pickup_lat, o.pickup_lon) }))
      .filter((d) => d.left <= rules.next_from_m && d.off <= rules.next_radius_m)
      .sort((a, b) => a.left + a.off - b.left - b.off)[0];
    if (!best) return false;
    await db.query('UPDATE drivers SET next_order_id=$2 WHERE id=$1', [best.id, orderId]);
    await this.move(db, orderId, State.OFFERED, Actor.SYSTEM, { driverId: best.id });
    await db.query('UPDATE orders SET offered_at = now(), offers_count = offers_count + 1 WHERE id=$1', [orderId]);
    return true;
  }

  /** По таймеру: водители подъезжают к точке Б, а рядом ждёт заказ, которому никого не нашлось. */
  async offerNext(): Promise<number> {
    const near = (
      await this.db.query(
        `SELECT s.id, s.pickup_lat, s.pickup_lon, d.lat, d.lon, c.dest_lat, c.dest_lon, g.dispatch
         FROM drivers d JOIN orders c ON c.id = d.busy_order_id AND c.state='in_trip' AND c.dest_lat IS NOT NULL
         JOIN driver_takes x ON x.driver_id = d.id JOIN orders s ON s.group_id = x.group_id AND s.state='searching' AND s.pickup_lat IS NOT NULL
         JOIN crew_groups g ON g.id = s.group_id
         WHERE d.active AND d.online AND d.app_next AND d.next_order_id IS NULL AND d.lat IS NOT NULL ORDER BY s.created_at`,
      )
    ).rows.filter((r) => {
      const rules = { ...DISPATCH_DEFAULTS, ...(r.dispatch ?? {}) };
      return haversineM(r.lat, r.lon, r.dest_lat, r.dest_lon) <= rules.next_from_m && haversineM(r.dest_lat, r.dest_lon, r.pickup_lat, r.pickup_lon) <= rules.next_radius_m;
    });
    let n = 0;
    for (const id of new Set(near.map((r) => Number(r.id)))) {
      const got = await this.db.tx(async (db) => (await this.lock(db, id)).state === State.SEARCHING && (await this.dispatch(db, id)));
      if (got) { n++; await this.announce(id); }
    }
    return n;
  }

  private async rules(db: Db, groupId: number): Promise<Rules> {
    const g = (await db.query('SELECT dispatch FROM crew_groups WHERE id=$1', [groupId])).rows[0];
    return { ...DISPATCH_DEFAULTS, ...(g?.dispatch ?? {}) };
  }

  private async reserveDriver(db: Db, driverId: number, orderId: number, groupId: number, fromAir = false) {
    const d = (await db.query('SELECT group_id, online, on_break, break_reason, busy_order_id, next_order_id, active, attributes, balance, lat, lon FROM drivers WHERE id=$1 FOR UPDATE', [driverId])).rows[0];
    if (!d || !d.active) throw new NotFoundException('водитель не найден');
    const extra = (await db.query('SELECT 1 FROM driver_takes WHERE driver_id=$1 AND group_id=$2', [driverId, groupId])).rowCount;
    if (!extra) throw new ConflictException('водитель из другой группы');
    const rules = await this.rules(db, groupId);
    if (Number(d.balance) < rules.min_balance) throw new ConflictException(`баланс ниже ${rules.min_balance}: пополните счёт`);
    const ord = (await db.query('SELECT required_attrs, pickup_lat, pickup_lon FROM orders WHERE id=$1', [orderId])).rows[0];
    const asNext = d.busy_order_id != null && Number(d.busy_order_id) !== orderId;
    if (fromAir && !asNext && ord.pickup_lat != null && d.lat != null && haversineM(d.lat, d.lon, ord.pickup_lat, ord.pickup_lon) > rules.air_radius_m) {
      throw new ConflictException('заказ слишком далеко');
    }
    const need = ord.required_attrs as string[];
    const missing = need.filter((a) => !(d.attributes as string[]).includes(a));
    if (missing.length) throw new ConflictException(`у водителя нет: ${missing.join(', ')}`);
    if (asNext) {
      if (Number(d.next_order_id) === orderId) return;
      if (d.next_order_id != null) throw new ConflictException('следующий заказ уже есть');
      const cur = (await db.query('SELECT state, dest_lat, dest_lon FROM orders WHERE id=$1', [d.busy_order_id])).rows[0];
      if (cur?.state !== State.IN_TRIP) throw new ConflictException('водитель занят другим заказом');
      // оператор решает сам; водитель из эфира берёт следующим только заказ у точки, где он закончит
      if (fromAir && !(ord.pickup_lat != null && cur.dest_lat != null && haversineM(cur.dest_lat, cur.dest_lon, ord.pickup_lat, ord.pickup_lon) <= rules.next_radius_m))
        throw new ConflictException(`следующим можно взять заказ не дальше ${rules.next_radius_m} м от точки, где вы закончите`);
      await db.query('UPDATE drivers SET next_order_id=$2 WHERE id=$1', [driverId, orderId]);
      return;
    }
    if (fromAir && d.on_break) throw new ConflictException('у вас перерыв: вернитесь на линию');
    if (d.on_break && d.break_reason === 'delivery') throw new ConflictException('водитель везёт заказ доставки');
    await db.query('UPDATE drivers SET busy_order_id=$2 WHERE id=$1', [driverId, orderId]);
  }

  /** Заказ больше не за водителем. Если это был текущий, на его место встаёт следующий, взятый во время поездки. */
  private async freeDriver(db: Db, driverId: number, orderId: number) {
    await db.query(
      `UPDATE drivers SET busy_order_id = CASE WHEN busy_order_id = $2 THEN next_order_id ELSE busy_order_id END,
                          next_order_id = CASE WHEN busy_order_id = $2 OR next_order_id = $2 THEN NULL ELSE next_order_id END
       WHERE id=$1 AND (busy_order_id = $2 OR next_order_id = $2)`,
      [driverId, orderId],
    );
    // следующий стал текущим: время на отказ от него идёт с этой минуты, а не с той, когда он был взят в поездке
    await db.query(`UPDATE orders o SET assigned_at = now() FROM drivers d WHERE d.id=$1 AND o.id = d.busy_order_id AND o.state='assigned' AND o.id <> $2`, [driverId, orderId]);
  }

  /** «На месте» и «поехали» относятся к текущему заказу: следующий ждёт, пока закончится поездка. */
  private async current(db: Db, driverId: number, orderId: number) {
    const d = (await db.query('SELECT next_order_id FROM drivers WHERE id=$1', [driverId])).rows[0];
    if (d?.next_order_id != null && Number(d.next_order_id) === orderId) throw new ConflictException('сначала закончите текущий заказ');
  }

  private async ledger(db: Db, driverId: number, amount: number, kind: string, orderId: number, note: string) {
    await db.query('INSERT INTO driver_ledger (driver_id, amount, kind, order_id, note) VALUES ($1,$2,$3,$4,$5)', [driverId, amount, kind, orderId, note]);
    await db.query('UPDATE drivers SET balance = balance + $2 WHERE id=$1', [driverId, amount]);
  }

  private async tariff(db: Db, tariffId: number): Promise<Tariff> {
    const row = (await db.query('SELECT params FROM tariffs WHERE id=$1', [tariffId])).rows[0];
    if (!row) throw new NotFoundException('тариф не найден');
    return tariffFromJson(row.params);
  }

  /** Доплаты заказа и те атрибуты, которые обязаны быть у водителя. */
  private async attributeSurcharges(db: Db, serviceId: number, names: string[]): Promise<{ surcharges: Surcharge[]; required: string[] }> {
    if (!names.length) return { surcharges: [], required: [] };
    const rows = (await db.query('SELECT name, amount, percent, requires_driver FROM attributes WHERE service_id=$1 AND active AND name = ANY($2)', [serviceId, names])).rows;
    const missing = names.filter((n) => !rows.some((r) => r.name === n));
    if (missing.length) throw new BadRequestException(`неизвестные атрибуты: ${missing.join(', ')}`);
    return {
      surcharges: rows.map((r) => ({ name: r.name, amount: Number(r.amount), percent: Number(r.percent) })),
      required: rows.filter((r) => r.requires_driver).map((r) => r.name),
    };
  }
}

const n = (v: unknown) => (v == null ? null : Number(v));

function view(o: any) {
  return {
    id: Number(o.id),
    serviceId: o.service_id as number,
    groupId: o.group_id as number,
    state: o.state as State,
    source: o.source,
    client: { phone: o.client_phone === 'street' ? '' : o.client_phone, name: o.client_name },
    contactPhone: o.contact_phone,
    passenger: o.passenger,
    pickup: { text: o.pickup_text, lat: o.pickup_lat, lon: o.pickup_lon },
    destination: o.dest_text ? { text: o.dest_text, lat: o.dest_lat, lon: o.dest_lon } : null,
    comment: o.comment,
    surcharges: o.surcharges,
    requiredAttrs: o.required_attrs as string[],
    driver: o.driver_id == null ? null : { id: o.driver_id, name: o.driver_name, callsign: o.driver_callsign, car: o.driver_car },
    estimate: n(o.estimate),
    total: n(o.total),
    receipt: o.receipt,
    meter: o.meter,
    payMethod: o.pay_method,
    payStatus: o.pay_status as string,
    appTotal: n(o.app_total),
    needsReview: o.needs_review,
    reviewReasons: o.review_reasons as string[],
    cancelReason: o.cancel_reason,
    createdAt: o.created_at,
    pickupAt: o.pickup_at,
    assignedAt: o.assigned_at,
    arrivedAt: o.arrived_at,
    startedAt: o.started_at,
    tariffId: o.tariff_id as number,
    continuesOrderId: n(o.continues_order_id),
    finishedAt: o.finished_at,
  };
}
