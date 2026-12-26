import { HttpException } from '@nestjs/common';
import { GoController } from '../src/api/go.controller';
import { GoAuthService } from '../src/auth/go-auth.service';
import { RoutingService } from '../src/taxi/routing.service';

/**
 * Маршрут для курьера Tarvuz Go: вход по сессии, которую выдал сервер Tarvuz Go. Сервер Tarvuz Go здесь подменён:
 * проверяется, что этот сервер спрашивает его правильно, помнит ответ и не даёт собой злоупотребить.
 */
describe('маршрут для курьера Tarvuz Go', () => {
  const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.courier-session-of-tarvuz-go.signature';
  const real = global.fetch;
  let calls: { url: string; auth: string | undefined }[];
  let answer: () => { status: number; body?: unknown } | 'down';
  const status = async (p: Promise<unknown>) => p.then(() => 200, (e) => (e instanceof HttpException ? e.getStatus() : -1));

  beforeEach(() => {
    calls = [];
    answer = () => ({ status: 200, body: { id: 'courier-1', fullName: 'Курьер', status: 'ONLINE' } });
    delete process.env.TARVUZ_GO_API;
    global.fetch = (async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url: String(url), auth: init?.headers?.Authorization });
      const a = answer();
      if (a === 'down') throw new Error('нет сети');
      return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.body } as Response;
    }) as typeof fetch;
  });
  afterAll(() => {
    global.fetch = real;
  });

  it('сессия курьера проверяется на сервере Tarvuz Go, ответ помнится 10 минут', async () => {
    const go = new GoAuthService();
    const t0 = 1_800_000_000_000;
    expect(await go.courier(`Bearer ${TOKEN}`, t0)).toEqual({ courierId: 'courier-1' });
    expect(calls).toEqual([{ url: 'https://api.tarvuzgo.uz/api/v1/couriers/me', auth: `Bearer ${TOKEN}` }]);
    // следующие запросы того же курьера сервер Tarvuz Go не беспокоят
    await go.courier(`Bearer ${TOKEN}`, t0 + 5_000);
    await go.courier(`Bearer ${TOKEN}`, t0 + 9 * 60_000);
    expect(calls).toHaveLength(1);
    // через 10 минут спрашивается заново: курьера могли уволить
    answer = () => ({ status: 401, body: { message: 'Unauthorized' } });
    expect(await status(go.courier(`Bearer ${TOKEN}`, t0 + 10 * 60_000 + 1))).toBe(401);
    expect(calls).toHaveLength(2);
  });

  it('чужая, пустая и испорченная сессия не принимаются', async () => {
    const go = new GoAuthService();
    expect(await status(go.courier(undefined))).toBe(401);
    expect(await status(go.courier('Bearer коротко'))).toBe(401);
    expect(await status(go.courier(`Basic ${TOKEN}`))).toBe(401);
    expect(calls).toHaveLength(0); // сервер Tarvuz Go ради такого не спрашивается
    answer = () => ({ status: 401 });
    expect(await status(go.courier(`Bearer ${TOKEN}`, 1000))).toBe(401);
    // отказ помнится минуту: перебор сессий не превращается в поток запросов к Tarvuz Go
    expect(await status(go.courier(`Bearer ${TOKEN}`, 30_000))).toBe(401);
    expect(calls).toHaveLength(1);
    // заблокированный курьер и ответ без курьера — тоже отказ
    answer = () => ({ status: 200, body: { id: 'courier-2', status: 'BLOCKED' } });
    expect(await status(go.courier(`Bearer ${TOKEN}-blocked`, 1000))).toBe(401);
    answer = () => ({ status: 200, body: { hello: 'world' } });
    expect(await status(go.courier(`Bearer ${TOKEN}-other`, 1000))).toBe(401);
  });

  it('сервер Tarvuz Go не ответил: маршрута сейчас нет (503), но курьеру не отказано навсегда', async () => {
    const go = new GoAuthService();
    answer = () => 'down';
    expect(await status(go.courier(`Bearer ${TOKEN}`, 1000))).toBe(503);
    answer = () => ({ status: 502 });
    expect(await status(go.courier(`Bearer ${TOKEN}`, 2000))).toBe(503);
    // сервер ожил: следующий же запрос проходит
    answer = () => ({ status: 200, body: { id: 'courier-1', status: 'BUSY' } });
    expect(await go.courier(`Bearer ${TOKEN}`, 3000)).toEqual({ courierId: 'courier-1' });
    expect(calls).toHaveLength(3);
  });

  it('один курьер: не больше 60 маршрутов в минуту', async () => {
    const go = new GoAuthService();
    const t0 = 5_000_000;
    for (let i = 0; i < 60; i++) await go.courier(`Bearer ${TOKEN}`, t0 + i * 100);
    expect(await status(go.courier(`Bearer ${TOKEN}`, t0 + 7_000))).toBe(429);
    // минута прошла: снова можно
    expect(await go.courier(`Bearer ${TOKEN}`, t0 + 61_000)).toEqual({ courierId: 'courier-1' });
  });

  it('перебор незнакомых сессий: не больше 60 проверок в минуту на всех', async () => {
    const go = new GoAuthService();
    answer = () => ({ status: 401 });
    for (let i = 0; i < 60; i++) expect(await status(go.courier(`Bearer ${TOKEN}-${i}`, 1000 + i))).toBe(401);
    expect(await status(go.courier(`Bearer ${TOKEN}-extra`, 2000))).toBe(503);
    expect(calls).toHaveLength(60);
  });

  it('TARVUZ_GO_API: свой адрес сервера и «off»', async () => {
    process.env.TARVUZ_GO_API = 'https://go.example.uz/api/v1/';
    await new GoAuthService().courier(`Bearer ${TOKEN}`);
    expect(calls[0].url).toBe('https://go.example.uz/api/v1/couriers/me');
    process.env.TARVUZ_GO_API = 'off';
    expect(await status(new GoAuthService().courier(`Bearer ${TOKEN}`))).toBe(503);
    expect(calls).toHaveLength(1);
  });

  it('адрес /go/route: курьеру маршрут, без сессии отказ, кривые точки — понятная ошибка', async () => {
    const api = new GoController(new GoAuthService(), new RoutingService());
    const r = await api.route(`Bearer ${TOKEN}`, '40.8100,69.2000', '40.8200,69.2100', '1', 'uz');
    // в проверках сервера маршрутов нет: расстояние по прямой с поправкой, с пометкой «примерно»
    expect(r.approx).toBe(true);
    expect(r.km).toBeGreaterThan(1);
    expect(r.km).toBeLessThan(3);
    expect(await status(api.route(undefined, '40.81,69.2', '40.82,69.21'))).toBe(401);
    expect(await status(api.route(`Bearer ${TOKEN}`, 'тут', '40.82,69.21'))).toBe(400);
    expect(await status(api.route(`Bearer ${TOKEN}`, '40.81,69.2', '140.82,69.21'))).toBe(400);
  });
});
