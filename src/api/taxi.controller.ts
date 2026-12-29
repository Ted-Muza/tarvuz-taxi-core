import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { Roles, Who } from '../auth/auth.guard';
import { Principal } from '../auth/auth.service';
import { Actor } from '../core';
import { AuditService } from '../taxi/audit.service';
import { ClientsService } from '../taxi/clients.service';
import { ReportsService } from '../taxi/reports.service';
import { DriversService } from '../taxi/drivers.service';
import { CreateOrderDto, FinishDto, OrdersService } from '../taxi/orders.service';
import { RoutingService } from '../taxi/routing.service';

const int = (v: unknown, name: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new BadRequestException(`поле ${name} должно быть положительным целым числом`);
  return n;
};

/** Сотрудник службы работает только со своей службой; администратор платформы и служебный ключ со всеми. */
const sameService = (who: Principal, serviceId: number) => {
  if (who.serviceId != null && who.serviceId !== serviceId) throw new ForbiddenException('чужая служба');
};
/** Водитель действует только от своего имени; администратор может указать водителя явно. */
const driverOf = (who: Principal, bodyDriverId: unknown) => (who.kind === 'driver' ? who.id : int(bodyDriverId, 'driverId'));
/** Водитель видит и меняет только себя. */
const selfOnly = (who: Principal, driverId: number) => {
  if (who.kind === 'driver' && who.id !== driverId) throw new ForbiddenException('чужой водитель');
};

/** Заказы, водители и карточка клиента. Кто делает запрос, берётся из токена входа. */
@Controller()
export class TaxiController {
  constructor(
    private readonly orders: OrdersService,
    private readonly drivers: DriversService,
    private readonly clients: ClientsService,
    private readonly reports: ReportsService,
    private readonly audit: AuditService,
    private readonly routing: RoutingService,
  ) {}

  private async own(who: Principal, orderId: number) {
    if (who.kind !== 'driver') sameService(who, await this.orders.serviceOf(orderId));
  }

  @Roles('operator', 'system')
  @Post('orders')
  async create(@Who() who: Principal, @Body() body: CreateOrderDto) {
    const serviceId = int(body?.serviceId ?? who.serviceId, 'serviceId');
    sameService(who, serviceId);
    const a = body?.pickup, b = body?.destination;
    let routeKm: number | undefined;
    let routeLine: [number, number][] | undefined;
    if (a?.lat != null && a?.lon != null && b?.lat != null && b?.lon != null && [a.lat, a.lon, b.lat, b.lon].every((n) => Number.isFinite(Number(n)))) {
      const r = await this.routing.route({ lat: Number(a.lat), lon: Number(a.lon) }, { lat: Number(b.lat), lon: Number(b.lon) });
      if (!r.approx) { routeKm = r.km; routeLine = r.line; }
    }
    return this.orders.create({ ...body, routeKm, routeLine, serviceId, groupId: int(body?.groupId, 'groupId') }, who.kind === 'staff' ? who.id : undefined);
  }

  /** Заказ «с бордюра»: водитель сам взял клиента на улице или продолжает закрытый по ошибке заказ. */
  @Roles('driver')
  @Post('orders/street')
  async street(@Who() who: Principal, @Body() b: { driverId?: number; lat?: number; lon?: number; text?: string; continueOf?: number }) {
    // место посадки подписывается названием ближайшей улицы, если водитель его не указал
    let text = b?.text;
    if (!text && b?.continueOf == null && Number.isFinite(Number(b?.lat)) && Number.isFinite(Number(b?.lon))) text = (await this.routing.nearestStreet(Number(b.lat), Number(b.lon))) ?? undefined;
    return this.orders.street(driverOf(who, b?.driverId), { ...b, text });
  }

  /** Журнал заказов за сутки. */
  @Roles('operator', 'partner')
  @Get('orders-by-date')
  byDate(@Who() who: Principal, @Query('serviceId') serviceId?: string, @Query('date') date?: string) {
    const id = int(serviceId ?? who.serviceId, 'serviceId');
    sameService(who, id);
    return this.orders.byDate(id, String(date ?? ''));
  }

