/** Push водителю такси: что уходит в Firebase, когда заказ предложен, снят, ушёл другому или назначен оператором. */
import { generateKeyPairSync } from 'crypto';
import { Actor } from '../src/core';
import { DbService } from '../src/db/db.service';
import { seed } from '../src/db/seed';
import { Notifier } from '../src/realtime/notifier';
import { DriversService } from '../src/taxi/drivers.service';
import { OrdersService } from '../src/taxi/orders.service';
import { PushService } from '../src/taxi/push.service';

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb('push водителю', () => {
  const db = new DbService();
  const notifier = new Notifier();
  const orders = new OrdersService(db, notifier);
  const drivers = new DriversService(db);
  let push: PushService;
  let serviceId: number, groupId: number, near: number, far: number;
  const sent: { to: string; data: Record<string, string>; ttl: string }[] = [];
  let answer = { ok: true, status: 200, text: '' };
  const A = { text: 'Больница', lat: 40.8, lon: 69.2 };
  const quiet = () => new Promise((r) => setTimeout(r, 150));
  const create = () => orders.create({ serviceId, groupId, clientPhone: '90 000 00 01', pickup: A, destination: { text: 'Базар', lat: 40.82, lon: 69.2 } });
  const seen = () => sent.map((m) => `${m.to}:${m.data.type}`);
  const add = async (phone: string, metres: number) => {
    const id = (await db.query(`INSERT INTO drivers (service_id, group_id, full_name, phone, callsign) VALUES ($1,$2,'В',$3,$4) RETURNING id`, [serviceId, groupId, phone, phone.slice(-3)])).rows[0].id as number;
    await drivers.setOnline(id, true);
    await drivers.position(id, A.lat + metres / 111195, A.lon);
    return id;
  };

  beforeAll(async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    process.env.FCM_SERVICE_ACCOUNT_BASE64 = Buffer.from(JSON.stringify({ project_id: 'p', client_email: 'a@p', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) })).toString('base64');
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await db.migrate();
    ({ serviceId, groupId } = await seed(db));
    push = new PushService(db, notifier);
    push.fetchImpl = (async (url: string, init: { body: string }) => {
      if (String(url).includes('oauth2')) return { ok: true, status: 200, json: async () => ({ access_token: 't', expires_in: 3600 }) };
      const m = JSON.parse(init.body).message;
      sent.push({ to: m.token.slice(0, 4), data: m.data, ttl: m.android.ttl });
      return { ok: answer.ok, status: answer.status, text: async () => answer.text };
    }) as unknown as typeof fetch;
  });
  beforeEach(async () => {
    await db.query('UPDATE drivers SET busy_order_id = NULL; TRUNCATE order_reviews, order_events, tracks, driver_ledger, orders, drivers, clients RESTART IDENTITY CASCADE;');
    near = await add('+998900000301', 200);
    far = await add('+998900000302', 450);
    await push.addDevice(near, 'near-phone-of-the-driver-1');
    await push.addDevice(far, 'far--phone-of-the-driver-2');
    (push as unknown as { offered: Map<number, number> }).offered.clear(); // номера заказов начинаются заново
    sent.length = 0;
    answer = { ok: true, status: 200, text: '' };
  });
  afterAll(() => {
    delete process.env.FCM_SERVICE_ACCOUNT_BASE64;
    return db.onModuleDestroy();
  });

  it('предложен ближайшему со сроком; отказался — у него снят, предложен следующему', async () => {
    const o = await create();
    await quiet();
    expect(seen()).toEqual(['near:taxi_offer']);
    expect(sent[0].data).toMatchObject({ orderId: String(o.id), place: 'Больница → Базар' });
    expect(Number(sent[0].data.leftS)).toBeGreaterThan(5);
    expect(sent[0].data.sum).toMatch(/^\d{1,3}( \d{3})+$/);
    await orders.refuse(o.id, near);
    await quiet();
    expect(seen()).toEqual(expect.arrayContaining(['near:taxi_stop', 'far-:taxi_offer']));
    expect(sent).toHaveLength(3);
  });

  it('принял сам — звонок снимается, «назначен» не приходит; отмена предложенного снимает звонок', async () => {
    const o = await create();
    await orders.accept(o.id, near);
    await quiet();
    expect(seen()).toEqual(['near:taxi_offer', 'near:taxi_stop']);
    sent.length = 0;
    const second = await create();
    await quiet();
    await orders.cancel(second.id, Actor.CLIENT, 'передумал');
    await quiet();
    expect(seen()).toEqual(['far-:taxi_offer', 'far-:taxi_stop']);
  });

  it('оператор назначил сам: приходит «назначен», а не предложение', async () => {
    await db.query('UPDATE drivers SET online=false');
    const o = await create();
    await db.query('UPDATE drivers SET online=true');
    await orders.assign(o.id, far);
    await quiet();
    expect(seen()).toEqual(['far-:taxi_given']);
    // тому, кому заказ уже предложен, но он не ответил
    sent.length = 0;
    await db.query('UPDATE drivers SET busy_order_id=NULL');
    const offered = await create();
    await quiet();
    await orders.assign(offered.id, offered.driver!.id);
    await quiet();
    expect(seen().slice(-1)[0]).toMatch(/taxi_given$/);
  });

  it('телефон без приложения забывается; вошёл другой водитель — телефон его; без ключа тишина', async () => {
    answer = { ok: false, status: 404, text: 'NOT_FOUND' };
    await create();
    await quiet();
    expect((await db.query('SELECT driver_id FROM driver_devices ORDER BY driver_id')).rows).toEqual([{ driver_id: far }]);
    await push.addDevice(near, 'far--phone-of-the-driver-2');
    expect((await db.query('SELECT driver_id FROM driver_devices')).rows).toEqual([{ driver_id: near }]);
    await push.forgetDevice(far, 'far--phone-of-the-driver-2');
    expect((await db.query('SELECT 1 FROM driver_devices')).rowCount).toBe(1);
  });
});
