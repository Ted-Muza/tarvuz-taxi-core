/**
 * Проверка заказов на настоящей базе PostgreSQL (переменная DATABASE_URL).
 * Перед каждым тестом заказы и водители создаются заново.
 */
import { Actor, Fix, State } from '../src/core';
import { DbService } from '../src/db/db.service';
import { seed } from '../src/db/seed';
import { ClientsService } from '../src/taxi/clients.service';
import { DriversService } from '../src/taxi/drivers.service';
import { OrdersService } from '../src/taxi/orders.service';

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb('заказы на базе данных', () => {
  const db = new DbService();
  const orders = new OrdersService(db);
  const drivers = new DriversService(db);
  const clients = new ClientsService(db);
  const A = { text: 'Больница', lat: 40.8, lon: 69.2 };
  const B = { text: 'Ачамайли катеж', lat: 40.82, lon: 69.2 };
  const DAY = '2026-12-21T12:00:00+05:00';
  const NIGHT = '2026-12-21T23:10:00+05:00';
  let serviceId: number;
  let groupId: number;
  let near: number; // водитель в 200 м от адреса
  let far: number; // водитель в 450 м

  const track = (km: number): Fix[] =>
    Array.from({ length: Math.round(km * 20) + 1 }, (_, i) => ({ t: 1_800_000_000 + i * 5, lat: A.lat + (i * 50) / 111195, lon: A.lon, accuracyM: 6 }));
  const addDriver = async (phone: string, metres: number, online = true) => {
    const id = (await db.query(`INSERT INTO drivers (service_id, group_id, full_name, phone, callsign, car) VALUES ($1,$2,$3,$4,$5,'Lacetti') RETURNING id`, [serviceId, groupId, `Водитель ${phone}`, phone, phone.slice(-3)])).rows[0].id as number;
    if (online) {
      await drivers.setOnline(id, true);
      await drivers.position(id, A.lat + metres / 111195, A.lon);
    }
    return id;
  };
  const order = (extra: object = {}) => orders.create({ serviceId, groupId, clientPhone: '50 153 65 07', clientName: 'Шахзод', pickup: A, destination: B, ...extra });
  const at = (id: number, when: string) => db.query('UPDATE orders SET created_at=$2 WHERE id=$1', [id, when]);
  const driver = async (id: number) => (await db.query('SELECT balance, busy_order_id FROM drivers WHERE id=$1', [id])).rows[0];
  const drive = async (id: number, d: number, km: number, finish: object = {}) => {
    await orders.accept(id, d);
    await orders.arrived(id, d);
    await orders.start(id, d);
    return orders.finish(id, d, { fixes: track(km), ...finish });
  };

  beforeAll(async () => {
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await db.migrate();
    ({ serviceId, groupId } = await seed(db));
  });
  beforeEach(async () => {
    await db.query('UPDATE drivers SET busy_order_id = NULL; TRUNCATE order_events, tracks, driver_ledger, orders, drivers, clients RESTART IDENTITY CASCADE;');
    near = await addDriver('+998900000301', 200);
    far = await addDriver('+998900000302', 450);
  });
  afterAll(() => db.onModuleDestroy());

  it('заказ уходит ближайшему, после отказа следующему, и доезжает до чека', async () => {
    const o = await order({ attributes: ['Клиент с багажом'] });
    expect(o.state).toBe(State.OFFERED);
    expect(o.driver?.id).toBe(near);
    expect(o.client).toEqual({ phone: '+998501536507', name: 'Шахзод' });
    expect(o.estimate).toBeGreaterThan(5000);
    await at(o.id, DAY);

    const refused = await orders.refuse(o.id, near);
    expect(refused.state).toBe(State.OFFERED);
    expect(refused.driver?.id).toBe(far);
    expect((await driver(near)).busy_order_id).toBeNull();

    const done = await drive(o.id, far, 3);
    expect(done.state).toBe(State.DONE);
    expect(done.total).toBe(14500 + 2000); // 3 км по тарифу + багаж
    expect(done.needsReview).toBe(false);
    expect(done.events.map((e: { to_state: string }) => e.to_state)).toEqual(['searching', 'offered', 'searching', 'offered', 'assigned', 'arrived', 'in_trip', 'done']);
    const d = await driver(far);
    expect(Number(d.balance)).toBe(-1650); // комиссия 10%
    expect(d.busy_order_id).toBeNull();
    expect(await drivers.ledger(far)).toEqual([expect.objectContaining({ amount: -1650, kind: 'commission', orderId: o.id })]);
  });

  it('ночью к заказу прибавляется 1 000 сум', async () => {
    const o = await order();
    await at(o.id, NIGHT);
    expect((await drive(o.id, near, 3)).total).toBe(15500);
  });

  it('оплата картой зачисляется водителю за вычетом комиссии', async () => {
    const o = await order();
    await at(o.id, DAY);
    const done = await drive(o.id, near, 3, { payMethod: 'card' });
    expect(done.payMethod).toBe('card');
    expect(Number((await driver(near)).balance)).toBe(14500 - 1450);
  });

  it('нет свободных водителей: заказ ждёт в эфире и уходит первому, кто вышел на линию', async () => {
    await drivers.setOnline(near, false);
    await drivers.setOnline(far, false);
    const o = await order();
    expect(o.state).toBe(State.SEARCHING);
    expect(await orders.air(groupId)).toHaveLength(1);
    await drivers.setOnline(far, true);
    expect(await orders.redispatch(serviceId)).toBe(1);
    expect((await orders.get(o.id)).driver?.id).toBe(far);
  });

  it('заказ из эфира берёт только один водитель, даже если нажали одновременно', async () => {
    await drivers.setOnline(near, false);
    await drivers.setOnline(far, false);
    const o = await order();
    await db.query('UPDATE drivers SET online = true');
    const results = await Promise.allSettled([orders.accept(o.id, near), orders.accept(o.id, far)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const got = await orders.get(o.id);
    expect(got.state).toBe(State.ASSIGNED);
    const busy = (await db.query('SELECT id FROM drivers WHERE busy_order_id=$1', [o.id])).rows.map((r) => r.id);
    expect(busy).toEqual([got.driver?.id]);
  });

  it('отмена: клиент может до посадки, в пути только оператор; водитель освобождается', async () => {
    const o = await order();
    await orders.accept(o.id, near);
    const cancelled = await orders.cancel(o.id, Actor.CLIENT, 'передумал');
    expect(cancelled.state).toBe(State.CANCELLED);
    expect(cancelled.cancelReason).toBe('передумал');
    expect((await driver(near)).busy_order_id).toBeNull();

    const o2 = await order();
    await orders.accept(o2.id, near);
    await orders.arrived(o2.id, near);
    await orders.start(o2.id, near);
    await expect(orders.cancel(o2.id, Actor.CLIENT, 'передумал')).rejects.toThrow(/не может отменить/);
    await expect(orders.cancel(o2.id, Actor.OPERATOR, '')).rejects.toThrow(/причина/);
    expect((await orders.cancel(o2.id, Actor.OPERATOR, 'ДТП')).state).toBe(State.CANCELLED);
  });

  it('оператор назначает водителя вручную вместо предложенного', async () => {
    const o = await order();
    const assigned = await orders.assign(o.id, far, 1);
    expect(assigned.state).toBe(State.ASSIGNED);
    expect(assigned.driver?.id).toBe(far);
    expect((await driver(near)).busy_order_id).toBeNull();
    await expect(orders.arrived(o.id, near)).rejects.toThrow(/другому водителю/);
  });

  it('чужой водитель не может вести заказ, занятого водителя нельзя назначить', async () => {
    const o1 = await order();
    await orders.accept(o1.id, near);
    const o2 = await order({ clientPhone: '+998 90 111 22 33' });
    expect(o2.driver?.id).toBe(far); // ближний занят
    await expect(orders.assign(o2.id, near)).rejects.toThrow(/занят/);
    await expect(orders.accept(o2.id, near)).rejects.toThrow(/другому водителю/);
  });

  it('карточка звонящего: счётчики, частый маршрут, история, последние адреса', async () => {
    expect(await clients.card('501536507')).toEqual({ known: false, phone: '+998501536507' });
    for (let i = 0; i < 2; i++) {
      const o = await order({ contactPhone: '90 000 00 00', passenger: 'Мама' });
      await at(o.id, DAY);
      await drive(o.id, near, 3);
    }
    const c = await order({ pickup: { text: 'Базар', lat: 40.8, lon: 69.2 }, destination: undefined });
    await orders.cancel(c.id, Actor.OPERATOR, 'нет машин');
    const card: any = await clients.card('+998 50 153-65-07');
    expect(card).toMatchObject({ known: true, name: 'Шахзод', category: 'normal', orders: { done: 2, cancelled: 1, noShow: 0, fromPhone: 3, fromApp: 0 }, activeOrder: null });
    expect(card.frequentRoute).toEqual({ pickup: 'Больница', destination: 'Ачамайли катеж', times: 2 });
    expect(card.lastAddresses[0]).toBe('Базар');
    expect(card.history).toHaveLength(3);
    expect(card.history[0]).toMatchObject({ state: 'cancelled', cancelReason: 'нет машин' });
  });

  it('чёрный список и неизвестный атрибут отклоняются', async () => {
    await order();
    await db.query(`UPDATE clients SET category='black'`);
    await expect(order()).rejects.toThrow(/чёрном списке/);
    await expect(order({ clientPhone: '+998901112233', attributes: ['Нет такого'] })).rejects.toThrow(/неизвестные атрибуты/);
    await expect(order({ clientPhone: '12' })).rejects.toThrow(/номер телефона/);
  });

  it('дальше 500 метров заказ не предлагается, а ждёт в эфире; радиус меняется в настройках группы', async () => {
    await drivers.position(near, A.lat + 600 / 111195, A.lon);
    await drivers.position(far, A.lat + 900 / 111195, A.lon);
    const o = await order();
    expect(o.state).toBe(State.SEARCHING);
    expect((await orders.accept(o.id, far)).state).toBe(State.ASSIGNED); // из эфира берёт любой
    await db.query(`UPDATE crew_groups SET dispatch = '{"radius_m": 1000}' WHERE id=$1`, [groupId]);
    const o2 = await order({ clientPhone: '+998901112233' });
    expect(o2.driver?.id).toBe(near);
    await db.query(`UPDATE crew_groups SET dispatch = '{}' WHERE id=$1`, [groupId]);
  });

  it('заказ с обязательным атрибутом получает только водитель с этим атрибутом', async () => {
    await db.query(`INSERT INTO attributes (service_id, name, amount, requires_driver) VALUES ($1, 'Верхний багажник', 3000, true) ON CONFLICT DO NOTHING`, [serviceId]);
    await db.query(`UPDATE drivers SET attributes = '{"Верхний багажник"}' WHERE id=$1`, [far]);
    const o = await order({ attributes: ['Верхний багажник'] });
    expect(o.driver?.id).toBe(far); // ближний без багажника пропущен
    expect(o.requiredAttrs).toEqual(['Верхний багажник']);
    await orders.refuse(o.id, far);
    expect((await orders.get(o.id)).state).toBe(State.SEARCHING);
    await expect(orders.accept(o.id, near)).rejects.toThrow(/нет: Верхний багажник/); // и из эфира не возьмёт
    await expect(orders.assign(o.id, near)).rejects.toThrow(/нет: Верхний багажник/);
  });

  it('после трёх предложений без ответа заказ больше никому не навязывается и остаётся в эфире', async () => {
    const third = await addDriver('+998900000303', 480);
    const o = await order();
    for (const d of [near, far, third]) {
      expect((await orders.get(o.id)).driver?.id).toBe(d);
      await db.query(`UPDATE orders SET offered_at = now() - interval '1 minute' WHERE id=$1`, [o.id]);
      expect(await orders.expireOffers()).toBe(1);
    }
    const fourth = await addDriver('+998900000304', 100);
    expect(await orders.redispatch(serviceId)).toBe(0);
    expect((await orders.get(o.id)).state).toBe(State.SEARCHING);
    expect((await orders.accept(o.id, fourth)).state).toBe(State.ASSIGNED);
  });

  it('водитель «Комфорт» берёт обычные заказы, только если согласился; обычный водитель комфортные не берёт', async () => {
    const t = (await db.query('SELECT tariff_id, settlement_rule_id FROM crew_groups WHERE id=$1', [groupId])).rows[0];
    const comfort = (await db.query(`INSERT INTO crew_groups (service_id, name, tariff_id, settlement_rule_id) VALUES ($1,'Комфорт',$2,$3) ON CONFLICT (service_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [serviceId, t.tariff_id, t.settlement_rule_id])).rows[0].id;
    await drivers.setOnline(far, false);
    await db.query('UPDATE drivers SET group_id=$2 WHERE id=$1', [near, comfort]); // ближний теперь «Комфорт»
    const o1 = await order();
    expect(o1.state).toBe(State.SEARCHING); // не согласился: обычный заказ ему не приходит
    await expect(orders.accept(o1.id, near)).rejects.toThrow(/другой группы/);
    await orders.cancel(o1.id, Actor.OPERATOR, 'проверка');

    expect((await drivers.setExtraGroups(near, [groupId])).groups.sort()).toEqual([groupId, comfort].sort());
    expect((await order()).driver?.id).toBe(near); // согласился: приходит
    await drivers.setOnline(far, true);
    await drivers.position(far, A.lat + 100 / 111195, A.lon);
    const o3 = await order({ clientPhone: '+998901112233', groupId: comfort });
    expect(o3.state).toBe(State.SEARCHING); // комфортный заказ обычному водителю не уходит, хотя он рядом и свободен
    await expect(orders.accept(o3.id, far)).rejects.toThrow(/другой группы/);
    expect(await orders.air([groupId, comfort])).toHaveLength(1);
  });

  it('баланс ниже −5 000: заказы не приходят и из эфира не берутся', async () => {
    await db.query('UPDATE drivers SET balance = -5001 WHERE id=$1', [near]);
    const o = await order();
    expect(o.driver?.id).toBe(far); // ближнего с минусом пропустили
    await orders.refuse(o.id, far);
    expect((await orders.get(o.id)).state).toBe(State.SEARCHING);
    await expect(orders.accept(o.id, near)).rejects.toThrow(/баланс ниже/);
    await db.query('UPDATE drivers SET balance = -5000 WHERE id=$1', [near]);
    expect((await orders.accept(o.id, near)).state).toBe(State.ASSIGNED); // ровно −5 000 ещё можно
  });

  it('отказаться от принятого заказа можно только в первые 5 минут', async () => {
    const o = await order();
    await orders.accept(o.id, near);
    await db.query(`UPDATE orders SET assigned_at = now() - interval '301 seconds' WHERE id=$1`, [o.id]);
    await expect(orders.refuse(o.id, near)).rejects.toThrow(/первые 5 мин/);
    await db.query(`UPDATE orders SET assigned_at = now() - interval '200 seconds' WHERE id=$1`, [o.id]);
    expect((await orders.refuse(o.id, near)).driver?.id).toBe(far);
  });

  it('свободный заказ виден и доступен водителю только в радиусе 8 км', async () => {
    await drivers.setOnline(near, false);
    await drivers.setOnline(far, false);
    const o = await order();
    await db.query('UPDATE drivers SET online = true');
    await drivers.position(near, A.lat + 7900 / 111195, A.lon);
    await drivers.position(far, A.lat + 8200 / 111195, A.lon);
    expect(await orders.air(groupId, await drivers.positionOf(near))).toHaveLength(1);
    expect(await orders.air(groupId, await drivers.positionOf(far))).toHaveLength(0);
    await expect(orders.accept(o.id, far)).rejects.toThrow(/слишком далеко/);
    expect((await orders.accept(o.id, near)).state).toBe(State.ASSIGNED);
  });

  it('оборот водителя за месяц: сумма поездок и комиссия службы; готовые причины отмены на месте', async () => {
    for (let i = 0; i < 2; i++) {
      const o = await order();
      await at(o.id, DAY);
      await drive(o.id, near, 3);
    }
    const month = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 7);
    const t = await drivers.turnover(near, month);
    expect(t.monthTotals).toEqual({ rides: 2, total: 29000, commission: 2900 });
    expect(t.yearToDate.total).toBe(29000);
    expect((await drivers.turnover(near, '2020-01')).monthTotals).toEqual({ rides: 0, total: 0, commission: 0 });
    const r = await drivers.cancelReasons(serviceId);
    expect(r.client).toContain('Долго ждать');
    expect(r.driver).toContain('Клиент не выходит');
    expect(r.operator).toContain('Нет машин');
  });

  it('подмена GPS помечает заказ на проверку', async () => {
    const o = await order();
    await orders.accept(o.id, near);
    await orders.arrived(o.id, near);
    await orders.start(o.id, near);
    const fixes = track(2);
    fixes[5] = { ...fixes[5], mock: true };
    expect((await orders.finish(o.id, near, { fixes })).needsReview).toBe(true);
  });
});
