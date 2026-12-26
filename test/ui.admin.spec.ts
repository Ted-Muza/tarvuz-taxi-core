import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'fs';
import { JSDOM } from 'jsdom';
import { join } from 'path';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { configureApp } from '../src/configure';
import { DbService } from '../src/db/db.service';
import { seed } from '../src/db/seed';

/**
 * Страница «Управление» целиком: настоящие файлы страницы выполняются в окне браузера (jsdom) и ходят в настоящую службу
 * с проверочной базой. Так проверяется то, что человек делает мышью: открыть раздел, выбрать файл, нажать кнопку.
 */
const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb('страница управления в окне браузера', () => {
  let app: INestApplication;
  let db: DbService;
  let base: string;
  let token: string;
  let w: any;
  const web = join(__dirname, '..', 'web');
  const until = async (ok: () => unknown, what: string, ms = 4000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = ok();
      if (v) return v;
      if (Date.now() > end) throw new Error(`не дождались: ${what}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const $ = (id: string) => w.document.getElementById(id);
  /** Открыть раздел и дождаться его заголовка: разделы рисуются после ответа службы. */
  const TITLE: Record<string, string> = {
    sum: 'Сводка за день', ord: 'Журнал заказов', drv: 'Водители и машины', grp: 'Группы экипажей и правила', tar: 'Тарифы и черта города', atr: 'Атрибуты',
    cli: 'Клиенты', plc: 'Свой справочник адресов', stf: 'Операторы', rep: 'Отчёт', set: 'Настройки службы', log: 'Журнал действий',
  };
  const open = async (section: string) => {
    w.document.querySelector(`#adnav a[data-s="${section}"]`).click();
    await until(() => String($('admain').querySelector('h1')?.textContent ?? '').includes(TITLE[section]), `раздел ${section}`);
  };
  const toastText = () => String($('toast')?.textContent ?? '');

  beforeAll(async () => {
    process.env.OFFER_SWEEP = 'off';
    db = new DbService();
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await db.migrate();
    await seed(db);
    await new AuthService(db).createStaff('admin', 'пароль-админа-1', 'admin', null);
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureApp(app as NestExpressApplication);
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    token = (await (await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'admin', password: 'пароль-админа-1' }) })).json()).token;

    const dom = new JSDOM(readFileSync(join(web, 'admin/index.html'), 'utf8'), { url: `${base}/admin/`, runScripts: 'outside-only', pretendToBeVisual: true });
    w = dom.window;
    w.fetch = (u: string, o?: RequestInit) => fetch(new URL(u, base), o);
    w.TextDecoder = TextDecoder;
    w.confirm = () => true;
    w.HTMLElement.prototype.scrollIntoView = function () {};
    w.sessionStorage.setItem('tt', token);
    const errors: string[] = [];
    w.addEventListener('error', (e: any) => errors.push(String(e.message)));
    (w as any).__errors = errors;
    w.eval(`${readFileSync(join(web, 'shared/common.js'), 'utf8')}\n${readFileSync(join(web, 'admin/admin.js'), 'utf8')}`);
    await until(() => $('app').style.display === 'flex' && $('admain').innerHTML.length > 50, 'вход и первый раздел');
  });
  afterAll(async () => {
    // новые запросы страницы больше не уходят, начатые успевают закончиться: после закрытия окна им некуда писать ответ
    if (w) w.fetch = () => new Promise(() => undefined);
    await new Promise((r) => setTimeout(r, 400));
    w?.close();
    await app.close();
    await db.onModuleDestroy();
  });

  it('водители из файла Такси Мастер: проба, загрузка, «нет пароля», выдача пароля кнопкой', async () => {
    await open('drv');
    expect($('admain').textContent).toContain('Водителей пока нет');
    $('d-imp').click();
    await until(() => $('di-file'), 'форма загрузки');
    // файл в том виде, в каком его сохраняет Такси Мастер: кодировка Windows, «;», лишний столбец в конце
    const csv =
      'Наименование;Позывной;Водитель;Автомобиль;Группа экипажа;Основной телефон водителя;Запрет работы вне смен;ИД Водителя;ИД Автомобиля;Шашка;Наклейка;Индивидуальная сдача с заказа;Статический приоритет;Динамический приоритет;Приоритет по рейтингу;Суммарный приоритет;Персональный статический приоритет;\r\n' +
      '029 Алиев;00029;Алиев Вали Ганиевич;00029 [Chevrolet Cobalt] (OQ) 01A111AA;BO`KA;+998901110001;;12;7;;;;3;0;0;3;;\r\n' +
      '038 Каримов;00038;Каримов Саид;00038 [Daewoo ] (белый) 01b222bb;BO`KA;901110002;;13;8;;;;0;0;0;0;;\r\n' +
      '040 Усмонов;00040;"Усмонов; Жасур";00040 [Chevrolet Nexia] (QORA) 01C333CC;Комфорт;998901110003;;14;9;;;;0;0;0;0;;\r\n' +
      '041 Плохой;00041;Плохой Телефон;00041 [Kia Sonet] (OQ) 01D444DD;BO`KA;123;;15;10;;;;0;0;0;0;;\r\n';
    const bytes = new Uint8Array([...csv].map((ch) => { const c = ch.charCodeAt(0); return c < 128 ? c : c === 0x401 ? 0xa8 : c === 0x451 ? 0xb8 : c - 0x410 + 0xc0; }));
    expect(new TextDecoder('windows-1251').decode(bytes)).toBe(csv);
    // у окна jsdom файл не умеет arrayBuffer() (у настоящих браузеров умеет), поэтому файл здесь — простой объект с теми же полями
    const file = { name: 'TarvuzExport_crews.csv', size: bytes.length, arrayBuffer: async () => bytes.buffer };
    Object.defineProperty($('di-file'), 'files', { value: [file], configurable: true });
    $('di-file').dispatchEvent(new w.Event('change'));
    await until(() => $('di-out').textContent.includes('В файле'), 'отчёт пробы');
    // группы «Комфорт» у нас нет, один телефон негодный: двое пройдут, двое нет
    expect($('di-out').textContent.replace(/\s+/g, ' ')).toContain('В файле: 4');
    expect($('di-out').textContent.replace(/\s+/g, ' ')).toContain('Будет добавлено: 2 (BO`KA: 2)');
    expect($('di-out').textContent).toContain('группы «Комфорт» нет');
    expect($('di-out').textContent).toContain('неверный номер телефона');
    expect(Number((await db.query('SELECT count(*) AS n FROM drivers')).rows[0].n)).toBe(0); // проба ничего не записала
    // выбираем группу для «остальных»: проходит трое
    const sel = $('di-group');
    sel.value = sel.options[1].value;
    sel.dispatchEvent(new w.Event('change'));
    await until(() => $('di-out').textContent.replace(/\s+/g, ' ').includes('Будет добавлено: 3'), 'пересчёт пробы');
    expect($('di-go').textContent).toContain('3');
    $('di-go').click();
    await until(() => $('admain').textContent.includes('00029') && !$('di-file'), 'список после загрузки');
    expect((w as any).__errors).toEqual([]);
    const rows = (await db.query('SELECT callsign, full_name, phone, car_brand, car_model, car_color, car_plate, priority, note, password_hash FROM drivers ORDER BY callsign')).rows;
    expect(rows).toEqual([
      { callsign: '00029', full_name: 'Алиев Вали Ганиевич', phone: '+998901110001', car_brand: 'Chevrolet', car_model: 'Cobalt', car_color: 'OQ', car_plate: '01A111AA', priority: 3, note: 'Такси Мастер: водитель 12, машина 7', password_hash: null },
      { callsign: '00038', full_name: 'Каримов Саид', phone: '+998901110002', car_brand: 'Daewoo', car_model: null, car_color: 'белый', car_plate: '01B222BB', priority: 0, note: 'Такси Мастер: водитель 13, машина 8', password_hash: null },
      { callsign: '00040', full_name: 'Усмонов; Жасур', phone: '+998901110003', car_brand: 'Chevrolet', car_model: 'Nexia', car_color: 'QORA', car_plate: '01C333CC', priority: 0, note: 'Такси Мастер: водитель 14, машина 9', password_hash: null },
    ]);
    // в списке у каждого пометка «нет пароля»
    expect((($('admain').textContent as string).match(/нет пароля/g) ?? []).length).toBe(3);

    // карточка: «Придумать пароль» ставит восемь цифр, после сохранения водитель входит с ними
    w.document.querySelector('[data-edit]').click();
    await until(() => $('d-pass'), 'карточка водителя');
    const gen = [...w.document.querySelectorAll('#d-form button')].find((b: any) => b.textContent === 'Придумать пароль') as any;
    gen.click();
    const pass = $('d-pass').value as string;
    expect(pass).toMatch(/^\d{8}$/);
    const phone = $('d-phone').value as string;
    $('d-save').click();
    await until(() => toastText().includes('Карточка сохранена'), 'сохранение карточки');
    const login = await fetch(`${base}/api/v1/auth/driver/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, password: pass }) });
    expect(login.status).toBe(201);
    await until(() => (($('admain').textContent as string).match(/нет пароля/g) ?? []).length === 2, 'пометка снята у того, кому выдан пароль');
    expect((w as any).__errors).toEqual([]);
  });

  it('остальные разделы открываются без ошибок', async () => {
    for (const s of ['sum', 'ord', 'grp', 'tar', 'atr', 'cli', 'plc', 'stf', 'rep', 'set', 'log']) await open(s);
    expect((w as any).__errors).toEqual([]);
  });

  it('тарифы: заготовка из Такси Мастер добавляется с чертой города, ступени и галочки сохраняются', async () => {
    await open('tar');
    // у единственного тарифа карточка раскрыта сразу
    const boka = (await db.query(`SELECT id FROM tariffs WHERE code='boka'`)).rows[0].id as number;
    await until(() => $(`ts-${boka}`), 'карточка тарифа «Бўка»');
    $('tpl-show').click();
    await until(() => w.document.querySelector('[data-tpl="tun-boka"]'), 'заготовки');
    expect($('tpl-body').textContent).toContain('цена минуты поездки по городу: 200 сум');
    // без выбора черты города тариф не добавляется
    w.document.querySelector('[data-tpl="tun-boka"]').click();
    await until(() => toastText().includes('Сначала выберите'), 'просьба выбрать черту');
    $('tpl-bound').value = String(boka);
    w.document.querySelector('[data-tpl="tun-boka"]').click();
    await until(() => w.document.querySelectorAll('[data-tar]').length === 2, 'второй тариф в списке');
    const added = (await db.query(`SELECT id, params FROM tariffs WHERE code='tm-tun-boka'`)).rows[0];
    expect(added.params).toMatchObject({ name: 'TUN/Бўка', round_up: false, tm_unverified: true, city: { min_cost: 5900, steps: [{ up_to_km: 1, price: 2500 }, { up_to_km: 2, price: 2300 }, { up_to_km: 3, price: 2000 }, { up_to_km: 4, price: 1900 }], price_after: 2000 } });
    expect(added.params.city_polygon).toHaveLength(48); // черта взята у «Бўка»
    // карточка нового тарифа раскрыта: видны все четыре ступени и предупреждение, что расчёт не сверен
    await until(() => $(`ts-${added.id}`), 'карточка нового тарифа');
    expect($(`tcard-${added.id}`).textContent).toContain('с чеками Такси Мастер не сверялся');
    const val = (path: string) => (w.document.querySelector(`input[data-t="${added.id}"][data-p="${path}"]`) as any).value;
    expect([val('city.steps.3.price'), val('city.steps.3.up_to_km'), val('city.included_km')]).toEqual(['1900', '4', '0.001']);
    // добавляем пятую ступень, меняем цену и галочку округления, сохраняем
    $(`tstep-${added.id}`).click();
    await until(() => w.document.querySelector(`input[data-t="${added.id}"][data-p="city.steps.4.price"]`), 'пятая ступень');
    const set = (path: string, v: string) => { const i = w.document.querySelector(`input[data-t="${added.id}"][data-p="${path}"]`) as any; i.value = v; i.dispatchEvent(new w.Event('input')); };
    set('city.steps.4.price', '1800');
    set('city.steps.4.up_to_km', '6');
    const up = w.document.querySelector(`input[data-tb="${added.id}"][data-p="round_up"]`) as any;
    expect(up.checked).toBe(false);
    up.checked = true;
    $(`ts-${added.id}`).click();
    await until(() => toastText().includes('Тариф сохранён'), 'сохранение тарифа');
    const saved = (await db.query('SELECT params FROM tariffs WHERE id=$1', [added.id])).rows[0].params;
    expect(saved.city.steps).toEqual([{ up_to_km: 1, price: 2500 }, { up_to_km: 2, price: 2300 }, { up_to_km: 3, price: 2000 }, { up_to_km: 4, price: 1900 }, { up_to_km: 6, price: 1800 }]);
    expect(saved).toMatchObject({ round_up: true, wait_in_minimum: true, tm_unverified: true });
    expect(saved.city_polygon).toHaveLength(48);
    // повторно ту же заготовку добавить нельзя: в списке она помечена
    await until(() => $('tpl-show'), 'раздел перерисован');
    $('tpl-show').click();
    await until(() => $('tpl-body').textContent.includes('добавлен'), 'пометка «добавлен»');
    expect(w.document.querySelector('[data-tpl="tun-boka"]')).toBeNull();
    expect((w as any).__errors).toEqual([]);
  });

  it('быстрые переходы между разделами: опоздавший ответ не рисуется поверх нового раздела', async () => {
    const click = (s: string) => w.document.querySelector(`#adnav a[data-s="${s}"]`).click();
    // «Водители» ждут ответа службы; пока он идёт, человек уже нажал «Настройки»
    click('drv');
    click('grp');
    click('log');
    click('set');
    await until(() => String($('admain').querySelector('h1')?.textContent ?? '').includes(TITLE.set), 'настройки');
    await new Promise((r) => setTimeout(r, 300)); // даём опоздавшим ответам прийти
    expect(String($('admain').querySelector('h1')?.textContent)).toContain(TITLE.set);
    expect((w as any).__errors).toEqual([]);
  });
});
