import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { Actor } from '../core';
import { ClientsService } from '../taxi/clients.service';
import { DriversService } from '../taxi/drivers.service';
import { CreateOrderDto, FinishDto, OrdersService } from '../taxi/orders.service';

const int = (v: unknown, name: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new BadRequestException(`поле ${name} должно быть положительным целым числом`);
  return n;
};

/**
 * Заказы, водители и карточка клиента. Пока входа по ролям нет, водитель и оператор
 * передаются в теле запроса; после появления входа они будут браться из токена.
 */
@Controller()
export class TaxiController {
  constructor(
    private readonly orders: OrdersService,
    private readonly drivers: DriversService,
    private readonly clients: ClientsService,
  ) {}

  @Post('orders')
  create(@Body() body: CreateOrderDto & { operatorId?: number }) {
    return this.orders.create({ ...body, serviceId: int(body?.serviceId, 'serviceId'), groupId: int(body?.groupId, 'groupId') }, body.operatorId);
  }

  @Get('orders/active')
  active(@Query('serviceId') serviceId: string) {
    return this.orders.active(int(serviceId, 'serviceId'));
  }

  @Get('orders/air')
  air(@Query('groupId') groupId: string) {
    return this.orders.air(int(groupId, 'groupId'));
  }

  @Get('orders/:id')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.orders.get(id);
  }

  @Post('orders/:id/accept')
  accept(@Param('id', ParseIntPipe) id: number, @Body() b: { driverId: number }) {
    return this.orders.accept(id, int(b?.driverId, 'driverId'));
  }

  @Post('orders/:id/refuse')
  refuse(@Param('id', ParseIntPipe) id: number, @Body() b: { driverId: number; reason?: string }) {
    return this.orders.refuse(id, int(b?.driverId, 'driverId'), b.reason);
  }

  @Post('orders/:id/arrived')
  arrived(@Param('id', ParseIntPipe) id: number, @Body() b: { driverId: number }) {
    return this.orders.arrived(id, int(b?.driverId, 'driverId'));
  }

  @Post('orders/:id/start')
  start(@Param('id', ParseIntPipe) id: number, @Body() b: { driverId: number }) {
    return this.orders.start(id, int(b?.driverId, 'driverId'));
  }

  @Post('orders/:id/no-show')
  noShow(@Param('id', ParseIntPipe) id: number, @Body() b: { driverId: number }) {
    return this.orders.noShow(id, int(b?.driverId, 'driverId'));
  }

  @Post('orders/:id/finish')
  finish(@Param('id', ParseIntPipe) id: number, @Body() b: FinishDto & { driverId: number }) {
    return this.orders.finish(id, int(b?.driverId, 'driverId'), b);
  }

  @Post('orders/:id/cancel')
  cancel(@Param('id', ParseIntPipe) id: number, @Body() b: { by: 'client' | 'operator'; reason: string; actorId?: number }) {
    if (b?.by !== 'client' && b?.by !== 'operator') throw new BadRequestException('поле by: client или operator');
    return this.orders.cancel(id, b.by === 'client' ? Actor.CLIENT : Actor.OPERATOR, b.reason, b.actorId);
  }

  @Post('orders/:id/assign')
  assign(@Param('id', ParseIntPipe) id: number, @Body() b: { driverId: number; operatorId?: number }) {
    return this.orders.assign(id, int(b?.driverId, 'driverId'), b.operatorId);
  }

  @Get('drivers')
  listDrivers(@Query('serviceId') serviceId: string) {
    return this.drivers.list(int(serviceId, 'serviceId'));
  }

  @Post('drivers/:id/online')
  async online(@Param('id', ParseIntPipe) id: number, @Body() b: { online: boolean }) {
    const d = await this.drivers.setOnline(id, b?.online === true);
    if (d.online) await this.orders.redispatch(d.service_id); // вышел на линию: проверяем заказы, ждущие водителя
    return { id: d.id, online: d.online };
  }

  @Post('drivers/:id/position')
  position(@Param('id', ParseIntPipe) id: number, @Body() b: { lat: number; lon: number }) {
    return this.drivers.position(id, Number(b?.lat), Number(b?.lon));
  }

  @Get('drivers/:id/ledger')
  ledger(@Param('id', ParseIntPipe) id: number) {
    return this.drivers.ledger(id);
  }

  @Get('clients/card')
  card(@Query('phone') phone: string) {
    return this.clients.card(phone);
  }
}
