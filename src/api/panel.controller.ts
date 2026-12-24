import { BadRequestException, Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Roles, Who } from '../auth/auth.guard';
import { AuthService, Principal } from '../auth/auth.service';
import { DbService } from '../db/db.service';
import { DriversService } from '../taxi/drivers.service';
import { OrdersService, normPhone } from '../taxi/orders.service';

/** Запросы для панели оператора и администратора и для окна водителя. */
@Controller()
export class PanelController {
  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly orders: OrdersService,
    private readonly drivers: DriversService,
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
    const groups = (await this.db.query('SELECT g.id, g.name, g.kind, t.code AS tariff, t.name AS tariff_name FROM crew_groups g JOIN tariffs t ON t.id=g.tariff_id WHERE g.service_id=$1 ORDER BY g.id', [id])).rows;
    const attributes = (await this.db.query('SELECT name, amount, percent FROM attributes WHERE service_id=$1 ORDER BY name', [id])).rows.map((a) => ({ name: a.name, amount: Number(a.amount), percent: Number(a.percent) }));
    return { serviceId: id, services, groups, attributes };
  }

  /** Последние заказы службы, в том числе завершённые. */
  @Roles('operator', 'partner')
  @Get('orders-recent')
  recent(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    return this.orders.recent(this.service(who, serviceId));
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

  /** Водитель о себе: состояние, баланс, текущий заказ и свободные заказы группы (эфир). */
  @Roles('driver')
  @Get('drivers/me')
  async me(@Who() who: Principal) {
    const d = (await this.db.query('SELECT id, full_name, callsign, car, phone, group_id, online, on_break, busy_order_id, balance, lat, lon FROM drivers WHERE id=$1', [who.id])).rows[0];
    const order = d.busy_order_id == null ? null : await this.orders.get(Number(d.busy_order_id));
    const air = d.online && !order ? await this.orders.air(await this.drivers.groupsOf(who.id), { lat: d.lat, lon: d.lon }) : [];
    const rule = (await this.db.query('SELECT r.percent, r.fixed, g.name AS group_name, g.dispatch FROM crew_groups g JOIN settlement_rules r ON r.id = g.settlement_rule_id WHERE g.id=$1', [d.group_id])).rows[0];
    let offerLeftS: number | null = null;
    if (order?.state === 'offered') {
      const o = (await this.db.query('SELECT extract(epoch FROM now() - offered_at) AS age FROM orders WHERE id=$1', [order.id])).rows[0];
      offerLeftS = Math.max(0, Math.round(Number(rule?.dispatch?.offer_timeout_s ?? 15) - Number(o?.age ?? 0)));
    }
    return {
      id: d.id, name: d.full_name, callsign: d.callsign, car: d.car, phone: d.phone, online: d.online, balance: Number(d.balance),
      group: rule?.group_name ?? null, commissionPercent: Number(rule?.percent ?? 0), commissionFixed: Number(rule?.fixed ?? 0),
      position: d.lat == null ? null : { lat: d.lat, lon: d.lon }, order, offerLeftS, air,
    };
  }
}
