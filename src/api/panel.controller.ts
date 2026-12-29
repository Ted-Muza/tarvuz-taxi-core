import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { activeTimeSurcharges, calculate, tariffFromJson } from '../core';
import { AuditService } from '../taxi/audit.service';
import { Roles, Who } from '../auth/auth.guard';
import { AuthService, Principal } from '../auth/auth.service';
import { DbService } from '../db/db.service';
import { DriversService } from '../taxi/drivers.service';
import { OrdersService, estimateTrip, normPhone } from '../taxi/orders.service';
import { PushService } from '../taxi/push.service';
import { RoutingService } from '../taxi/routing.service';

/** Запросы для панели оператора и администратора и для окна водителя. */
@Controller()
export class PanelController {
  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly orders: OrdersService,
    private readonly drivers: DriversService,
    private readonly audit: AuditService,
    private readonly routing: RoutingService,
    private readonly push: PushService,
  ) {}

  private service(who: Principal, q?: string | number): number {
    const id = Number(q ?? who.serviceId ?? 1);
    if (!Number.isInteger(id) || id <= 0) throw new BadRequestException('неверная служба');
    if (who.serviceId != null && who.serviceId !== id) throw new BadRequestException('чужая служба');
    return id;
  }

  /** Справочники для форм: службы, группы экипажей с тарифами, доплаты (атрибуты). */
  @Roles('operator', 'partner')
  @Get('catalog')
  async catalog(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    const id = this.service(who, serviceId);
    const services = (await this.db.query('SELECT id, name FROM services WHERE active AND ($1::int IS NULL OR id=$1) ORDER BY id', [who.serviceId])).rows;
    const groups = (await this.db.query('SELECT g.id, g.name, g.kind, g.level, t.code AS tariff, t.name AS tariff_name FROM crew_groups g JOIN tariffs t ON t.id=g.tariff_id WHERE g.service_id=$1 ORDER BY g.level, g.id', [id])).rows;
    const attributes = (await this.db.query('SELECT name, name_uz, amount, percent, requires_driver FROM attributes WHERE service_id=$1 AND active ORDER BY requires_driver, name', [id])).rows.map((a) => ({ name: a.name, nameUz: a.name_uz, amount: Number(a.amount), percent: Number(a.percent), requiresDriver: a.requires_driver }));
    const c = (await this.db.query('SELECT settings FROM services WHERE id=$1', [id])).rows[0]?.settings?.center;
    return { serviceId: id, services, groups, attributes, map: { pmtiles: process.env.MAP_PMTILES_URL ?? 'https://tarvuz-maps.tedmuza013.workers.dev/uzbekistan.pmtiles', center: c ? [c.lat, c.lon] : [40.8087, 69.1988] } };
  }

  /** Примерная стоимость до создания заказа: по прямой между точками с поправкой на дороги, по тарифу группы и выбранным доплатам. */
  @Roles('operator', 'partner')
  @Post('orders-estimate')
  async estimate(@Who() who: Principal, @Body() b: { serviceId?: number; groupId: number; pickup: { lat: number; lon: number }; destination: { lat: number; lon: number }; attributes?: string[]; pickupAt?: string }) {
    const serviceId = this.service(who, b?.serviceId);
    const g = (await this.db.query('SELECT t.params FROM crew_groups g JOIN tariffs t ON t.id=g.tariff_id WHERE g.id=$1 AND g.service_id=$2', [Number(b?.groupId), serviceId])).rows[0];
    if (!g) throw new BadRequestException('группа не найдена');
    const nums = [b?.pickup?.lat, b?.pickup?.lon, b?.destination?.lat, b?.destination?.lon].map(Number);
    if (nums.some((n) => !Number.isFinite(n))) throw new BadRequestException('нужны координаты обеих точек');
    const attrs = (await this.db.query('SELECT name, amount, percent FROM attributes WHERE service_id=$1 AND name = ANY($2)', [serviceId, b.attributes ?? []])).rows.map((a) => ({ name: a.name, amount: Number(a.amount), percent: Number(a.percent) }));
    const tariff = tariffFromJson(g.params);
    const r = await this.routing.route({ lat: nums[0], lon: nums[1] }, { lat: nums[2], lon: nums[3] });
    const at = b.pickupAt && !Number.isNaN(new Date(b.pickupAt).getTime()) ? new Date(b.pickupAt) : new Date();
    const trip = estimateTrip(tariff, { lat: nums[0], lon: nums[1] }, { lat: nums[2], lon: nums[3] }, r.km, r.approx ? undefined : r.line);
    const receipt = calculate(tariff, trip, [...activeTimeSurcharges(tariff, at), ...attrs]);
    const countryKm = (trip.segments ?? []).filter((x) => x.zone === 'country').reduce((x, y) => x + y.km, 0);
    return { km: Math.round(r.km * 10) / 10, countryKm: Math.round(countryKm * 10) / 10, minutes: r.minutes, approx: r.approx, line: r.line, total: receipt.total, receipt };
  }

  /** Тарифы службы с параметрами: для страницы «Тарифы». */
  @Roles('operator', 'partner')
  @Get('tariffs-full')
  async tariffsFull(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    return (await this.db.query('SELECT id, code, name, params FROM tariffs WHERE service_id=$1 AND active ORDER BY id', [this.service(who, serviceId)])).rows;
  }

  /** Проверка тарифа на примере до сохранения: сколько выйдет поездка на столько-то км с таким-то ожиданием. */
  @Roles('operator', 'partner')
  @Post('tariffs-check')
  check(@Body() b: { params: any; km: number; waitMin?: number }) {
    try {
      return calculate(tariffFromJson(b?.params), { cityKm: Math.max(0, Number(b?.km) || 0), waitMin: Math.max(0, Number(b?.waitMin) || 0) });
    } catch {
      throw new BadRequestException('тариф не считается: проверьте числа');
    }
  }

  /** Изменить параметры тарифа: только администратор. Новые заказы считаются по новым числам сразу. */
  @Roles()
  @Post('tariffs/:id')
  async saveTariff(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { params: any }) {
    const row = (await this.db.query('SELECT service_id, params FROM tariffs WHERE id=$1', [id])).rows[0];
    if (!row) throw new BadRequestException('тариф не найден');
    this.service(who, row.service_id);
    const p = b?.params;
    const money = (v: unknown) => Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 10_000_000;
    const zoneOk = (z: any) => z && money(z.min_cost) && money(z.boarding) && money(z.price_after) && Array.isArray(z.steps ?? []) && (z.steps ?? []).every((s: any) => money(s.price) && Number(s.up_to_km) > 0);
    if (!p || !zoneOk(p.city) || !zoneOk(p.country) || ![p.free_wait_min, p.wait_price_min, p.stop_price_min].every(money) || !(Number(p.round_to) >= 1)) throw new BadRequestException('в тарифе есть неверные числа');
    if (p.city_polygon != null) {
      // граница города: от 3 до 400 точек [широта, долгота]; пустой список убирает границу
      if (!Array.isArray(p.city_polygon) || p.city_polygon.length > 400 || p.city_polygon.some((x: any) => !Array.isArray(x) || !(Math.abs(Number(x[0])) <= 90) || !(Math.abs(Number(x[1])) <= 180))) throw new BadRequestException('граница города задана неверно');
      if (p.city_polygon.length < 3) delete p.city_polygon;
    }
    try {
      calculate(tariffFromJson(p), { cityKm: 3, waitMin: 5 });
    } catch {
      throw new BadRequestException('тариф не считается: проверьте числа');
    }
    await this.db.query('UPDATE tariffs SET params=$2 WHERE id=$1', [id, JSON.stringify(p)]);
    await this.audit.log(who, 'tariff_save', 'tariff', id, { before: row.params, after: p });
    return { ok: true };
  }

  /** Последние заказы службы, в том числе завершённые. */
  @Roles('operator', 'partner')
  @Get('orders-recent')
  recent(@Who() who: Principal, @Query('serviceId') serviceId?: string, @Query('limit') limit?: string) {
    // limit: сколько завершённых показывать (все заказы в работе приходят всегда); окно заказов оператора просит 200
    const n = Number(limit);
    return this.orders.recent(this.service(who, serviceId), Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined);
  }

  /** Завести водителя: только администратор. Пароль выдаёт администратор, водитель потом может его сменить. */
  @Roles()
  @Post('drivers')
  async createDriver(@Who() who: Principal, @Body() b: { serviceId?: number; groupId: number; fullName: string; phone: string; callsign?: string; car?: string; password: string }) {
    const serviceId = this.service(who, b?.serviceId);
    if (!b?.fullName?.trim()) throw new BadRequestException('не указано имя');
    if (!b?.groupId) throw new BadRequestException('не указана группа');
    const phone = normPhone(b.phone);
    const group = (await this.db.query('SELECT id FROM crew_groups WHERE id=$1 AND service_id=$2', [b.groupId, serviceId])).rows[0];
    if (!group) throw new BadRequestException('группа не найдена');
    if (String(b.password ?? '').length < 8) throw new BadRequestException('пароль не короче 8 символов');
    let id: number;
    try {
      id = (await this.db.query('INSERT INTO drivers (service_id, group_id, full_name, phone, callsign, car) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [serviceId, b.groupId, b.fullName.trim(), phone, b.callsign?.trim() || null, b.car?.trim() || null])).rows[0].id;
    } catch (e) {
      if ((e as { code?: string })?.code === '23505') throw new BadRequestException('водитель с таким телефоном уже есть');
      throw e;
    }
    await this.auth.setDriverPassword(id, b.password);
    return { id, phone };
  }

  /** Новый пароль водителю: только администратор. */
  @Roles()
  @Post('drivers/password')
  async driverPassword(@Body() b: { driverId: number; password: string }) {
    await this.auth.setDriverPassword(Number(b?.driverId), String(b?.password ?? ''));
    return { ok: true };
  }

  /** Сотрудники службы: только администратор. */
  @Roles()
  @Get('staff')
  async staff(@Who() who: Principal) {
    return (await this.db.query('SELECT id, login, role, service_id, full_name, active FROM staff WHERE ($1::int IS NULL OR service_id=$1) ORDER BY id', [who.serviceId])).rows;
  }

  @Roles()
  @Post('staff')
  async createStaff(@Who() who: Principal, @Body() b: { login: string; password: string; role: 'operator' | 'partner' | 'admin'; fullName?: string; serviceId?: number }) {
    if (!['operator', 'partner', 'admin'].includes(b?.role)) throw new BadRequestException('роль: operator, partner или admin');
    if (!b?.login?.trim()) throw new BadRequestException('не указан логин');
    const serviceId = b.role === 'admin' ? who.serviceId : this.service(who, b?.serviceId);
    try {
      return { id: await this.auth.createStaff(b.login, String(b.password ?? ''), b.role, serviceId, b.fullName ?? '') };
    } catch (e) {
      if ((e as { code?: string })?.code === '23505') throw new BadRequestException('такой логин уже есть');
      throw new BadRequestException((e as Error).message);
    }
  }

  /** Закрытые заказы водителя, новые сверху: сколько заплатил клиент и сколько осталось водителю после комиссии и налога. */
  @Roles('driver')
  @Get('drivers/me/orders')
  async myOrders(@Who() who: Principal, @Query('before') before?: string) {
    const rows = (
      await this.db.query(
        `SELECT o.id, o.state, o.finished_at, o.pickup_text, o.dest_text, o.total, o.group_id, o.pay_method, (o.meter->>'totalKm')::numeric AS km, o.cancel_reason,
                COALESCE((SELECT sum(l.amount) FROM driver_ledger l WHERE l.order_id = o.id AND l.driver_id = $1 AND l.kind IN ('commission','bonus','tax')), 0) AS fee
         FROM orders o WHERE o.driver_id=$1 AND o.state IN ('done','cancelled','no_show') AND o.finished_at IS NOT NULL AND ($2::bigint IS NULL OR o.id < $2)
         ORDER BY o.finished_at DESC LIMIT 30`,
        [who.id, before && /^\d+$/.test(before) ? before : null],
      )
    ).rows;
    return rows.map((o) => ({
      id: Number(o.id), state: o.state, at: o.finished_at, pickup: o.pickup_text, destination: o.dest_text, groupId: o.group_id, payMethod: o.pay_method, reason: o.cancel_reason,
      total: o.total == null ? null : Number(o.total), net: o.total == null ? null : Number(o.total) + Number(o.fee), km: o.km == null ? null : Number(o.km),
    }));
  }

  /** Адрес телефона водителя для push: приложение сообщает его с выходом на линию. */
  @Roles('driver')
  @Post('drivers/me/device')
  async device(@Who() who: Principal, @Body() b: { token?: string }) {
    await this.push.addDevice(who.id, this.pushToken(b));
    return { ok: true };
  }

  @Roles('driver')
  @Post('drivers/me/device/forget')
  async forgetDevice(@Who() who: Principal, @Body() b: { token?: string }) {
    await this.push.forgetDevice(who.id, this.pushToken(b));
    return { ok: true };
  }

  private pushToken(b: { token?: string }): string {
    const t = typeof b?.token === 'string' ? b.token.trim() : '';
    if (t.length < 20 || t.length > 4096 || /\s/.test(t)) throw new BadRequestException('не похоже на адрес телефона');
    return t;
  }

  /** Последние семь дней водителя по времени Ташкента: сколько заказов, сколько заплатили клиенты и сколько осталось ему. */
  @Roles('driver')
  @Get('drivers/me/week')
  async myWeek(@Who() who: Principal) {
    const rows = (
      await this.db.query(
        `WITH days AS (SELECT ((now() AT TIME ZONE 'Asia/Tashkent')::date - g) AS day FROM generate_series(0, 6) g)
         SELECT to_char(days.day, 'YYYY-MM-DD') AS day, count(o.id) AS n, COALESCE(sum(o.total), 0) AS total,
                COALESCE(sum((SELECT sum(l.amount) FROM driver_ledger l WHERE l.order_id = o.id AND l.driver_id = $1 AND l.kind IN ('commission','bonus','tax'))), 0) AS fee
         FROM days LEFT JOIN orders o ON o.driver_id=$1 AND o.state='done' AND (o.finished_at AT TIME ZONE 'Asia/Tashkent')::date = days.day
         GROUP BY days.day ORDER BY days.day`,
        [who.id],
      )
    ).rows;
    return rows.map((r) => ({ date: r.day as string, orders: Number(r.n), total: Number(r.total), net: Number(r.total) + Number(r.fee) }));
  }

  /** Водитель о себе: состояние, баланс, текущий заказ и свободные заказы группы (эфир). */
  @Roles('driver')
  @Get('drivers/me')
  async me(@Who() who: Principal, @Query('next') appNext?: string) {
    const d = (await this.db.query('SELECT app_next, id, full_name, callsign, car, phone, group_id, online, on_break, break_reason, busy_order_id, next_order_id, balance, rating, courier_access, courier_on, lat, lon FROM drivers WHERE id=$1', [who.id])).rows[0];
    // приложение умеет показывать следующий заказ: с этой минуты он ему предлагается
    if (appNext === '1' && !d.app_next) await this.db.query('UPDATE drivers SET app_next=true WHERE id=$1', [who.id]);
    const order = d.busy_order_id == null ? null : await this.orders.get(Number(d.busy_order_id));
    const next = d.next_order_id == null ? null : await this.orders.get(Number(d.next_order_id));
    const groups = await this.drivers.takes(who.id);
    const mine = groups.filter((g) => g.on).map((g) => g.id);
    // свободен: весь эфир рядом; везёт клиента: только то, что можно взять следующим у точки Б
    const ends = order?.state === 'in_trip' && !next && order.destination?.lat != null ? { lat: order.destination.lat as number, lon: order.destination.lon as number } : null;
    const air = !d.online || d.on_break ? [] : !order ? await this.orders.air(mine, { lat: d.lat, lon: d.lon }) : ends ? await this.orders.airNear(mine, ends) : [];
    const rule = (await this.db.query('SELECT r.percent, r.fixed, g.name AS group_name, g.dispatch, g.tariff_id FROM crew_groups g JOIN settlement_rules r ON r.id = g.settlement_rule_id WHERE g.id=$1', [d.group_id])).rows[0];
    // сколько осталось на ответ: по правилам группы заказа, она может быть не группой водителя
    const left = async (o: typeof order) => {
      if (o?.state !== 'offered') return null;
      const r = (await this.db.query('SELECT extract(epoch FROM now() - o.offered_at) AS age, g.dispatch FROM orders o JOIN crew_groups g ON g.id = o.group_id WHERE o.id=$1', [o.id])).rows[0];
      return Math.max(0, Math.round(Number(r?.dispatch?.offer_timeout_s ?? 15) - Number(r?.age ?? 0)));
    };
    const offerLeftS = await left(order);
    // тариф заказа (или группы водителя): телефон считает сумму по тем же числам, что и сервер
    const tariff = (await this.db.query('SELECT params FROM tariffs WHERE id=$1', [order?.tariffId ?? rule?.tariff_id])).rows[0]?.params ?? null;
    let refuseLeftS: number | null = null;
    const orderRules = order ? (await this.db.query('SELECT dispatch FROM crew_groups WHERE id=$1', [order.groupId])).rows[0]?.dispatch : null;
    if (order?.state === 'assigned' && order.assignedAt) refuseLeftS = Math.max(0, Math.round(Number(orderRules?.refuse_window_s ?? 300) - (Date.now() - new Date(order.assignedAt).getTime()) / 1000));
    // продолжение поездки: если последний заказ водителя закрыт меньше 20 минут назад и ещё не продолжен
    const last = order
      ? null
      : (
          await this.db.query(
            `SELECT o.id, o.total, o.finished_at FROM orders o WHERE o.driver_id=$1 AND o.state='done' AND o.finished_at > now() - interval '20 minutes'
               AND NOT EXISTS (SELECT 1 FROM orders x WHERE x.continues_order_id = o.id AND x.state <> 'cancelled') ORDER BY o.finished_at DESC LIMIT 1`,
            [who.id],
          )
        ).rows[0];
    const today = (
      await this.db.query(
        `SELECT count(*) AS n, COALESCE(sum(total), 0) AS total FROM orders WHERE driver_id=$1 AND state='done'
           AND finished_at >= ((now() AT TIME ZONE 'Asia/Tashkent')::date::timestamp AT TIME ZONE 'Asia/Tashkent')`,
        [who.id],
      )
    ).rows[0];
    const shift = d.online ? (await this.db.query('SELECT started_at FROM driver_sessions WHERE driver_id=$1 AND ended_at IS NULL', [who.id])).rows[0] : null;
    return {
      id: d.id, name: d.full_name, callsign: d.callsign, car: d.car, phone: d.phone, online: d.online, balance: Number(d.balance),
      group: rule?.group_name ?? null, commissionPercent: Number(rule?.percent ?? 0), commissionFixed: Number(rule?.fixed ?? 0), minBalance: Number(rule?.dispatch?.min_balance ?? -5000),
      position: d.lat == null ? null : { lat: d.lat, lon: d.lon }, order, offerLeftS, refuseLeftS, air, tariff,
      rating: Number(d.rating), onlineSince: shift?.started_at ?? null, groups, onBreak: d.on_break, breakReason: d.break_reason, courierAccess: d.courier_access, courierOn: d.courier_access && d.courier_on,
      next, nextLeftS: await left(next), nextRadiusM: ends ? Number(orderRules?.next_radius_m ?? 500) : null,
      canContinue: last ? { id: Number(last.id), total: Number(last.total), finishedAt: last.finished_at } : null,
      // для продолжения закрытого заказа: участки прежней поездки, с которых продолжается цена километра
      continuesSegments: order?.continuesOrderId != null ? ((await this.db.query('SELECT meter FROM orders WHERE id=$1', [order.continuesOrderId])).rows[0]?.meter?.segments ?? []) : null,
      today: { orders: Number(today.n), total: Number(today.total) },
    };
  }
}
