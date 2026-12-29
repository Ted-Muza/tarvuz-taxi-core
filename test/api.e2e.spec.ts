/** Вход по ролям и мгновенные сообщения: настоящий HTTP-сервер, настоящая база (DATABASE_URL). */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure';
import { AuthService } from '../src/auth/auth.service';
import { DbService } from '../src/db/db.service';
import { seed } from '../src/db/seed';
import { OrdersService } from '../src/taxi/orders.service';

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb('вход по ролям и мгновенные сообщения', () => {
  let app: INestApplication;
  let db: DbService;
  let http: ReturnType<typeof request>;
  let url: string;
  let serviceId: number;
  let groupId: number;
  let d1: number;
  let d2: number;
  const tok: Record<string, string> = {};
  const sockets: Socket[] = [];
  const A = { text: 'Больница', lat: 40.8, lon: 69.2 };
  const as = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });
  const body = () => ({ groupId, clientPhone: '+998900000001', pickup: A, destination: { text: 'Базар', lat: 40.81, lon: 69.2 } });

  const connect = (who: string) =>
    new Promise<Socket>((resolve, reject) => {
      const s = io(url, { path: '/api/v1/ws', auth: { token: tok[who] }, transports: ['websocket'], reconnection: false });
      sockets.push(s);
      s.once('ready', () => resolve(s));
      s.once('denied', () => reject(new Error('denied')));
      s.once('connect_error', reject);
    });
  const next = (s: Socket, event: string, match: (o: any) => boolean = () => true) =>
    new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`нет события ${event}`)), 5000);
      const on = (o: any) => {
        if (!match(o)) return;
        clearTimeout(timer);
        s.off(event, on);
        resolve(o);
      };
      s.on(event, on);
    });

  beforeAll(async () => {
    process.env.OFFER_SWEEP = 'off';
    process.env.API_KEY = 'test-service-key-0123456789abcdef';
    db = new DbService();
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await db.migrate();
    ({ serviceId, groupId } = await seed(db));
    await db.query("UPDATE tariffs SET params = params - 'city_polygon'"); // расчёты здесь проверяются без черты города
    const other = (await db.query(`INSERT INTO services (name) VALUES ('Пискент') RETURNING id`)).rows[0].id;
    const auth = new AuthService(db);
    await auth.createStaff('admin', 'пароль-админа-1', 'admin', null);
    await auth.createStaff('oper', 'пароль-оператора-1', 'operator', serviceId);
    await auth.createStaff('chuzhoy', 'пароль-чужого-1', 'operator', other);
    const add = async (phone: string, metres: number) => {
      const id = (await db.query(`INSERT INTO drivers (service_id, group_id, full_name, phone, online, lat, lon, seen_at) VALUES ($1,$2,$3,$4,true,$5,$6,now()) RETURNING id`, [serviceId, groupId, phone, phone, A.lat + metres / 111195, A.lon])).rows[0].id;
      await auth.setDriverPassword(id, `пароль-${phone}`);
      return id as number;
    };
    d1 = await add('+998900000401', 200);
    d2 = await add('+998900000402', 400);

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureApp(app as NestExpressApplication);
    await app.listen(0);
    url = await app.getUrl();
    http = request(app.getHttpServer());
    const login = async (who: string, path: string, b: object) => {
      const r = await http.post(`/api/v1/auth/${path}`).send(b).expect(201);
      tok[who] = r.body.token;
    };
    await login('admin', 'login', { login: 'admin', password: 'пароль-админа-1' });
    await login('oper', 'login', { login: 'Oper', password: 'пароль-оператора-1' });
    await login('chuzhoy', 'login', { login: 'chuzhoy', password: 'пароль-чужого-1' });
    await login('d1', 'driver/login', { phone: '90 000 04 01', password: 'пароль-+998900000401' });
    await login('d2', 'driver/login', { phone: '+998900000402', password: 'пароль-+998900000402' });
  });
  afterAll(async () => {
    sockets.forEach((s) => s.close());
    await app.close();
    await db.onModuleDestroy();
  });
  beforeEach(async () => {
    await db.query('UPDATE drivers SET busy_order_id = NULL; DELETE FROM order_reviews; DELETE FROM order_events; DELETE FROM tracks; DELETE FROM driver_ledger; DELETE FROM orders; UPDATE drivers SET balance = 0;');
  });

  it('без входа доступна только проверка состояния', async () => {
    await http.get('/api/v1/health').expect(200);
    await http.get('/api/v1/orders/active').expect(401);
    await http.get('/api/v1/tariffs').expect(401);
    await http.get('/api/v1/orders/active').set('Authorization', 'Bearer garbage').expect(401);
    await http.get('/api/v1/clients/card?phone=900000001').set('x-api-key', 'wrong-key-wrong-key-wrong-key-00').expect(401);
    await http.get('/api/v1/clients/card?phone=900000001').set('x-api-key', process.env.API_KEY!).expect(200);
    // маршрут для курьера Tarvuz Go: свой вход (сессия курьера), ни пустая, ни водительская сессия такси его не открывают
    await http.get('/api/v1/go/route?from=40.81,69.2&to=40.82,69.21').expect(401);
    await http.get('/api/v1/go/route?from=40.81,69.2&to=40.82,69.21').set('Authorization', 'Bearer garbage').expect(401);
  });

  it('роли: водитель не создаёт заказы, оператор не ведёт поездку и не видит чужую службу', async () => {
    await http.post('/api/v1/orders').set(as('d1')).send(body()).expect(403);
    const o = (await http.post('/api/v1/orders').set(as('oper')).send(body()).expect(201)).body;
    expect(o.driver.id).toBe(d1);
    await http.post(`/api/v1/orders/${o.id}/accept`).set(as('oper')).send({ driverId: d1 }).expect(403);
    await http.get(`/api/v1/orders/${o.id}`).set(as('chuzhoy')).expect(403);
    await http.post(`/api/v1/orders/${o.id}/cancel`).set(as('chuzhoy')).send({ reason: 'x' }).expect(403);
    await http.post('/api/v1/orders').set(as('chuzhoy')).send({ ...body(), serviceId }).expect(403);
    await http.get(`/api/v1/orders/active?serviceId=${serviceId}`).set(as('chuzhoy')).expect(403);
    // водитель действует только за себя, даже если подставит чужой номер
    await http.post(`/api/v1/orders/${o.id}/accept`).set(as('d2')).send({ driverId: d1 }).expect(409);
    await http.post(`/api/v1/drivers/${d1}/position`).set(as('d2')).send({ lat: 1, lon: 1 }).expect(403);
    await http.get(`/api/v1/drivers/${d1}/ledger`).set(as('d2')).expect(403);
    await http.post(`/api/v1/orders/${o.id}/accept`).set(as('d1')).send({}).expect(201);
    expect((await http.get('/api/v1/orders/active').set(as('admin')).query({ serviceId }).expect(200)).body).toHaveLength(1);
  });

  it('пять неверных паролей закрывают вход, даже для верного пароля', async () => {
    await new AuthService(db).createStaff('zabyl', 'верный-пароль-1', 'operator', serviceId);
    for (let i = 0; i < 5; i++) await http.post('/api/v1/auth/login').send({ login: 'zabyl', password: 'не тот' }).expect(401);
    await http.post('/api/v1/auth/login').send({ login: 'zabyl', password: 'верный-пароль-1' }).expect(403);
    await http.post('/api/v1/auth/login').send({ login: 'нет такого', password: 'x' }).expect(401);
  });

  it('оператор и водитель получают заказ мгновенно; чужой оператор и другой водитель нет', async () => {
    const [op, s1, s2, foreign] = await Promise.all([connect('oper'), connect('d1'), connect('d2'), connect('chuzhoy')]);
    const leaked: any[] = [];
    foreign.on('order', (o) => leaked.push(o));
    s2.on('order', (o) => leaked.push(o));
    const offer = next(s1, 'order', (o) => o.state === 'offered');
    const seen = next(op, 'order', (o) => o.state === 'offered');
    const o = (await http.post('/api/v1/orders').set(as('oper')).send(body()).expect(201)).body;
    expect((await offer).id).toBe(o.id);
    expect((await seen).driver.id).toBe(d1);
    const assigned = next(op, 'order', (x) => x.state === 'assigned');
    await http.post(`/api/v1/orders/${o.id}/accept`).set(as('d1')).send({}).expect(201);
    await assigned;
    expect(leaked).toHaveLength(0);
  });

  it('водитель не ответил: предложение снимается и уходит следующему', async () => {
    const [s1, s2] = await Promise.all([connect('d1'), connect('d2')]);
    const o = (await http.post('/api/v1/orders').set(as('oper')).send(body()).expect(201)).body;
    const orders = app.get(OrdersService);
    expect(await orders.expireOffers(15)).toBe(0); // время ещё не вышло
    await db.query(`UPDATE orders SET offered_at = now() - interval '30 seconds' WHERE id=$1`, [o.id]);
    const lost = next(s1, 'order', (x) => x.id === o.id && x.driver?.id !== d1);
    const got = next(s2, 'order', (x) => x.state === 'offered');
    expect(await orders.expireOffers(15)).toBe(1);
    await lost;
    expect((await got).driver.id).toBe(d2);
    expect((await db.query('SELECT busy_order_id FROM drivers WHERE id=$1', [d1])).rows[0].busy_order_id).toBeNull();
  });

  it('поездка по HTTP: трек частями, длинный трек в конце (больше 100 КБ), сервер живой', async () => {
    expect((await http.get('/api/v1/health').expect(200)).body).toMatchObject({ ok: true, db: true });
    const o = (await http.post('/api/v1/orders').set(as('oper')).send({ ...body(), requestId: 'r-1' }).expect(201)).body;
    expect((await http.post('/api/v1/orders').set(as('oper')).send({ ...body(), requestId: 'r-1' }).expect(201)).body.id).toBe(o.id);
    for (const step of ['accept', 'arrived', 'start']) await http.post(`/api/v1/orders/${o.id}/${step}`).set(as('d1')).send({}).expect(201);
    const t0 = Math.floor(Date.now() / 1000) - 1500;
    const fixes = Array.from({ length: 6000 }, (_, i) => ({ t: t0 + i / 4, lat: A.lat + (i * 2) / 111195, lon: A.lon, accuracyM: 5, mock: false }));
    await http.post(`/api/v1/orders/${o.id}/track`).set(as('d2')).send({ fixes: fixes.slice(0, 10) }).expect(409); // чужой водитель
    expect((await http.post(`/api/v1/orders/${o.id}/track`).set(as('d1')).send({ fixes: fixes.slice(0, 1000) }).expect(201)).body.received).toBe(1000);
    const big = JSON.stringify({ fixes: fixes.slice(1000) });
    expect(big.length).toBeGreaterThan(300_000);
    const done = (await http.post(`/api/v1/orders/${o.id}/finish`).set(as('d1')).set('content-type', 'application/json').send(big).expect(201)).body;
    expect(done.state).toBe('done');
    expect(done.meter.totalKm).toBeCloseTo(12, 0);
    // деньги за карту подтверждает только платёжный модуль по служебному ключу
    await http.post(`/api/v1/orders/${o.id}/payment-confirmed`).set(as('oper')).send({ ref: 'x' }).expect(403);
    await http.post(`/api/v1/orders/${o.id}/payment-confirmed`).set(as('d1')).send({ ref: 'x' }).expect(403);
    await http.post(`/api/v1/orders/${o.id}/review`).set('x-api-key', process.env.API_KEY!).send({ rating: 5 }).expect(201);
    await http.post(`/api/v1/orders/${o.id}/review`).set('x-api-key', process.env.API_KEY!).send({ rating: 1 }).expect(409);
  });

  it('касса и отчёты: оператор только пополняет, выплаты и штрафы проводит администратор, всё попадает в журнал', async () => {
    await http.post(`/api/v1/drivers/${d1}/balance`).set(as('oper')).send({ kind: 'topup', amount: 40000 }).expect(201);
    await http.post(`/api/v1/drivers/${d1}/balance`).set(as('oper')).send({ kind: 'payout', amount: 1000 }).expect(403);
    await http.post(`/api/v1/drivers/${d1}/balance`).set(as('chuzhoy')).send({ kind: 'topup', amount: 1000 }).expect(403);
    await http.post(`/api/v1/drivers/${d1}/balance`).set(as('d1')).send({ kind: 'topup', amount: 1000 }).expect(403);
    expect((await http.post(`/api/v1/drivers/${d1}/balance`).set(as('admin')).send({ kind: 'payout', amount: 15000 }).expect(201)).body.balance).toBe(25000);
    await http.get('/api/v1/reports/cash').set(as('oper')).expect(403);
    const cash = (await http.get('/api/v1/reports/cash').set(as('admin')).query({ serviceId }).expect(200)).body;
    expect(cash.staff.find((x: any) => x.login === 'oper').cashInHand).toBe(40000);
    expect(cash.balances.owedToDrivers).toBe(25000);
    expect((await http.get('/api/v1/reports/daily').set(as('oper')).expect(200)).body.orders.created).toBe(0);
    const log = (await http.get('/api/v1/audit').set(as('admin')).expect(200)).body;
    expect(log.map((x: any) => x.action)).toEqual(expect.arrayContaining(['balance_topup', 'balance_payout']));
  });

  it('вход отзывается сразу: блокировка сотрудника и «выйти на всех устройствах»', async () => {
    await new AuthService(db).createStaff('uvolen', 'пароль-уволенного-1', 'operator', serviceId);
    const t = (await http.post('/api/v1/auth/login').send({ login: 'uvolen', password: 'пароль-уволенного-1' }).expect(201)).body.token;
    await http.get('/api/v1/orders/active').set('Authorization', `Bearer ${t}`).expect(200);
    await db.query(`UPDATE staff SET active = false WHERE login = 'uvolen'`);
    await http.get('/api/v1/orders/active').set('Authorization', `Bearer ${t}`).expect(401);

    const t2 = (await http.post('/api/v1/auth/driver/login').send({ phone: '+998900000402', password: 'пароль-+998900000402' }).expect(201)).body.token;
    await http.post('/api/v1/auth/logout-all').set('Authorization', `Bearer ${t2}`).expect(201);
    await http.get('/api/v1/auth/me').set('Authorization', `Bearer ${t2}`).expect(401);
    tok.d2 = (await http.post('/api/v1/auth/driver/login').send({ phone: '+998900000402', password: 'пароль-+998900000402' }).expect(201)).body.token;
    await http.get('/api/v1/auth/me').set(as('d2')).expect(200);
  });

  it('канал мгновенных сообщений не открывается без токена', async () => {
    tok.nobody = 'garbage';
    await expect(connect('nobody')).rejects.toThrow();
  });
  it('управление: полная карточка водителя, атрибуты, группы и правила, настройки, свои адреса, заказ с бордюра', async () => {
    const adm = as('admin');
    // оператор не заводит водителей и не меняет правила
    await http.post('/api/v1/drivers-full').set(as('oper')).send({}).expect(403);
    await http.post('/api/v1/groups-full').set(as('oper')).send({}).expect(403);
    // атрибут-требование и водитель с полной карточкой: даты возвращаются теми же, что ввели
    await http.post('/api/v1/attributes-all').set(adm).send({ serviceId, name: 'Некурящий салон', nameUz: 'Chekilmaydigan salon', amount: 1500, requiresDriver: true }).expect(201);
    const card = {
      serviceId, groupId, fullName: 'Каримов Алишер', phone: '+998 90 000 04 77', password: 'пароль-водителя-77', callsign: '77', licenceNo: 'AF1234567', licenceUntil: '2027-01-10',
      taxiLicenceNo: 'L-778', taxiLicenceUntil: '2026-12-30', carBrand: 'Chevrolet', carModel: 'Cobalt', carColor: 'Белый', carPlate: '01 a 123 aa', carYear: 2022,
      techPassport: 'AAF0012345', insuranceUntil: '2027-03-01', attributes: ['Некурящий салон'],
    };
    const id = (await http.post('/api/v1/drivers-full').set(adm).send(card).expect(201)).body.id;
    await http.post('/api/v1/drivers-full').set(adm).send({ ...card, attributes: ['Нет такого'] , phone: '+998900000478' }).expect(400);
    let d = (await http.get(`/api/v1/drivers-full?serviceId=${serviceId}`).set(adm).expect(200)).body.find((x: any) => x.id === id);
    expect(d).toMatchObject({ licenceUntil: '2027-01-10', taxiLicenceUntil: '2026-12-30', insuranceUntil: '2027-03-01', carPlate: '01 A 123 AA', carColor: 'Белый', attributes: ['Некурящий салон'], car: 'Chevrolet Cobalt Белый 01 A 123 AA' });
    await http.post(`/api/v1/drivers-full/${id}`).set(adm).send({ ...card, carColor: 'Серый', password: undefined, active: true }).expect(201);
    d = (await http.get(`/api/v1/drivers-full?serviceId=${serviceId}`).set(adm).expect(200)).body.find((x: any) => x.id === id);
    expect(d.carColor).toBe('Серый');
    // группа: комиссия и правила раздачи; недопустимое значение отклоняется
    const g = (await http.get(`/api/v1/groups-full?serviceId=${serviceId}`).set(adm).expect(200)).body[0];
    await http.post('/api/v1/groups-full').set(adm).send({ id: g.id, serviceId, name: g.name, tariffId: g.tariffId, percent: 10, fixed: 0, dispatch: { radius_m: 5 } }).expect(400);
    await http.post('/api/v1/groups-full').set(adm).send({ id: g.id, serviceId, name: g.name, tariffId: g.tariffId, percent: 10, fixed: 0, dispatch: { radius_m: 700, offer_timeout_s: 20 } }).expect(201);
    expect((await http.get(`/api/v1/groups-full?serviceId=${serviceId}`).set(adm).expect(200)).body[0].dispatch).toMatchObject({ radius_m: 700, offer_timeout_s: 20, max_offers: 3 });
    // настройки службы и причины отмены
    await http.post('/api/v1/service-settings').set(adm).send({ serviceId, enforceLicence: false, taxPercent: 0, center: { lat: 40.81, lon: 69.2 } }).expect(201);
    expect((await http.get(`/api/v1/service-settings?serviceId=${serviceId}`).set(as('oper')).expect(200)).body.center).toEqual({ lat: 40.81, lon: 69.2 });
    await http.post('/api/v1/cancel-reasons-all').set(adm).send({ serviceId, actor: 'driver', text: 'Пробка' }).expect(201);
    // свой справочник адресов: оператор ставит точку, адрес находится по первым буквам и по точке
    await http.post('/api/v1/places').set(as('oper')).send({ serviceId, name: 'Шердор чойхона', lat: 40.805, lon: 69.205 }).expect(201);
    const found = (await http.get(`/api/v1/places?serviceId=${serviceId}&q=${encodeURIComponent('шерд')}`).set(as('oper')).expect(200)).body;
    expect(found[0]).toMatchObject({ name: 'Шердор чойхона', lat: 40.805, source: 'own' });
    expect((await http.get('/api/v1/geo/reverse?lat=40.8051&lon=69.2051').set(as('oper')).expect(200)).body.text).toBe('Шердор чойхона');
    // водитель: тариф приходит с сервера; заказ с бордюра создаёт только он сам
    const t = (await http.post('/api/v1/auth/driver/login').send({ phone: '+998900000477', password: 'пароль-водителя-77' }).expect(201)).body.token;
    const drv = { Authorization: `Bearer ${t}` };
    const me = (await http.get('/api/v1/drivers/me').set(drv).expect(200)).body;
    expect(me.tariff.city.boarding).toBe(5000);
    expect(me.today).toEqual({ orders: 0, total: 0 });
    await http.post('/api/v1/orders/street').set(as('oper')).send({}).expect(403);
    await http.post('/api/v1/orders/street').set(drv).send({ lat: 40.8, lon: 69.2 }).expect(409); // не на линии
    await http.post(`/api/v1/drivers/${id}/position`).set(drv).send({ lat: 40.8, lon: 69.2 }).expect(201);
    await http.post(`/api/v1/drivers/${id}/online`).set(drv).send({ online: true }).expect(201);
    const st = (await http.post('/api/v1/orders/street').set(drv).send({ lat: 40.8, lon: 69.2 }).expect(201)).body;
    expect(st).toMatchObject({ state: 'in_trip', source: 'street' });
    expect((await http.get('/api/v1/drivers/me').set(drv).expect(200)).body.order.id).toBe(st.id);
    const day = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
    expect((await http.get(`/api/v1/orders-by-date?serviceId=${serviceId}&date=${day}`).set(as('oper')).expect(200)).body.some((o: any) => o.id === st.id)).toBe(true);
    await http.post(`/api/v1/orders/${st.id}/cancel`).set(as('oper')).send({ reason: 'Тест' }).expect(201);
  });

  it('загрузка водителей списком: проба без записи, группы по названию, повторы и занятые телефоны, вход только после выдачи пароля', async () => {
    const adm = as('admin');
    await http.post('/api/v1/drivers-import').set(as('oper')).send({ items: [] }).expect(403);
    await http.post('/api/v1/drivers-import').set(adm).send({ serviceId, items: [] }).expect(400);
    const items = [
      { row: 2, callsign: '00029', fullName: 'Алиев Вали Ганиевич', phone: '+998901110001', group: 'bo’ka', priority: 3, carBrand: 'Chevrolet', carModel: 'Cobalt', carColor: 'OQ', carPlate: '01a111aa', note: 'Такси Мастер: водитель 12, машина 7' },
      { row: 3, callsign: '00038', fullName: 'Каримов Саид', phone: '901110002', group: 'BO`KA' }, // девять цифр: номер Узбекистана
      { row: 4, callsign: '00040', fullName: 'Повтор Телефона', phone: '998901110001', group: 'BO`KA' },
      { row: 5, callsign: '00041', fullName: 'Уже Есть', phone: '+998900000401', group: 'BO`KA' }, // такой водитель заведён раньше
      { row: 6, callsign: '00042', fullName: 'Плохой Телефон', phone: '12345', group: 'BO`KA' },
      { row: 7, callsign: '00043', fullName: 'Другая Группа', phone: '+998901110003', group: 'Комфорт' },
      { row: 8, callsign: '00029', fullName: 'Занятый Позывной', phone: '+998901110004', group: 'BO`KA' },
      { row: 9, callsign: '00044', fullName: '', phone: '+998901110005', group: 'BO`KA' },
    ];
    const count = async () => Number((await db.query('SELECT count(*) AS n FROM drivers')).rows[0].n);
    const before = await count();
    // проба: ничего не записано, но видно, что будет
    const dry = (await http.post('/api/v1/drivers-import').set(adm).send({ serviceId, dryRun: true, items }).expect(201)).body;
    expect(dry).toMatchObject({ dryRun: true, total: 8, added: 2, exists: 1 });
    expect(dry.problems.map((p: any) => [p.row, p.reason.split(':')[0].split(' (')[0]])).toEqual([
      [4, 'телефон повторяется в файле'], [6, 'неверный номер телефона'], [7, 'группы «Комфорт» нет'], [8, 'позывной 00029 уже у другого водителя'], [9, 'не указано имя'],
    ]);
    expect(await count()).toBe(before);
    // с группой «для остальных» водитель из незнакомой группы тоже проходит
    const real = (await http.post('/api/v1/drivers-import').set(adm).send({ serviceId, defaultGroupId: groupId, items }).expect(201)).body;
    expect(real).toMatchObject({ dryRun: false, added: 3, exists: 1, perGroup: { 'BO`KA': 3 } });
    expect(await count()).toBe(before + 3);
    const list = (await http.get(`/api/v1/drivers-full?serviceId=${serviceId}`).set(adm).expect(200)).body;
    const a = list.find((x: any) => x.phone === '+998901110001');
    expect(a).toMatchObject({ callsign: '00029', fullName: 'Алиев Вали Ганиевич', priority: 3, carBrand: 'Chevrolet', carModel: 'Cobalt', carColor: 'OQ', carPlate: '01A111AA', car: 'Chevrolet Cobalt OQ 01A111AA', hasPassword: false, note: 'Такси Мастер: водитель 12, машина 7' });
    expect(list.find((x: any) => x.phone === '+998901110002')).toMatchObject({ callsign: '00038', hasPassword: false });
    // повторная загрузка того же файла никого не дублирует
    const again = (await http.post('/api/v1/drivers-import').set(adm).send({ serviceId, defaultGroupId: groupId, items }).expect(201)).body;
    expect(again).toMatchObject({ added: 0, exists: 4 });
    expect(await count()).toBe(before + 3);
    // без пароля водитель войти не может; после выдачи пароля входит
    await http.post('/api/v1/auth/driver/login').send({ phone: '+998901110001', password: '' }).expect(401);
    await http.post('/api/v1/auth/driver/login').send({ phone: '+998901110001', password: 'любой-пароль-1' }).expect(401);
    await http.post(`/api/v1/drivers-full/${a.id}`).set(adm).send({ ...a, password: 'выданный-пароль-1' }).expect(201);
    await http.post('/api/v1/auth/driver/login').send({ phone: '+998901110001', password: 'выданный-пароль-1' }).expect(201);
  });

  it('водитель: что беру, доставка по доступу, перерыв, неделя и история; чужому нельзя', async () => {
    const adm = as('admin'), drv = as('d1');
    const me = async () => (await http.get('/api/v1/drivers/me').set(drv).expect(200)).body;
    const m = await me();
    expect(m.groups).toEqual([expect.objectContaining({ id: groupId, main: true, on: true })]);
    expect(m).toMatchObject({ courierAccess: false, courierOn: false, onBreak: false, next: null });
    const tariffId = (await http.get(`/api/v1/groups-full?serviceId=${serviceId}`).set(adm).expect(200)).body[0].tariffId;
    const start = (await http.post('/api/v1/groups-full').set(adm).send({ serviceId, name: 'Старт тест', tariffId, percent: 7, level: 1 }).expect(201)).body.id;
    await http.post('/api/v1/groups-full').set(adm).send({ serviceId, name: 'Плохой класс', tariffId, percent: 7, level: 9 }).expect(400);
    await http.post(`/api/v1/drivers/${d1}/takes`).set(drv).send({ groupIds: [start], courier: true }).expect(409);
    await http.post(`/api/v1/drivers/${d1}/takes`).set(drv).send({ groupIds: [start] }).expect(201);
    await http.post(`/api/v1/drivers/${d2}/takes`).set(drv).send({ groupIds: [] }).expect(403);
    expect((await me()).groups.find((g: any) => g.id === start)).toMatchObject({ on: true, percent: 7 });
    // администратор даёт доступ к доставке; сохранение карточки не сбрасывает выбор водителя
    const card = (await http.get(`/api/v1/drivers-full?serviceId=${serviceId}`).set(adm).expect(200)).body.find((x: any) => x.id === d1);
    await http.post(`/api/v1/drivers-full/${d1}`).set(adm).send({ ...card, courierAccess: true }).expect(201);
    await http.post(`/api/v1/drivers/${d1}/takes`).set(drv).send({ courier: true }).expect(201);
    expect(await me()).toMatchObject({ courierAccess: true, courierOn: true });
    expect((await me()).groups.find((g: any) => g.id === start).on).toBe(true);
    await http.post(`/api/v1/drivers-full/${d1}`).set(adm).send({ ...card, courierAccess: false }).expect(201);
    expect(await me()).toMatchObject({ courierAccess: false, courierOn: false });
    const week = (await http.get('/api/v1/drivers/me/week').set(drv).expect(200)).body;
    expect(week).toHaveLength(7);
    expect(Array.isArray((await http.get('/api/v1/drivers/me/orders').set(drv).expect(200)).body)).toBe(true);
    await http.get('/api/v1/drivers/me/orders').set(as('oper')).expect(403);
  });
});