  /** Оператор правит заказ: куда ехать, комментарий, «звонить на», пассажир. */
  @Roles('operator')
  @Post('orders/:id/edit')
  async edit(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { pickup?: { text?: string; lat?: number; lon?: number }; attributes?: string[]; destination?: { text?: string; lat?: number; lon?: number } | null; comment?: string; contactPhone?: string; passenger?: string }) {
    await this.own(who, id);
    const cur = await this.orders.get(id);
    if (['done', 'cancelled', 'no_show'].includes(cur.state)) throw new BadRequestException('заказ уже закрыт');
    let routeKm: number | undefined;
    let routeLine: [number, number][] | undefined;
    // новая сумма считается по дороге между теми точками, которые будут после правки
    const at = (p?: { lat?: number | null; lon?: number | null } | null) => (p?.lat != null && p.lon != null && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)) ? { lat: Number(p.lat), lon: Number(p.lon) } : null);
    const a = at(b?.pickup !== undefined ? b.pickup : cur.pickup), d = at(b?.destination !== undefined ? b.destination : cur.destination);
    if (a && d && (b?.destination || b?.pickup || b?.attributes)) {
      const r = await this.routing.route(a, { lat: Number(d.lat), lon: Number(d.lon) });
      if (!r.approx) { routeKm = r.km; routeLine = r.line; }
    }
    const o = await this.orders.edit(id, { ...b, routeKm, routeLine });
    await this.audit.log(who, 'order_edit', 'order', id, { pickup: b?.pickup?.text, attributes: b?.attributes, destination: b?.destination?.text, comment: b?.comment });
    return o;
  }

  /** Оператор проверил заказ, отмеченный на проверку. */
  @Roles('operator')
  @Post('orders/:id/review-done')
  async reviewDone(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { note?: string }) {
    await this.own(who, id);
    const o = await this.orders.reviewDone(id);
    await this.audit.log(who, 'order_review_done', 'order', id, { note: b?.note });
    return o;
  }

  @Roles('operator', 'partner')
  @Get('orders/active')
  active(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    const id = int(serviceId ?? who.serviceId, 'serviceId');
    sameService(who, id);
    return this.orders.active(id);
  }

  /** Эфир: свободные заказы группы. Водитель видит эфир только своей группы. */
  @Roles('driver', 'operator')
  @Get('orders/air')
  async air(@Who() who: Principal, @Query('groupId') groupId?: string) {
    if (who.kind === 'driver') return this.orders.air(await this.drivers.groupsOf(who.id), await this.drivers.positionOf(who.id));
    return this.orders.air(int(groupId, 'groupId'));
  }

  @Roles('operator', 'partner', 'system')
  @Get('orders/:id')
  async get(@Who() who: Principal, @Param('id', ParseIntPipe) id: number) {
    await this.own(who, id);
    return this.orders.get(id);
  }

  @Roles('driver')
  @Post('orders/:id/accept')
  accept(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { driverId?: number }) {
    return this.orders.accept(id, driverOf(who, b?.driverId));
  }

  @Roles('driver')
  @Post('orders/:id/refuse')
  refuse(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { driverId?: number; reason?: string }) {
    return this.orders.refuse(id, driverOf(who, b?.driverId), b?.reason);
  }

  @Roles('driver')
  @Post('orders/:id/arrived')
  arrived(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { driverId?: number }) {
    return this.orders.arrived(id, driverOf(who, b?.driverId));
  }

  @Roles('driver')
  @Post('orders/:id/start')
  start(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { driverId?: number }) {
    return this.orders.start(id, driverOf(who, b?.driverId));
  }

  @Roles('driver')
  @Post('orders/:id/no-show')
  noShow(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { driverId?: number }) {
    return this.orders.noShow(id, driverOf(who, b?.driverId));
  }

  /** Часть трека по ходу поездки: телефон шлёт точки каждые полминуты-минуту. */
  @Roles('driver')
  @Post('orders/:id/track')
  track(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { fixes: any[]; driverId?: number }) {
    return this.orders.addTrack(id, driverOf(who, b?.driverId), b?.fixes);
  }

  /** Подтверждение оплаты картой: вызывает только платёжный модуль по служебному ключу, не водитель и не оператор. */
  @Roles('system')
  @Post('orders/:id/payment-confirmed')
  async paid(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { ref: string }) {
    const o = await this.orders.confirmPayment(id, b?.ref);
    await this.audit.log(who, 'payment_confirmed', 'order', id, { ref: b?.ref, total: o.total });
    return o;
  }

  /** Отзыв клиента: из клиентского приложения по служебному ключу или со слов клиента оператором. */
  @Roles('system', 'operator')
  @Post('orders/:id/review')
  async review(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { rating: number; text?: string }) {
    await this.own(who, id);
    return this.orders.review(id, Number(b?.rating), b?.text);
  }

  @Roles('driver')
  @Post('orders/:id/finish')
  finish(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: FinishDto & { driverId?: number }) {
    return this.orders.finish(id, driverOf(who, b?.driverId), b);
  }

  /** Отмена оператором. Отмена клиентом придёт от клиентского приложения по служебному ключу. */
  @Roles('operator', 'system')
  @Post('orders/:id/cancel')
  async cancel(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { reason: string }) {
    await this.own(who, id);
    const o = await this.orders.cancel(id, who.kind === 'system' ? Actor.CLIENT : Actor.OPERATOR, b?.reason, who.kind === 'staff' ? who.id : undefined);
    await this.audit.log(who, 'order_cancel', 'order', id, { reason: b?.reason });
    return o;
  }

  @Roles('operator')
  @Post('orders/:id/assign')
  async assign(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { driverId: number }) {
    await this.own(who, id);
    const o = await this.orders.assign(id, int(b?.driverId, 'driverId'), who.id);
    await this.audit.log(who, 'order_assign', 'order', id, { driverId: b?.driverId });
    return o;
  }

  @Roles('operator', 'partner')
  @Get('drivers')
  listDrivers(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    const id = int(serviceId ?? who.serviceId, 'serviceId');
    sameService(who, id);
    return this.drivers.list(id);
  }

  /** Оператор отмечает, заказы каких ещё групп берёт водитель (например «Комфорт» берёт и обычные). */
  @Roles('operator')
  @Post('drivers/:id/groups')
  async groups(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { groupIds: number[] }) {
    sameService(who, await this.drivers.serviceOf(id));
    if (!Array.isArray(b?.groupIds)) throw new BadRequestException('нужен список groupIds');
    const r = await this.drivers.setExtraGroups(id, b.groupIds);
    await this.audit.log(who, 'driver_groups', 'driver', id, { groupIds: b.groupIds });
    return r;
  }

  /**
   * Операция по балансу водителя. Оператор может только принять пополнение; выплату, штраф, премию
   * и ручную правку проводит администратор. Всё записывается в журнал с именем сотрудника.
   */
  @Roles('operator')
  @Post('drivers/:id/balance')
  async balance(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { kind: 'topup' | 'payout' | 'fine' | 'bonus' | 'manual'; amount: number; note?: string }) {
    if (who.kind !== 'staff') throw new ForbiddenException('операции по балансу проводит сотрудник');
    sameService(who, await this.drivers.serviceOf(id));
    if (!['topup', 'payout', 'fine', 'bonus', 'manual'].includes(b?.kind)) throw new BadRequestException('вид операции: topup, payout, fine, bonus или manual');
    if (b.kind !== 'topup' && who.role !== 'admin') throw new ForbiddenException('эту операцию проводит только администратор');
    const r = await this.drivers.adjustBalance(id, b.kind, Number(b.amount), b.note, who.id);
    await this.audit.log(who, `balance_${b.kind}`, 'driver', id, { amount: r.amount, balance: r.balance, note: b.note });
    if (r.balance >= 0) await this.orders.redispatch(await this.drivers.serviceOf(id)); // баланс пополнен: водителю снова идут заказы
    return r;
  }

  @Roles('driver')
  @Post('drivers/:id/online')
  async online(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { online: boolean }) {
    selfOnly(who, id);
    const d = await this.drivers.setOnline(id, b?.online === true);
    if (d.online) await this.orders.redispatch(d.service_id); // вышел на линию: проверяем заказы, ждущие водителя
    return { id: d.id, online: d.online };
  }

  /** Водитель выбирает, какие заказы брать: классы ниже своего и доставку (если администратор дал доступ). */
  @Roles('driver')
  @Post('drivers/:id/takes')
  async takes(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { groupIds?: number[]; courier?: boolean }) {
    selfOnly(who, id);
    const r = await this.drivers.choose(id, b);
    await this.audit.log(who, 'driver_takes', 'driver', id, { groupIds: b?.groupIds, courier: b?.courier });
    if (Array.isArray(b?.groupIds) && b.groupIds.length) await this.orders.redispatch(await this.drivers.serviceOf(id)); // включил класс: ждущие заказы идут и ему
    return r;
  }

  /** Перерыв: остаётся на линии, но такси ему не предлагается (например, везёт заказ доставки). */
  @Roles('driver')
  @Post('drivers/:id/break')
  async break(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { on?: boolean; reason?: string }) {
    selfOnly(who, id);
    const r = await this.drivers.setBreak(id, b?.on === true, b?.reason);
    if (!r.onBreak) await this.orders.redispatch(r.serviceId);
    return { onBreak: r.onBreak };
  }

  @Roles('driver')
  @Post('drivers/:id/position')
  position(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { lat: number; lon: number; t?: number }) {
    selfOnly(who, id);
    return this.drivers.position(id, Number(b?.lat), Number(b?.lon), b?.t == null ? undefined : Number(b.t));
  }

  @Roles('driver', 'operator')
  @Get('drivers/:id/ledger')
  ledger(@Who() who: Principal, @Param('id', ParseIntPipe) id: number) {
    selfOnly(who, id);
    return this.drivers.ledger(id);
  }

  /** Оборот водителя за месяц и с начала года: для его налога и для учёта комиссии службы. */
  @Roles('driver', 'operator', 'partner')
  @Get('drivers/:id/turnover')
  async turnover(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Query('month') month: string) {
    selfOnly(who, id);
    if (who.kind !== 'driver') sameService(who, await this.drivers.serviceOf(id));
    return this.drivers.turnover(id, month);
  }

  @Roles('driver', 'operator', 'partner', 'system')
  @Get('cancel-reasons')
  async reasons(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    const id = who.kind === 'driver' ? await this.drivers.serviceOf(who.id) : int(serviceId ?? who.serviceId, 'serviceId');
    sameService(who, id);
    return this.drivers.cancelReasons(id);
  }

  /** Сводка за день для владельца: заказы, оборот, комиссия, налог, причины отмен. */
  @Roles('operator', 'partner')
  @Get('reports/daily')
  daily(@Who() who: Principal, @Query('serviceId') serviceId?: string, @Query('date') date?: string) {
    const id = int(serviceId ?? who.serviceId, 'serviceId');
    sameService(who, id);
    return this.reports.daily(id, date);
  }

  /** День водителя: часы на линии, километры с клиентом и без, скорость, заказы, маршрут за день. Водитель видит только свой. */
  @Roles('driver', 'operator', 'partner')
  @Get('reports/driver-day')
  async driverDay(@Who() who: Principal, @Query('driverId') driverId?: string, @Query('date') date?: string, @Query('from') from?: string, @Query('to') to?: string) {
    const id = who.kind === 'driver' ? who.id : int(driverId, 'driverId');
    if (who.kind !== 'driver') sameService(who, await this.drivers.serviceOf(id));
    return this.reports.driverDay(id, date, from || to ? { from, to } : undefined);
  }

  /** Все водители за день одной таблицей. */
  @Roles('operator', 'partner')
  @Get('reports/drivers')
  driversDay(@Who() who: Principal, @Query('serviceId') serviceId?: string, @Query('date') date?: string) {
    const id = int(serviceId ?? who.serviceId, 'serviceId');
    sameService(who, id);
    return this.reports.driversDay(id, date);
  }

  /** Операторы за день: сколько заказов принял, отменил и назначил вручную каждый. */
  @Roles('partner')
  @Get('reports/operators')
  operatorsDay(@Who() who: Principal, @Query('serviceId') serviceId?: string, @Query('date') date?: string) {
    const id = int(serviceId ?? who.serviceId, 'serviceId');
    sameService(who, id);
    return this.reports.operatorsDay(id, date);
  }

  /** Лицензии: у кого не указана, истекла или скоро истекает. */
  @Roles('operator', 'partner')
  @Get('reports/licences')
  licences(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    const id = int(serviceId ?? who.serviceId, 'serviceId');
    sameService(who, id);
    return this.reports.licences(id);
  }

  /** Касса по сотрудникам и общий долг перед водителями: только владелец службы и администратор. */
  @Roles('partner')
  @Get('reports/cash')
  async cash(@Who() who: Principal, @Query('serviceId') serviceId?: string, @Query('date') date?: string) {
    const id = int(serviceId ?? who.serviceId, 'serviceId');
    sameService(who, id);
    return { ...(await this.reports.cash(id, date)), balances: await this.reports.balances(id) };
  }

  @Roles('partner')
  @Get('audit')
  auditLog(@Who() who: Principal, @Query('limit') limit?: string) {
    return this.audit.list(who.serviceId, limit ? Number(limit) : 100);
  }

  @Roles('operator', 'system')
  @Get('clients/card')
  card(@Query('phone') phone: string) {
    return this.clients.card(phone);
  }
}
