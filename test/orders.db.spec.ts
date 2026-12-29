/**
 * Проверка заказов на настоящей базе PostgreSQL (переменная DATABASE_URL).
 * Перед каждым тестом заказы и водители создаются заново.
 */
import { Actor, Fix, State } from '../src/core';
import { DbService } from '../src/db/db.service';
import { seed } from '../src/db/seed';
import { ClientsService } from '../src/taxi/clients.service';
import { DriversService } from '../src/taxi/drivers.service';
import { ReportsService } from '../src/taxi/reports.service';
import { OrdersService } from '../src/taxi/orders.service';

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb('заказы на базе данных', () => {
  const db = new DbService();
  const orders = new OrdersService(db);
  const drivers = new DriversService(db);
  const clients = new ClientsService(db);
  const reports = new ReportsService(db);
  const A = { text: 'Больница', lat: 40.8, lon: 69.2 };
  const B = { text: 'Ачамайли катеж', lat: 40.82, lon: 69.2 };
  const DAY = '2026-12-21T12:00:00+05:00';
  const NIGHT = '2026-12-21T23:10:00+05:00';
  let serviceId: number;
  let groupId: number;
  let near: number; // водитель в 200 м от адреса
  let far: number; // водитель в 450 м

  const track = (km: number): Fix[] =>
    Array.from({ length: Math.round(km * 20) + 1 }, (_, i) => ({ t: Math.floor(Date.now() / 1000) - 400 + i * 5, lat: A.lat + (i * 50) / 111195, lon: A.lon, accuracyM: 6 }));
  const addDriver = async (phone: string, metres: number, online = true) => {
    const id = (await db.query(`INSERT INTO drivers (service_id, group_id, full_name, phone, callsign, car) VALUES ($1,$2,$3,$4,$5,'Lacetti') RETURNING id`, [serviceId, groupId, `Водитель ${phone}`, phone, phone.slice(-3)])).rows[0].id as number;
    if (online) {
      await drivers.setOnline(id, true);
      await drivers.position(id, A.lat + metres / 111195, A.lon);
    }
    return id;
  };
  const order = (extra: object = {}) => orders.create({ serviceId, groupId, clientPhone: '90 000 00 01', clientName: 'Шахзод', pickup: A, destination: B, ...extra });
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
    // здесь проверяются расчёты и движение заказа, а не география: тариф берётся без черты города.
    // Сама черта Буки из стартового тарифа проверяется отдельно (test/core.spec.ts), тест границы ставит свою.
    await db.query("UPDATE tariffs SET params = params - 'city_polygon'");
  });
  beforeEach(async () => {
    await db.query('UPDATE drivers SET busy_order_id = NULL; TRUNCATE order_reviews, order_events, tracks, driver_ledger, orders, drivers, clients RESTART IDENTITY CASCADE;');
    near = await addDriver('+998900000301', 200);
    far = await addDriver('+998900000302', 450);
  });
  afterAll(() => db.onModuleDestroy());

  it('заказ уходит ближайшему, после отказа следующему, и доезжает до чека', async () => {
    const o = await order({ attributes: ['Клиент с багажом'] });
    expect(o.state).toBe(State.OFFERED);
    expect(o.driver?.id).toBe(near);
    expect(o.client).toEqual({ phone: '+998900000001', name: 'Шахзод' });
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

  it('оплата картой зачисляется водителю только после подтверждения платёжной системы и только один раз', async () => {
    const o = await order();
    await at(o.id, DAY);
    const done = await drive(o.id, near, 3, { payMethod: 'card' });
    expect(done).toMatchObject({ payMethod: 'card', payStatus: 'pending' });
    expect(Number((await driver(near)).balance)).toBe(-1450); // со слов водителя ничего не зачислено, только комиссия
    expect((await orders.confirmPayment(o.id, 'PAY-1')).payStatus).toBe('paid');
    await orders.confirmPayment(o.id, 'PAY-1'); // повторное уведомление
    expect(Number((await driver(near)).balance)).toBe(14500 - 1450);
    const cash = await order({ clientPhone: '+998901112233' });
    await drive(cash.id, cash.driver!.id, 3);
    await expect(orders.confirmPayment(cash.id, 'PAY-2')).rejects.toThrow(/не ждёт оплаты картой/);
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
    expect(await clients.card('900000001')).toEqual({ known: false, phone: '+998900000001' });
    for (let i = 0; i < 2; i++) {
      const o = await order({ contactPhone: '90 000 00 00', passenger: 'Мама' });
      await at(o.id, DAY);
      await drive(o.id, near, 3);
    }
    const c = await order({ pickup: { text: 'Базар', lat: 40.8, lon: 69.2 }, destination: undefined });
    await orders.cancel(c.id, Actor.OPERATOR, 'нет машин');
    const card: any = await clients.card('+998 90 000-00-01');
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
    expect(t.monthTotals).toEqual({ rides: 2, total: 29000, commission: 2900, tax: 0 });
    expect(t.yearToDate.total).toBe(29000);
    expect((await drivers.turnover(near, '2020-01')).monthTotals).toEqual({ rides: 0, total: 0, commission: 0, tax: 0 });
    const r = await drivers.cancelReasons(serviceId);
    expect(r.client).toContain('Долго ждать');
    expect(r.driver).toContain('Клиент не выходит');
    expect(r.operator).toContain('Нет машин');
  });

  it('трек приходит частями и не теряется; повторы и перестановка частей не меняют сумму', async () => {
    const o = await order();
    await at(o.id, DAY);
    await orders.accept(o.id, near);
    await orders.arrived(o.id, near);
    await expect(orders.addTrack(o.id, near, track(1))).rejects.toThrow(/только во время поездки/);
    await orders.start(o.id, near);
    const all = track(3);
    await orders.addTrack(o.id, near, all.slice(30)); // вторая часть пришла раньше первой
    await orders.addTrack(o.id, near, all.slice(0, 35)); // первая часть с повтором пяти точек
    await expect(orders.addTrack(o.id, far, all)).rejects.toThrow(/другому водителю/);
    const done = await orders.finish(o.id, near, { appTotal: 14500 }); // телефон разрядился: в конце точек нет
    expect(done.total).toBe(14500);
    expect(done).toMatchObject({ needsReview: false, reviewReasons: [], appTotal: 14500 });
  });

  it('ожидание клиента считается по времени сервера: 2 минуты бесплатно, дальше 600 сум за минуту', async () => {
    const o = await order();
    await at(o.id, DAY);
    await orders.accept(o.id, near);
    await orders.arrived(o.id, near);
    await orders.start(o.id, near);
    await db.query(`UPDATE orders SET arrived_at = started_at - interval '5 minutes' WHERE id=$1`, [o.id]);
    const done = await orders.finish(o.id, near, { fixes: track(3) });
    expect(done.total).toBe(14500 + 3 * 600);
  });

  it('заказ уходит на проверку: нет трека, сумма на телефоне другая, чужое время трека', async () => {
    const a = await order();
    await at(a.id, DAY);
    await orders.accept(a.id, near);
    await orders.arrived(a.id, near);
    await orders.start(a.id, near);
    const noTrack = await orders.finish(a.id, near, { appTotal: 20000 });
    expect(noTrack.total).toBe(5000); // без трека только минимальная стоимость
    expect(noTrack.reviewReasons).toEqual(['нет трека', 'сумма на телефоне отличается от расчёта сервера']);

    const b = await order({ clientPhone: '+998901112233' });
    const who = b.driver!.id;
    await orders.accept(b.id, who);
    await orders.arrived(b.id, who);
    await orders.start(b.id, who);
    const old = track(3).map((f) => ({ ...f, t: f.t - 86400 })); // трек вчерашней поездки
    const replay = await orders.finish(b.id, who, { fixes: old });
    expect(replay.needsReview).toBe(true);
    expect(replay.reviewReasons).toContain('время трека не совпадает с поездкой');
  });

  it('повтор запроса с той же меткой не создаёт второй заказ, даже одновременный', async () => {
    const [a, b] = await Promise.all([order({ requestId: 'call-77' }), order({ requestId: 'call-77' })]);
    const c = await order({ requestId: 'call-77' });
    expect(new Set([a.id, b.id, c.id]).size).toBe(1);
    expect(a.id).toBeGreaterThanOrEqual(300000); // номера идут после номеров Такси Мастер
    expect((await order({ requestId: 'call-78', clientPhone: '+998901112233' })).id).not.toBe(a.id);
  });

  it('налог с оборота удерживается с баланса водителя, когда включён в настройках службы', async () => {
    await db.query(`UPDATE services SET settings = '{"tax_percent": 1}' WHERE id=$1`, [serviceId]);
    const o = await order();
    await at(o.id, DAY);
    await drive(o.id, near, 3);
    await db.query(`UPDATE services SET settings = '{}' WHERE id=$1`, [serviceId]);
    expect(Number((await driver(near)).balance)).toBe(-1450 - 145);
    const month = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 7);
    expect((await drivers.turnover(near, month)).monthTotals).toEqual({ rides: 1, total: 14500, commission: 1450, tax: 145 });
  });

  it('касса: пополнение, выплата не больше баланса, штраф с пояснением; всё с именем сотрудника', async () => {
    const staff = (await db.query(`INSERT INTO staff (login, password_hash, role, service_id, full_name) VALUES ('kassa', 'x', 'operator', $1, 'Кассир') ON CONFLICT (login) DO UPDATE SET login = EXCLUDED.login RETURNING id`, [serviceId])).rows[0].id;
    expect((await drivers.adjustBalance(near, 'topup', 50000, undefined, staff)).balance).toBe(50000);
    await expect(drivers.adjustBalance(near, 'payout', 60000, undefined, staff)).rejects.toThrow(/меньше, чем сумма выплаты/);
    expect((await drivers.adjustBalance(near, 'payout', 20000, undefined, staff)).balance).toBe(30000);
    await expect(drivers.adjustBalance(near, 'fine', 5000, ' ', staff)).rejects.toThrow(/нужно пояснение/);
    expect((await drivers.adjustBalance(near, 'fine', 5000, 'грубость', staff)).balance).toBe(25000);
    await expect(drivers.adjustBalance(near, 'topup', 10.5, undefined, staff)).rejects.toThrow(/целым числом/);
    await expect(drivers.adjustBalance(near, 'topup', -5, undefined, staff)).rejects.toThrow(/положительной/);
    const cash = await reports.cash(serviceId);
    expect(cash.staff).toEqual([expect.objectContaining({ login: 'kassa', cashInHand: 30000 })]);
    expect(await reports.balances(serviceId)).toMatchObject({ owedToDrivers: 25000, owedByDrivers: 0 });
  });

  it('сводка за день: заказы, оборот, комиссия отдельно от оборота, причины отмен', async () => {
    const o = await order();
    await drive(o.id, near, 3);
    const c = await order({ clientPhone: '+998901112233' });
    await orders.cancel(c.id, Actor.OPERATOR, 'Нет машин');
    const r = await reports.daily(serviceId);
    expect(r.orders).toMatchObject({ created: 2, byState: { done: 1, cancelled: 1 }, donePercent: 50 });
    expect(r.money.ridesTotal).toBeGreaterThanOrEqual(14500);
    expect(r.money.commission).toBe(Math.round(r.money.ridesTotal / 10));
    expect(r.money.cash).toBe(r.money.ridesTotal);
    expect(r.cancelReasons).toEqual([{ by: 'operator', reason: 'Нет машин', count: 1 }]);
  });

  it('лицензия по умолчанию не мешает работать и видна в отчёте; при включённой проверке на линию не выйти', async () => {
    await drivers.setOnline(near, false);
    await db.query(`UPDATE drivers SET licence_no = 'L-1', licence_until = current_date - 2 WHERE id=$1`, [near]);
    expect((await drivers.setOnline(near, true)).online).toBe(true);
    const lic = await reports.licences(serviceId);
    expect(lic.attention).toEqual(expect.arrayContaining([expect.objectContaining({ id: near, status: 'истекла' }), expect.objectContaining({ id: far, status: 'не указана' })]));
    await db.query(`UPDATE services SET settings = '{"enforce_licence": true}' WHERE id=$1`, [serviceId]);
    await expect(drivers.setOnline(near, true)).rejects.toThrow(/срок лицензии истёк/);
    await expect(drivers.setOnline(far, true)).rejects.toThrow(/не указана лицензия/);
    await db.query(`UPDATE services SET settings = '{}' WHERE id=$1`, [serviceId]);
  });

  it('день водителя: часы на линии, километры свободным, к клиенту и с клиентом, скорость, принятые и пропущенные заказы, маршрут', async () => {
    const now = Math.floor(Date.now() / 1000);
    const tashkentDay = (t: number) => new Date((t + 5 * 3600) * 1000).toISOString().slice(0, 10);
    // первые полчаса суток по Ташкенту «сегодня» ещё не набрало данных: тогда тот же отчёт берётся за последний час
    const young = tashkentDay(now - 1800) !== tashkentDay(now);
    const lastHour = { from: new Date((now - 3600) * 1000).toISOString(), to: new Date((now + 60) * 1000).toISOString() };
    await db.query(`UPDATE driver_sessions SET started_at = now() - interval '30 minutes' WHERE driver_id=$1`, [near]);
    await db.query('DELETE FROM driver_positions WHERE driver_id=$1', [near]);
    const step = (i: number) => A.lat + (i * 100) / 111195;
    for (let i = 0; i < 10; i++) await drivers.position(near, step(i), A.lon, now - 900 + i * 10); // свободная езда: 9 участков по 100 м
    const o = await order();
    await at(o.id, DAY);
    await orders.accept(o.id, near);
    for (let i = 0; i < 5; i++) await drivers.position(near, step(i), A.lon, now - 600 + i * 10); // к клиенту: 4 участка по 100 м (после перерыва в связи)
    await orders.arrived(o.id, near);
    await orders.start(o.id, near);
    await orders.addTrack(o.id, near, track(3)); // с клиентом: 3 км
    await orders.finish(o.id, near, {});
    await db.query('UPDATE drivers SET lat=$2, lon=$3 WHERE id=$1', [near, A.lat, A.lon]); // после поездки он в 3 км: возвращаем к адресу
    const o2 = await order({ clientPhone: '+998901112233' }); // второй заказ водитель пропустил
    expect(o2.driver?.id).toBe(near);
    await db.query(`UPDATE orders SET offered_at = now() - interval '1 minute' WHERE id=$1`, [o2.id]);
    await orders.expireOffers();
    await orders.refuse(o2.id, far); // а следующий водитель отказался

    const r = young ? await reports.driverDay(near, undefined, lastHour) : await reports.driverDay(near);
    expect(r.online.hours).toBe(0.5);
    expect(r.orders).toEqual({ offered: 2, accepted: 1, refused: 0, missed: 1, done: 1, noShow: 0, acceptedPercent: 50 });
    expect(r.money).toEqual({ total: 14500, commission: 1450, tax: 0 });
    expect(r.distanceKm).toEqual({ total: 4.3, withClient: 3, toClient: 0.4, free: 0.9 });
    expect(r.timeMin).toEqual({ withClient: 5, toClient: 1, waiting: 0, free: 2 });
    expect(r.speedKmh).toMatchObject({ max: 36, avgMoving: 36, over90Points: 0 });
    // в движении и стоя: все записанные участки шли на 36 км/ч, стоянок в записи нет
    // а из получаса на линии записано только семь минут: остальное время точек не было (в записи это «нет данных»)
    expect(r.movingMin).toEqual({ moving: 7, standing: 0, km: 4.3, noData: 23 });
    expect(r.online.minutes).toBe(30);
    // заказы дня для списка трекинга: выполненный и пропущенный (он ушёл дальше, у этого водителя не числится)
    expect(r.trips).toHaveLength(1);
    expect(r.trips[0]).toMatchObject({ id: o.id, state: 'done', pickup: 'Больница', destination: 'Ачамайли катеж', total: 14500 });
    expect(r.trips[0].startedAt).toBeTruthy();
    expect(r.route).toHaveLength(10 + 5 + 61);
    expect(r.route[0].mode).toBe('free');
    expect(r.route[r.route.length - 1]).toMatchObject({ mode: 'with_client', orderId: o.id });
    // обрывы связи помечены: между свободной ездой и дорогой к клиенту точек не было почти четыре минуты
    expect(r.route.filter((x) => x.gap).map((x) => x.mode)).toEqual(['to_client', 'with_client']);
    expect(r.route[10]).toMatchObject({ mode: 'to_client', gap: true });
    expect((await reports.driverDay(far)).orders).toMatchObject({ offered: 1, refused: 1, missed: 0 });
    // тот же отчёт за произвольный отрезок (ночная смена идёт через полночь): последний час
    const hour = await reports.driverDay(near, undefined, lastHour);
    expect(hour.date).toBeNull();
    expect(hour.distanceKm).toEqual(r.distanceKm);
    expect(hour.orders).toEqual(r.orders);
    expect(hour.route).toHaveLength(r.route.length);
    // отрезок до поездки с клиентом: только свободная езда
    const early = await reports.driverDay(near, undefined, { from: new Date((now - 1000) * 1000).toISOString(), to: new Date((now - 700) * 1000).toISOString() });
    expect(early.distanceKm).toEqual({ total: 0.9, withClient: 0, toClient: 0, free: 0.9 });
    await expect(reports.driverDay(near, undefined, { from: 'вчера' })).rejects.toThrow(/период/);
    await expect(reports.driverDay(near, undefined, { from: new Date(Date.now() - 5 * 86400e3).toISOString() })).rejects.toThrow(/трёх суток/);
  });

  it('положение экипажей: кто чем занят и с какого времени', async () => {
    const off = await addDriver('+998900000303', 300, false);
    const byId = async () => new Map((await drivers.list(serviceId)).map((d) => [d.id, d]));
    let l = await byId();
    expect(l.get(off)).toMatchObject({ status: 'offline', mode: 'offline', orderId: null, phone: '+998900000303' });
    expect(l.get(near)).toMatchObject({ status: 'free', mode: 'free', orderId: null });
    // свободен с выхода на линию
    const session = (await db.query('SELECT started_at FROM driver_sessions WHERE driver_id=$1 AND ended_at IS NULL', [near])).rows[0].started_at;
    expect(new Date(l.get(near)!.since).getTime()).toBe(new Date(session).getTime());
    expect(new Date(l.get(near)!.sessionFrom).getTime()).toBe(new Date(session).getTime());

    const o = await order();
    l = await byId();
    expect(l.get(near)).toMatchObject({ status: 'busy', mode: 'offered', orderId: o.id }); // предложен, ещё не принят
    await orders.accept(o.id, near);
    expect((await byId()).get(near)).toMatchObject({ mode: 'to_client', orderId: o.id });
    await orders.arrived(o.id, near);
    expect((await byId()).get(near)).toMatchObject({ mode: 'waiting' });
    await orders.start(o.id, near);
    l = await byId();
    expect(l.get(near)).toMatchObject({ mode: 'with_client', status: 'busy' });
    const started = (await db.query('SELECT started_at FROM orders WHERE id=$1', [o.id])).rows[0].started_at;
    expect(new Date(l.get(near)!.since).getTime()).toBe(new Date(started).getTime()); // везёт клиента с момента посадки
    await orders.finish(o.id, near, { fixes: track(2) });
    l = await byId();
    expect(l.get(near)).toMatchObject({ mode: 'free', orderId: null });
    const finished = (await db.query('SELECT finished_at FROM orders WHERE id=$1', [o.id])).rows[0].finished_at;
    expect(new Date(l.get(near)!.since).getTime()).toBe(new Date(finished).getTime()); // свободен с конца заказа, а не с начала смены
    // скорость показывается по последним точкам (история пишется только вперёд по времени)
    const now = Math.floor(Date.now() / 1000);
    await drivers.position(far, A.lat, A.lon, now + 10);
    await drivers.position(far, A.lat + 100 / 111195, A.lon, now + 20);
    expect((await byId()).get(far)!.speedKmh).toBe(36);
  });

  it('водитель без связи 30 минут снимается с линии, смена закрывается временем последней связи', async () => {
    await db.query(`UPDATE drivers SET seen_at = now() - interval '40 minutes' WHERE id=$1`, [far]);
    await db.query(`UPDATE driver_sessions SET started_at = now() - interval '3 hours' WHERE driver_id=$1`, [far]);
    expect(await drivers.closeLostSessions()).toBe(1);
    const s = (await db.query(`SELECT end_reason, ended_at < now() - interval '39 minutes' AS early FROM driver_sessions WHERE driver_id=$1`, [far])).rows[0];
    expect(s).toEqual({ end_reason: 'lost', early: true });
    expect((await db.query('SELECT online FROM drivers WHERE id=$1', [far])).rows[0].online).toBe(false);
    await drivers.setOnline(far, true); // вернулся: новая смена
    expect((await db.query('SELECT count(*) AS n FROM driver_sessions WHERE driver_id=$1', [far])).rows[0].n).toBe('2');
  });

  it('сводка по водителям и по операторам за день', async () => {
    const staff = (await db.query(`INSERT INTO staff (login, password_hash, role, service_id, full_name) VALUES ('oper2', 'x', 'operator', $1, 'Оператор') ON CONFLICT (login) DO UPDATE SET login = EXCLUDED.login RETURNING id`, [serviceId])).rows[0].id;
    const o = await orders.create({ serviceId, groupId, clientPhone: '+998901112244', pickup: A, destination: B }, staff);
    await drive(o.id, near, 3);
    const c = await orders.create({ serviceId, groupId, clientPhone: '+998901112255', pickup: A, destination: B }, staff);
    await orders.cancel(c.id, Actor.OPERATOR, 'Нет машин', staff);
    const dr = await reports.driversDay(serviceId);
    expect(dr.drivers[0]).toMatchObject({ id: near, done: 1, offered: 2, accepted: 1, refused: 0, missed: 0 });
    expect(dr.drivers).toHaveLength(2);
    const ops = await reports.operatorsDay(serviceId);
    expect(ops.operators).toEqual([expect.objectContaining({ login: 'oper2', created: 2, cancelled: 1, assignedByHand: 0 })]);
  });

  it('отзыв клиента: один на заказ, без правок, рейтинг водителя пересчитывается', async () => {
    const o = await order();
    await expect(orders.review(o.id, 5)).rejects.toThrow(/после завершения/);
    await drive(o.id, near, 3);
    await orders.review(o.id, 3, 'долго ехал');
    await expect(orders.review(o.id, 5, 'передумал')).rejects.toThrow(/уже оставлен/);
    expect(Number((await db.query('SELECT rating FROM drivers WHERE id=$1', [near])).rows[0].rating)).toBe(3);
    await expect(orders.review(o.id, 9)).rejects.toThrow(/от 1 до 5/);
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
  it('заказ с бордюра: водитель берёт клиента сам, сумма по тарифу его группы, комиссия та же', async () => {
    const usual = await order();
    await at(usual.id, DAY);
    const a = await drive(usual.id, near, 2);
    const st = await orders.street(far, { lat: A.lat, lon: A.lon, text: 'Навоий кўчаси' });
    expect(st.state).toBe(State.IN_TRIP);
    expect(st.source).toBe('street');
    expect(st.driver?.id).toBe(far);
    expect((await driver(far)).busy_order_id).toBe(String(st.id));
    await expect(orders.street(far, {})).rejects.toThrow('уже есть заказ');
    await at(st.id, DAY);
    const b = await orders.finish(st.id, far, { fixes: track(2) });
    expect(b.state).toBe(State.DONE);
    expect(b.total).toBe(a.total);
    expect(Number((await driver(far)).balance)).toBe(-Math.round(b.total! * 0.1));
    expect((await driver(far)).busy_order_id).toBeNull();
  });

  it('продолжение закрытого по ошибке заказа: без посадки, цена километра продолжается', async () => {
    const first = await order();
    await at(first.id, DAY);
    const a = await drive(first.id, near, 2);
    await expect(orders.street(far, { continueOf: first.id })).rejects.toThrow('только свой заказ');
    const next = await orders.street(near, { continueOf: first.id });
    expect(next.continuesOrderId).toBe(first.id);
    expect(next.destination?.text).toBe(B.text);
    const b = await orders.finish(next.id, near, { fixes: track(1) });
    expect(b.receipt.boarding).toBe(0);
    expect(b.total).toBeGreaterThanOrEqual(3000); // третий километр по 3 000, без посадки и минимума
    expect(b.total).toBeLessThanOrEqual(3100);
    expect(b.total!).toBeLessThan(a.total!);
    await expect(orders.street(near, { continueOf: first.id })).rejects.toThrow('уже продолжен');
  });

  it('предварительный заказ ждёт своего времени и сам уходит водителю за 15 минут до подачи', async () => {
    const o = await order({ pickupAt: new Date(Date.now() + 2 * 3600e3).toISOString() });
    expect(o.state).toBe(State.PRELIMINARY);
    expect((await driver(near)).busy_order_id).toBeNull();
    expect(await orders.activatePreliminary()).toBe(0);
    await db.query(`UPDATE orders SET pickup_at = now() + interval '10 minutes' WHERE id=$1`, [o.id]);
    expect(await orders.activatePreliminary()).toBe(1);
    const after = await orders.get(o.id);
    expect(after.state).toBe(State.OFFERED);
    expect(after.driver?.id).toBe(near);
    await expect(order({ pickupAt: new Date(Date.now() - 3600e3).toISOString() })).rejects.toThrow('уже прошло');
    // близкое время подачи: заказ сразу идёт в работу
    await orders.cancel(o.id, Actor.OPERATOR, 'Тест');
    const soon = await order({ pickupAt: new Date(Date.now() + 5 * 60e3).toISOString(), clientPhone: '90 000 00 02' });
    expect(soon.state).toBe(State.OFFERED);
  });

  it('черта города: выезд за границу включает загородную посадку и цены', async () => {
    const t = (await db.query('SELECT id, params FROM tariffs LIMIT 1')).rows[0];
    const d = 0.005; // квадрат примерно 1,1 км со стороной вокруг адреса подачи
    const poly = [[A.lat - d, A.lon - d], [A.lat + d, A.lon - d], [A.lat + d, A.lon + d], [A.lat - d, A.lon + d]];
    await db.query('UPDATE tariffs SET params=$2 WHERE id=$1', [t.id, JSON.stringify({ ...t.params, city_polygon: poly })]);
    try {
      const inside = await order();
      await at(inside.id, DAY);
      const a = await drive(inside.id, near, 0.4);
      expect(a.receipt.boarding).toBe(5000);
      expect(a.meter.countryKm).toBe(0);
      const out = await order({ clientPhone: '90 000 00 03' });
      expect(out.estimate).toBeGreaterThan(0);
      await at(out.id, DAY);
      const b = await drive(out.id, near, 2);
      expect(b.receipt.boarding).toBe(6000);
      expect(b.meter.countryKm).toBeGreaterThan(1);
      expect(b.meter.cityKm).toBeGreaterThan(0.4);
    } finally {
      await db.query('UPDATE tariffs SET params=$2 WHERE id=$1', [t.id, JSON.stringify(t.params)]);
    }
  });
  it('оператор правит заказ: новое «куда» пересчитывает сумму, после закрытия править нельзя', async () => {
    const o = await order();
    await at(o.id, DAY);
    const far2 = await orders.edit(o.id, { destination: { text: 'Вокзал', lat: A.lat + 0.05, lon: A.lon }, comment: 'у входа', passenger: 'Мама' });
    expect(far2.destination).toMatchObject({ text: 'Вокзал' });
    expect(far2.comment).toBe('у входа');
    expect(far2.passenger).toBe('Мама');
    expect(far2.estimate!).toBeGreaterThan(o.estimate!);
    const none = await orders.edit(o.id, { destination: null });
    expect(none.destination).toBeNull();
    expect(none.estimate).toBeNull();
    expect(none.comment).toBe('у входа'); // то, что не прислали, не меняется
    await drive(o.id, near, 1);
    await expect(orders.edit(o.id, { comment: 'поздно' })).rejects.toThrow('уже закрыт');
  });

  // ---------- классы, выбор водителя, доставка, следующий заказ ----------
  const group = async (name: string, level: number, percent: number) => {
    const t = (await db.query('SELECT id FROM tariffs WHERE service_id=$1 LIMIT 1', [serviceId])).rows[0].id;
    const r = (await db.query(`INSERT INTO settlement_rules (service_id, name, percent) VALUES ($1,$2,$3) ON CONFLICT (service_id, name) DO UPDATE SET percent=EXCLUDED.percent RETURNING id`, [serviceId, name, percent])).rows[0].id;
    return (await db.query(`INSERT INTO crew_groups (service_id, name, tariff_id, settlement_rule_id, level) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (service_id, name) DO UPDATE SET level=EXCLUDED.level, settlement_rule_id=EXCLUDED.settlement_rule_id RETURNING id`, [serviceId, name, t, r, level])).rows[0].id as number;
  };

  it('классы: водитель сам включает только те, что ниже его; комиссия берётся по группе заказа', async () => {
    const start = await group('Старт', 1, 5), comfort = await group('Комфорт', 3, 15), business = await group('Бизнес', 4, 20);
    await drivers.setOnline(far, false);
    await db.query('UPDATE drivers SET group_id=$2 WHERE id=$1', [near, comfort]);
    expect((await drivers.takes(near)).map((g) => [g.name, g.main, g.on])).toEqual([['Комфорт', true, true], ['BO`KA', false, false], ['Старт', false, false]]);
    // пока не включил, заказ Старта ему не идёт и из эфира не берётся
    const o = await order({ groupId: start });
    expect(o.state).toBe(State.SEARCHING);
    await expect(orders.accept(o.id, near)).rejects.toThrow(/другой группы/);
    await expect(drivers.choose(near, { groupIds: [business] })).rejects.toThrow(/не открыт/);
    await drivers.choose(near, { groupIds: [start] });
    expect(await orders.redispatch(serviceId)).toBe(1);
    await at(o.id, DAY);
    const done = await drive(o.id, near, 3);
    expect(Number((await driver(near)).balance)).toBe(-Math.round(done.total! * 0.05)); // 5% Старта, а не 15% Комфорта
    // пересел в Старт: свои прежние включения выше класса больше не действуют
    await drivers.choose(near, { groupIds: [start, groupId] });
    await db.query('UPDATE drivers SET group_id=$2 WHERE id=$1', [near, start]);
    expect(await drivers.groupsOf(near)).toEqual([start]);
    // администратор может открыть и класс выше; выключить его водитель может, а разрешение остаётся
    await drivers.setExtraGroups(near, [comfort]);
    expect((await drivers.groupsOf(near)).sort()).toEqual([start, comfort].sort());
    await drivers.choose(near, { groupIds: [] });
    expect(await drivers.groupsOf(near)).toEqual([start]);
    expect((await drivers.takes(near)).find((g) => g.id === comfort)).toMatchObject({ on: false });
  });

  it('доставка: без доступа от администратора не включается; на перерыве такси не предлагается и не берётся', async () => {
    await drivers.setOnline(far, false);
    await expect(drivers.choose(near, { courier: true })).rejects.toThrow(/администратор/);
    await db.query('UPDATE drivers SET courier_access=true WHERE id=$1', [near]);
    await drivers.choose(near, { courier: true });
    await drivers.setBreak(near, true, 'delivery');
    expect((await drivers.list(serviceId)).find((d) => d.id === near)).toMatchObject({ mode: 'break', breakReason: 'delivery' });
    const o = await order();
    expect(o.state).toBe(State.SEARCHING);
    await expect(orders.accept(o.id, near)).rejects.toThrow(/перерыв/);
    await drivers.setBreak(near, false);
    await orders.accept(o.id, near);
    await expect(drivers.setBreak(near, true, 'delivery')).rejects.toThrow(/заказ такси/); // с клиентом на руках в доставку не уйти
  });

  it('следующий заказ: предлагается у точки Б, берётся из эфира только рядом с ней и сам становится текущим', async () => {
    await drivers.setOnline(far, false);
    await db.query('UPDATE drivers SET app_next=true');
    const o = await order();
    await orders.accept(o.id, near);
    const nearB = { text: 'У точки Б', lat: B.lat + 300 / 111195, lon: B.lon }, away = { text: 'Далеко', lat: B.lat + 2000 / 111195, lon: B.lon };
    const second = await order({ clientPhone: '90 000 00 02', pickup: nearB });
    expect(second.state).toBe(State.SEARCHING); // ещё едет к первому клиенту: второй не предлагается
    await expect(orders.accept(second.id, near)).rejects.toThrow(/занят/);
    await orders.arrived(o.id, near);
    await orders.start(o.id, near);
    expect(await orders.offerNext()).toBe(0); // до точки Б два километра: рано
    const third = await order({ clientPhone: '90 000 00 03', pickup: away });
    await expect(orders.accept(third.id, near)).rejects.toThrow(/не дальше 500/);
    expect((await orders.airNear([groupId], B)).map((a) => a.id)).toEqual([second.id]);

    await drivers.position(near, B.lat - 800 / 111195, B.lon);
    await db.query('UPDATE drivers SET app_next=false');
    expect(await orders.offerNext()).toBe(0); // старая сборка приложения следующий заказ не покажет: ей он не предлагается
    await db.query('UPDATE drivers SET app_next=true');
    expect(await orders.offerNext()).toBe(1);
    expect((await orders.get(second.id)).state).toBe(State.OFFERED);
    // отказ не трогает поездку, и этому водителю заказ больше не предлагается
    await orders.refuse(second.id, near);
    expect(Number((await driver(near)).busy_order_id)).toBe(o.id);
    expect(await orders.offerNext()).toBe(0);
    // но взять его из эфира сам он может
    await orders.accept(second.id, near);
    await expect(orders.arrived(second.id, near)).rejects.toThrow(/сначала закончите/);
    await expect(orders.accept(third.id, near)).rejects.toThrow(/уже есть/);
    await at(o.id, DAY);
    await orders.finish(o.id, near, { fixes: track(2) });
    expect(Number((await driver(near)).busy_order_id)).toBe(second.id);
    expect((await orders.arrived(second.id, near)).state).toBe(State.ARRIVED);
  });

  it('следующий заказ отменил клиент: поездка продолжается, водитель после неё свободен', async () => {
    await drivers.setOnline(far, false);
    const o = await order();
    await orders.accept(o.id, near); await orders.arrived(o.id, near); await orders.start(o.id, near);
    const second = await order({ clientPhone: '90 000 00 02', pickup: { text: 'У точки Б', lat: B.lat, lon: B.lon } });
    await orders.accept(second.id, near);
    await orders.cancel(second.id, Actor.CLIENT, 'Передумал');
    expect(Number((await driver(near)).busy_order_id)).toBe(o.id);
    await orders.finish(o.id, near, { fixes: track(2) });
    expect((await driver(near)).busy_order_id).toBeNull();
  });

  it('оператор меняет адрес подачи и доплаты, пока водитель не приехал', async () => {
    const o = await order();
    const e = await orders.edit(o.id, { pickup: { text: 'Школа 3', lat: A.lat - 0.01, lon: A.lon }, attributes: ['Клиент с багажом'] });
    expect(e.pickup.text).toBe('Школа 3');
    expect(e.surcharges).toEqual([{ name: 'Клиент с багажом', amount: 2000, percent: 0 }]);
    expect(e.estimate!).toBeGreaterThan(o.estimate! + 2000);
    await expect(orders.edit(o.id, { attributes: ['Кондиционер'] })).rejects.toThrow(/нет: Кондиционер/);
    await orders.accept(o.id, near); await orders.arrived(o.id, near);
    await expect(orders.edit(o.id, { pickup: { text: 'Другое', lat: A.lat, lon: A.lon } })).rejects.toThrow(/не меняется/);
  });

  it('клиент едет дальше, а следующий заказ уже встал текущим: поездка продолжается, следующий ждёт', async () => {
    await drivers.setOnline(far, false);
    const o = await order();
    await orders.accept(o.id, near); await orders.arrived(o.id, near); await orders.start(o.id, near);
    const second = await order({ clientPhone: '90 000 00 02', pickup: { text: 'У точки Б', lat: B.lat, lon: B.lon } });
    await orders.accept(second.id, near);
    await db.query(`UPDATE orders SET assigned_at = now() - interval '20 minutes' WHERE id=$1`, [second.id]);
    await orders.finish(o.id, near, { fixes: track(2) });
    expect(Date.now() - new Date((await orders.get(second.id)).assignedAt).getTime()).toBeLessThan(5000); // время на отказ идёт с этой минуты
    await expect(orders.street(near, { lat: B.lat, lon: B.lon })).rejects.toThrow(/уже есть заказ/); // клиент с улицы — нет
    const more = await orders.street(near, { lat: B.lat, lon: B.lon, continueOf: o.id });
    const d = (await db.query('SELECT busy_order_id, next_order_id FROM drivers WHERE id=$1', [near])).rows[0];
    expect([Number(d.busy_order_id), Number(d.next_order_id)]).toEqual([more.id, second.id]);
    await orders.finish(more.id, near, { fixes: track(1) });
    expect(Number((await driver(near)).busy_order_id)).toBe(second.id);
  });

  it('водителю на доставке такси не назначить и вручную; появилась точка подачи — заказ уходит водителю', async () => {
    await drivers.setOnline(far, false);
    await drivers.setBreak(near, true, 'delivery');
    const o = await order({ pickup: { text: 'Без точки' } });
    await expect(orders.assign(o.id, near, undefined)).rejects.toThrow(/доставки/);
    await drivers.setBreak(near, false);
    expect((await orders.edit(o.id, { pickup: A })).state).toBe(State.OFFERED);
  });

  it('два оператора крест-накрест меняют водителей двух заказов: оба действия проходят', async () => {
    for (let i = 0; i < 4; i++) {
      const a = await order({ clientPhone: `90 100 00 0${i}` }), b = await order({ clientPhone: `90 200 00 0${i}` });
      await Promise.allSettled([orders.assign(a.id, near), orders.assign(b.id, far)]);
      const r = await Promise.allSettled([orders.assign(a.id, far), orders.assign(b.id, near)]);
      for (const x of r) if (x.status === 'rejected') expect(String(x.reason?.message)).not.toMatch(/deadlock|взаимоблок/i);
      for (const x of [a, b]) await orders.cancel(x.id, Actor.OPERATOR, 'Тест');
      for (const x of [near, far]) expect((await driver(x)).busy_order_id).toBeNull();
    }
  });
});
