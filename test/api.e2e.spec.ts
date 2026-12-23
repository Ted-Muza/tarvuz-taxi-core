/** Вход по ролям и мгновенные сообщения: настоящий HTTP-сервер, настоящая база (DATABASE_URL). */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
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
  const body = () => ({ groupId, clientPhone: '+998501536507', pickup: A, destination: { text: 'Базар', lat: 40.81, lon: 69.2 } });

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
    d2 = await add('+998900000402', 800);

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api/v1');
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
    await db.query('UPDATE drivers SET busy_order_id = NULL; DELETE FROM order_events; DELETE FROM tracks; DELETE FROM driver_ledger; DELETE FROM orders;');
  });

  it('без входа доступна только проверка состояния', async () => {
    await http.get('/api/v1/health').expect(200);
    await http.get('/api/v1/orders/active').expect(401);
    await http.get('/api/v1/tariffs').expect(401);
    await http.get('/api/v1/orders/active').set('Authorization', 'Bearer garbage').expect(401);
    await http.get('/api/v1/clients/card?phone=501536507').set('x-api-key', 'wrong-key-wrong-key-wrong-key-00').expect(401);
    await http.get('/api/v1/clients/card?phone=501536507').set('x-api-key', process.env.API_KEY!).expect(200);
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
    expect(await orders.expireOffers(20)).toBe(0); // время ещё не вышло
    await db.query(`UPDATE orders SET offered_at = now() - interval '30 seconds' WHERE id=$1`, [o.id]);
    const lost = next(s1, 'order', (x) => x.id === o.id && x.driver?.id !== d1);
    const got = next(s2, 'order', (x) => x.state === 'offered');
    expect(await orders.expireOffers(20)).toBe(1);
    await lost;
    expect((await got).driver.id).toBe(d2);
    expect((await db.query('SELECT busy_order_id FROM drivers WHERE id=$1', [d1])).rows[0].busy_order_id).toBeNull();
  });

  it('канал мгновенных сообщений не открывается без токена', async () => {
    tok.nobody = 'garbage';
    await expect(connect('nobody')).rejects.toThrow();
  });
});
