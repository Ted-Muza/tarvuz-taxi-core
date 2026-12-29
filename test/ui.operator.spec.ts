import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { webcrypto } from 'crypto';
import { readFileSync } from 'fs';
import { JSDOM } from 'jsdom';
import { join } from 'path';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { configureApp } from '../src/configure';
import { DbService } from '../src/db/db.service';
import { seed } from '../src/db/seed';

/**
 * Операторская целиком: настоящие файлы страницы выполняются в окне браузера (jsdom) и ходят в настоящую службу
 * с проверочной базой. Проверяется то, что оператор делает руками: окна, новый заказ, карточка заказа, экипажи, трекинг.
 * Карты в этом окне нет (её библиотека сюда не загружается): заодно видно, что без карты операторская не ломается.
 */
const describeDb = process.env.DATABASE_URL ? describe : describe.skip;
const FILES = ['shared/common.js', 'operator/wm.js', 'operator/w-orders.js', 'operator/w-order.js', 'operator/w-map.js', 'operator/w-crews.js', 'operator/w-track.js', 'operator/w-calls.js', 'operator/operator.js'];

describeDb('операторская в окне браузера', () => {
  let app: INestApplication;
  let db: DbService;
  let base: string;
  let token: string;
  let w: any;
  let serviceId: number;
  let groupId: number;
  let free: number;
  let busy: number;
  let off: number;
  const web = join(__dirname, '..', 'web');
  const script = FILES.map((f) => readFileSync(join(web, f), 'utf8')).join('\n');
  const until = async <T>(ok: () => T, what: string, ms = 5000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = ok();
      if (v) return v;
      if (Date.now() > end) throw new Error(`не дождались: ${what}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  /** Окно программы по виду: orders, order, map, crews, track. */
  const win = (kind: string, doc = w.document) => doc.querySelector(`.win[data-kind="${kind}"]`);
  const part = (kind: string, r: string, doc = w.document) => win(kind, doc)?.querySelector(`[data-r="${r}"]`);
  const tabs = (doc = w.document) => [...doc.querySelectorAll('#wtabs button')].map((b: any) => b.textContent);
  const rows = (kind: string, doc = w.document) => [...(win(kind, doc)?.querySelectorAll('table.g tbody tr[data-id]') ?? [])] as any[];
  const type = (el: any, value: string) => { el.value = value; el.dispatchEvent(new w.Event('input', { bubbles: true })); };
  const key = (k: string, target: any = w.document.body, extra: object = {}) => target.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
  const dbl = (el: any) => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); el.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true })); };
  const toastText = () => String(w.document.getElementById('toast')?.textContent ?? '');

  /** Страница операторской в своём окне. search: '' — вся программа, '?w=crews' — одно вынесенное окно. */
  const page = async (search = '', storage: Record<string, string> = {}) => {
    const dom = new JSDOM(readFileSync(join(web, 'operator/index.html'), 'utf8'), { url: `${base}/operator/${search}`, runScripts: 'outside-only', pretendToBeVisual: true });
    const x: any = dom.window;
    x.fetch = (u: string, o?: RequestInit) => fetch(new URL(u, base), o);
    x.TextDecoder = TextDecoder;
    x.confirm = () => true;
    if (!x.crypto?.randomUUID) Object.defineProperty(x, 'crypto', { value: webcrypto, configurable: true });
    x.HTMLElement.prototype.scrollIntoView = function () {};
    x.sessionStorage.setItem('tt', token);
    for (const [k, v] of Object.entries(storage)) x.localStorage.setItem(k, v);
    x.__errors = [] as string[];
    x.addEventListener('error', (e: any) => x.__errors.push(String(e.message)));
    x.console.error = (...a: unknown[]) => x.__errors.push(a.map(String).join(' '));
    x.eval(script);
    await until(() => x.document.getElementById('app').style.display === 'flex' && x.document.querySelector('.win'), 'вход и первые окна');
    return x;
  };
  const closePage = async (x: any) => {
    // новые запросы страницы больше не уходят, начатые успевают закончиться: после закрытия окна им некуда писать ответ
    x.fetch = () => new Promise(() => undefined);
    await new Promise((r) => setTimeout(r, 300));
    x.close();
  };

  beforeAll(async () => {
    process.env.OFFER_SWEEP = 'off';
    db = new DbService();
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await db.migrate();
    ({ serviceId, groupId } = await seed(db));
    await db.query("UPDATE tariffs SET params = params - 'city_polygon'");
    await new AuthService(db).createStaff('oper', 'пароль-оператора-1', 'operator', serviceId);
    const add = async (callsign: string, name: string, online: boolean, metres: number) =>
      (
        await db.query(
          `INSERT INTO drivers (service_id, group_id, full_name, phone, callsign, car, car_color, car_plate, online, lat, lon, seen_at)
           VALUES ($1,$2,$3,$4,$5,'Cobalt','белый',$6,$7,$8,69.2,now()) RETURNING id`,
          [serviceId, groupId, name, '+9989000005' + callsign.slice(-2), callsign, '01 A ' + callsign.slice(-3) + ' AA', online, 40.8 + metres / 111195],
        )
      ).rows[0].id as number;
    free = await add('00011', 'Алиев Вали', true, 100);
    busy = await add('00012', 'Каримов Саид', true, 3000);
    off = await add('00013', 'Назаров Шерзод', false, 6000);
    // смена и запись пути первого водителя: 10 минут свободной езды, обрыв связи на 5 минут, 5 минут с клиентом
    await db.query(`INSERT INTO driver_sessions (driver_id, started_at) VALUES ($1, now() - interval '40 minutes'), ($2, now() - interval '40 minutes')`, [free, busy]);
    const pts: string[] = [];
    for (let i = 0; i <= 60; i++) pts.push(`(${free}, now() - interval '30 minutes' + interval '${i * 10} seconds', ${40.8 + (i * 60) / 111195}, 69.2, 21.6, 'free', NULL)`);
    for (let i = 0; i <= 30; i++) pts.push(`(${free}, now() - interval '15 minutes' + interval '${i * 10} seconds', ${40.8 + (3600 + i * 100) / 111195}, 69.2, 36, 'with_client', 777)`);
    await db.query(`INSERT INTO driver_positions (driver_id, at, lat, lon, speed_kmh, mode, order_id) VALUES ${pts.join(',')}`);

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureApp(app as NestExpressApplication);
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    token = (await (await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'oper', password: 'пароль-оператора-1' }) })).json()).token;
    w = await page();
  });
  afterAll(async () => {
    if (w) await closePage(w);
    await app.close();
    await db.onModuleDestroy();
  });
  afterEach(() => {
    expect(w.__errors).toEqual([]);
  });

  it('после входа открыты два окна: заказы и положение экипажей; у каждого своя закладка', async () => {
    expect(tabs()).toEqual(['Текущие/Предварительные заказы', 'Положение экипажей']);
    expect(win('orders').querySelector('.wtt').textContent).toBe('Текущие/Предварительные заказы');
    expect([...win('orders').querySelectorAll('[data-tab]')].map((b: any) => b.querySelector('span').textContent)).toEqual(['1: Текущие', '2: Предварительные', '3: Недавно выполненные', '4: Проблемные']);
    // карта сюда не загрузилась: окно говорит об этом, а счётчики экипажей внизу всё равно верные
    expect(part('map', 'map').textContent).toContain('Карта не загрузилась');
    expect(part('map', 'count').textContent).toBe('На линии: 2');
    expect(w.document.getElementById('s-drv').textContent).toBe('2');
    expect(w.document.getElementById('who').textContent).toBe('Оператор · Бука');
  });

  it('новый заказ: клавиша Insert открывает отдельное окно, после «Создать» оно закрывается, заказ выделен в «Текущих»', async () => {
    key('Insert');
    // окно открыто сразу, и курсор уже в поле телефона: первые цифры номера, набранные следом, не пропадают
    expect(win('order')).toBeTruthy();
    expect(w.document.activeElement).toBe(part('order', 'phone'));
    expect(tabs()).toContain('Новый заказ');
    type(part('order', 'phone'), '+998 90 111 22 33');
    await until(() => part('order', 'card').textContent.includes('Новый клиент'), 'карточка звонящего');
    type(part('order', 'from'), 'Больница, приёмный покой');
    type(part('order', 'to'), 'Базар');
    type(part('order', 'comment'), 'у ворот');
    // Enter в поле адреса создаёт заказ; второй Enter, пока запрос идёт, второго заказа не создаёт
    key('Enter', part('order', 'to'));
    key('Enter', part('order', 'to'));
    await until(() => !win('order'), 'окно заказа закрылось');
    expect(Number((await db.query('SELECT count(*) AS n FROM orders')).rows[0].n)).toBe(1);
    const row = await until(() => rows('orders').find((r) => r.textContent.includes('Больница, приёмный покой')), 'заказ в таблице');
    expect(row.className).toContain('sel');
    expect(row.className).toContain('s-searching'); // точки на карте нет: заказ ждёт в эфире
    expect(win('orders').querySelector('[data-n="live"]').textContent).toBe('1');
    expect(part('orders', 'count').textContent).toBe('1/1');
    expect(toastText()).toMatch(/Заказ №\d+: Поиск/);
  });

  it('набранный, но не созданный заказ: Esc спрашивает, прежде чем закрыть окно', async () => {
    win('orders').querySelector('[data-do="new"]').click();
    await until(() => win('order'), 'окно нового заказа');
    type(part('order', 'phone'), '+998 90 000 00 00');
    let asked = 0;
    w.confirm = () => { asked++; return false; };
    key('Escape');
    expect(asked).toBe(1);
    expect(win('order')).toBeTruthy(); // оператор передумал закрывать
    w.confirm = () => { asked++; return true; };
    key('Escape');
    expect(asked).toBe(2);
    expect(win('order')).toBeNull();
    w.confirm = () => true;
  });

  it('карточка заказа: двойной щелчок по строке, назначить водителя вручную, изменить, отменить с причиной', async () => {
    const row = rows('orders')[0];
    const id = Number(row.dataset.id);
    dbl(row);
    await until(() => part('order', 'info')?.textContent.includes('№ ' + id) && part('order', 'as'), 'карточка заказа');
    expect(tabs()).toContain(`Заказ № ${id} · Поиск`);
    expect(part('order', 'info').textContent).toContain('у ворот');
    // назначить вручную: в списке только свободные водители
    const options = [...part('order', 'as').querySelectorAll('option')].map((o: any) => o.textContent);
    expect(options.some((t) => t.startsWith('00011 · Алиев Вали'))).toBe(true);
    expect(options.some((t) => t.includes('Назаров'))).toBe(false);
    part('order', 'as').value = String(free);
    part('order', 'assign').click();
    await until(() => tabs().includes(`Заказ № ${id} · Едет к клиенту`), 'водитель назначен');
    expect(part('order', 'info').textContent).toContain('00011 Алиев Вали');
    await until(() => rows('orders')[0]?.className.includes('s-assigned'), 'строка заказа обновилась');
    expect(rows('orders')[0].textContent).toContain('00011');
    // правка: новое «куда» и телефон для связи
    part('order', 'ed').click();
    type(part('order', 'ed-to'), 'Автовокзал');
    type(part('order', 'ed-contact'), '+998901234567');
    part('order', 'ed-save').click();
    await until(() => part('order', 'info').textContent.includes('Автовокзал') && !part('order', 'ed-save'), 'правка сохранена');
    expect(part('order', 'info').textContent).toContain('+998901234567');
    // отмена с причиной из списка
    const reason = part('order', 'cr').querySelector('option').textContent;
    part('order', 'cancel').click();
    await until(() => tabs().includes(`Заказ № ${id} · Отменён`), 'заказ отменён');
    expect(part('order', 'info').textContent).toContain(reason);
    expect(part('order', 'cancel')).toBeNull(); // закрытый заказ больше не отменить и не назначить
    key('Escape');
    expect(win('order')).toBeNull();
    // заказ ушёл из «Текущих» в «Недавно выполненные»
    await until(() => win('orders').querySelector('[data-n="live"]').textContent === '0', 'текущих не осталось');
    win('orders').querySelector('[data-tab="done"]').click();
    expect(rows('orders').map((r) => Number(r.dataset.id))).toEqual([id]);
    expect(rows('orders')[0].className).toContain('s-cancelled');
    win('orders').querySelector('[data-tab="live"]').click();
  });

  it('предварительный заказ попадает на вкладку «Предварительные», вкладка переключается сама', async () => {
    key('Insert');
    await until(() => win('order'), 'окно нового заказа');
    type(part('order', 'phone'), '+998 90 111 22 33');
    type(part('order', 'from'), 'Ачамайли, 14-й дом');
    const at = new Date(Date.now() + 3 * 3600e3);
    part('order', 'at').value = new Date(at.getTime() - at.getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
    part('order', 'go').click();
    await until(() => !win('order'), 'окно заказа закрылось');
    await until(() => win('orders').querySelector('[data-tab="pre"]').className.includes('on'), 'вкладка «Предварительные»');
    expect(rows('orders')).toHaveLength(1);
    expect(rows('orders')[0].className).toContain('s-preliminary');
    expect(rows('orders')[0].textContent).toContain('через 2:59:');
    win('orders').querySelector('[data-tab="live"]').click();
  });

  it('экипажи: таблица с состоянием каждого, «Только на линии», поиск, выбор слышат другие окна', async () => {
    w.document.querySelector('#tools [data-open="crews"]').click();
    await until(() => rows('crews').length === 2, 'экипажи на линии');
    expect(rows('crews').map((r) => r.children[0].textContent)).toEqual(['00011', '00012']);
    expect(rows('crews')[0].children[1].textContent).toBe('Свободен');
    expect(rows('crews')[0].textContent).toContain('01 A 011 AA');
    part('crews', 'online').click();
    expect(rows('crews').map((r) => r.children[0].textContent)).toEqual(['00011', '00012', '00013']);
    expect(rows('crews')[2].children[1].textContent).toBe('Не на линии');
    expect(part('crews', 'sum').textContent).toBe('Свободен: 2 · Не на линии: 1');
    type(part('crews', 'q'), 'каримов');
    expect(rows('crews').map((r) => r.children[0].textContent)).toEqual(['00012']);
    type(part('crews', 'q'), '');
    // щелчок по экипажу: тот же позывной выбран в окне «Положение экипажей»
    rows('crews')[0].dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    expect(part('map', 'who').value).toBe(String(free));
    expect(part('crews', 'count').textContent).toBe('1/3');
  });

  it('трекинг экипажа: сколько был на линии, сколько ехал с заказом и без, сколько не записано', async () => {
    win('crews').querySelector('[data-do="track"]').click();
    await until(() => win('track'), 'окно трекинга');
    // последние 12 часов: проверка не зависит от того, в какое время суток она идёт
    win('track').querySelector('[data-pre="h12"]').click();
    await until(() => part('track', 'sum')?.textContent.includes('Всего пробег') && part('track', 'sum').textContent.includes('6,6'), 'итоги трекинга');
    expect(win('track').querySelector('.wtt').textContent).toMatch(/^Трекинг экипажа · 00011 Алиев Вали · \d\d\.\d\d \d\d:\d\d – \d\d\.\d\d \d\d:\d\d$/);
    // строки итогов: подпись -> значение
    const kv: Record<string, string> = Object.fromEntries([...part('track', 'sum').querySelectorAll('.kv')].map((r: any) => [r.children[0].textContent.trim(), r.children[1].textContent.replace(/\s+/g, ' ').trim()]));
    expect(kv['На линии']).toMatch(/^40 мин\d\d:\d\d–сейчас$/);
    expect(kv['В движении']).toBe('15 мин · 6,6 км');
    expect(kv['Стоял']).toBe('0 мин');
    expect(kv['Нет записи']).toMatch(/^25 мин/); // 40 минут на линии, записано 15: связь пропадала
    expect(kv['С заказом']).toBe('5 мин · 3 км');
    expect(kv['вёз клиента']).toBe('5 мин · 3 км');
    expect(kv['Без заказа']).toBe('10 мин · 3,6 км');
    expect(kv['Всего пробег']).toBe('6,6 км');
    expect(part('track', 'sum').querySelector('.tsharel').textContent).toBe('с заказом 33%без заказа 67%');
    // полоса занятий над ползунком: свободная езда, обрыв связи (пусто), поездка с клиентом
    const strip = [...part('track', 'line').querySelectorAll('i')].map((i: any) => i.title.split(' ').slice(0, -1).join(' '));
    expect(strip).toEqual(['Свободен', 'Везёт клиента']);
    // ползунок идёт по времени записи: в конце экипаж везёт клиента по заказу 777
    const pos = part('track', 'pos');
    pos.value = pos.max;
    pos.dispatchEvent(new w.Event('input', { bubbles: true }));
    expect(part('track', 'now').textContent).toContain('Везёт клиента · 36 км/ч · заказ № 777');
    // кнопка «раньше на такой же отрезок»: за предыдущие 12 часов записи нет
    part('track', 'prev').click();
    await until(() => part('track', 'sum').textContent.includes('Точек за это время нет'), 'пустой отрезок');
    expect(part('track', 'line').innerHTML).toBe('');
    expect([...win('track').querySelectorAll('[data-pre]')].filter((b: any) => b.className.includes('on'))).toHaveLength(0); // свой отрезок: ни одна готовая кнопка не нажата
    win('track').querySelector('[data-pre="h24"]').click();
    await until(() => part('track', 'sum').textContent.includes('6,6'), 'последние 24 часа');
  });

  it('звонок: карточка звонящего, «Такси» открывает новый заказ с номером, «Доставка» — операторскую доставки', async () => {
    process.env.CALLS_KEY = 'k'.repeat(32);
    const ring = (body: object, key = 'k'.repeat(32)) => fetch(`${base}/api/v1/calls/event`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-calls-key': key }, body: JSON.stringify({ serviceId, ...body }) });
    expect((await ring({ phone: '907770011' }, 'wrong-key')).status).toBe(401);
    expect((await fetch(`${base}/api/v1/calls`)).status).toBe(401);
    const opened: string[] = [];
    w.open = (u: string) => { opened.push(u); return null; };
    expect((await ring({ id: 'c1', phone: '90 777 00 11' })).status).toBe(200);
    await until(() => w.document.querySelector('.call.ringing') && /Новый клиент/.test(w.document.getElementById('calls').textContent), 'карточка звонка');
    expect(w.document.querySelector('.callp').textContent).toBe('+998 90 777 00 11');
    w.document.querySelector('.call [data-c="taxi"]').click();
    await until(() => part('order', 'phone')?.value === '+998907770011', 'новый заказ с номером');
    expect(w.document.querySelector('.call')).toBeNull();
    // передумал: из окна заказа тот же номер уходит в доставку
    part('order', 'toGo').click();
    expect(opened.pop()).toBe('https://admin.tarvuzgo.uz/orders/new?phone=%2B998907770011');
    await ring({ id: 'c2', phone: '+998907770022' });
    await until(() => w.document.querySelector('.call'), 'второй звонок');
    w.document.querySelector('.call [data-c="delivery"]').click();
    expect(opened.pop()).toBe('https://admin.tarvuzgo.uz/orders/new?phone=%2B998907770022');
    await new Promise((r) => setTimeout(r, 1300));
    expect(w.document.querySelector('.call')).toBeNull(); // взятый звонок не возвращается
    // третий вид: услуга исполнителя (мастер, грузовые, трезвый водитель, Дед Мороз) — заявка в админке суперапа
    await ring({ id: 'c3', phone: '+998907770033' });
    await until(() => w.document.querySelector('.call [data-c="service"]'), 'третий звонок');
    w.document.querySelector('.call [data-c="service"]').click();
    expect(opened.pop()).toBe('https://admin.tarvuztaxi.uz/#/jobs?phone=%2B998907770033');
    await new Promise((r) => setTimeout(r, 1300));
    expect(w.document.querySelector('.call')).toBeNull();
    key('Escape');
    delete process.env.CALLS_KEY;
  });

  it('связь с сервером пропала: вверху появляется заметная надпись со временем последних данных, вернулась — исчезает', async () => {
    const conn = w.document.getElementById('conn');
    expect(conn.style.display).toBe('none');
    const real = w.fetch;
    w.fetch = () => Promise.reject(new Error('нет сети'));
    await w.eval('refresh()');
    expect(conn.style.display).toBe('none'); // один сбой не в счёт
    await w.eval('refresh()');
    expect(conn.style.display).toBe('');
    expect(conn.textContent).toMatch(/^Нет связи с сервером · данные от \d\d:\d\d:\d\d$/);
    expect(rows('crews')).toHaveLength(3); // то, что было на экране, остаётся
    w.fetch = real;
    await w.eval('refresh()');
    expect(conn.style.display).toBe('none');
  });

  it('язык: подписи окон, закладок и таблиц переводятся без перезагрузки', async () => {
    w.document.querySelector('#bar [data-lang="uz"]').click();
    expect(tabs().slice(0, 3)).toEqual(['Joriy/Oldindan buyurtmalar', 'Ekipajlar joylashuvi', 'Ekipajlar']);
    expect(tabs()[3]).toMatch(/^Ekipaj trekingi · 00011/);
    expect(rows('crews')[0].children[1].textContent).toBe('Bo‘sh');
    expect(w.document.getElementById('who').textContent).toBe('Operator · Бука');
    expect(part('track', 'sum').textContent).toContain('Liniyada');
    w.document.querySelector('#bar [data-lang="ru"]').click();
    expect(tabs()[0]).toBe('Текущие/Предварительные заказы');
  });

  it('окна запоминаются: закрытое окно в следующий раз не открывается, открытые возвращаются', async () => {
    win('track').querySelector('.wb [data-a="x"]').click();
    expect(win('track')).toBeNull();
    const saved = JSON.parse(w.localStorage.getItem('op.wins.v2'));
    expect(saved.track.open).toBe(false);
    expect(saved.crews.open).toBe(true);
    // программу открыли заново на том же компьютере: возвращаются заказы, карта и экипажи, трекинга нет
    const again = await page('', { 'op.wins.v2': JSON.stringify(saved) });
    expect(tabs(again.document)).toEqual(['Текущие/Предварительные заказы', 'Положение экипажей', 'Экипажи']);
    expect(again.__errors).toEqual([]);
    await closePage(again);
  });

  it('вынесенное окно (на второй монитор): на странице одно окно на весь экран, без кнопок программы', async () => {
    const solo = await page(`?w=track&driverId=${free}`);
    await until(() => part('track', 'sum', solo.document)?.textContent.includes('Всего пробег'), 'трекинг в отдельном окне');
    expect(solo.document.querySelectorAll('.win')).toHaveLength(1);
    expect(solo.document.body.className).toContain('solo');
    expect(win('track', solo.document).className).toContain('solo');
    expect(solo.document.title).toMatch(/^Трекинг экипажа.* · Tarvuz$/);
    expect(part('track', 'who', solo.document).value).toBe(String(free));
    expect(solo.__errors).toEqual([]);
    await closePage(solo);
  });
});
