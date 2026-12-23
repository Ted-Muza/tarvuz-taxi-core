import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { Roles, Who } from '../auth/auth.guard';
import { Principal } from '../auth/auth.service';
import { Actor } from '../core';
import { ClientsService } from '../taxi/clients.service';
import { DriversService } from '../taxi/drivers.service';
import { CreateOrderDto, FinishDto, OrdersService } from '../taxi/orders.service';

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
  ) {}

  private async own(who: Principal, orderId: number) {
    if (who.kind !== 'driver') sameService(who, await this.orders.serviceOf(orderId));
  }

  @Roles('operator', 'system')
  @Post('orders')
  create(@Who() who: Principal, @Body() body: CreateOrderDto) {
    const serviceId = int(body?.serviceId ?? who.serviceId, 'serviceId');
    sameService(who, serviceId);
    return this.orders.create({ ...body, serviceId, groupId: int(body?.groupId, 'groupId') }, who.kind === 'staff' ? who.id : undefined);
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
    return this.orders.cancel(id, who.kind === 'system' ? Actor.CLIENT : Actor.OPERATOR, b?.reason, who.kind === 'staff' ? who.id : undefined);
  }

  @Roles('operator')
  @Post('orders/:id/assign')
  async assign(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { driverId: number }) {
    await this.own(who, id);
    return this.orders.assign(id, int(b?.driverId, 'driverId'), who.id);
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
    return this.drivers.setExtraGroups(id, b.groupIds);
  }

  @Roles('driver')
  @Post('drivers/:id/online')
  async online(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { online: boolean }) {
    selfOnly(who, id);
    const d = await this.drivers.setOnline(id, b?.online === true);
    if (d.online) await this.orders.redispatch(d.service_id); // вышел на линию: проверяем заказы, ждущие водителя
    return { id: d.id, online: d.online };
  }

  @Roles('driver')
  @Post('drivers/:id/position')
  position(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { lat: number; lon: number }) {
    selfOnly(who, id);
    return this.drivers.position(id, Number(b?.lat), Number(b?.lon));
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

  @Roles('operator', 'system')
  @Get('clients/card')
  card(@Query('phone') phone: string) {
    return this.clients.card(phone);
  }
}
