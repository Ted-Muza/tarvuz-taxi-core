// Общее для операторской и управления: язык, запросы, вход, карта.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let LANG = localStorage.getItem('lang') === 'uz' ? 'uz' : 'ru';
/** Текст на выбранном языке: tr('по-русски', 'o‘zbekcha'). */
const tr = (ru, uz) => (LANG === 'uz' && uz ? uz : ru);
const num = (n) => (n == null || n === '' ? '' : Math.round(Number(n)).toLocaleString('ru-RU').replace(/\u00a0/g, ' '));
const sum = (n) => (n == null ? '—' : num(n) + ' ' + tr('сум', 'so‘m'));
const hm = (d) => new Date(d).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const dm = (d) => new Date(d).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', '');
const today = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
const FIN = ['done', 'cancelled', 'no_show'];
const STATE = () => ({
  new: tr('Новый', 'Yangi'), preliminary: tr('Предварительный', 'Oldindan'), searching: tr('Поиск', 'Qidiruv'), offered: tr('Предложен', 'Taklif qilindi'), assigned: tr('Едет к клиенту', 'Mijozga ketyapti'),
  arrived: tr('На месте', 'Joyida'), in_trip: tr('В пути', 'Yo‘lda'), payment: tr('Расчёт', 'Hisob-kitob'), done: tr('Выполнен', 'Bajarildi'), cancelled: tr('Отменён', 'Bekor qilindi'), no_show: tr('Клиент не вышел', 'Mijoz chiqmadi'),
});
const CLS = { searching: 'bad', new: 'bad', arrived: 'go', in_trip: 'go', done: 'go', cancelled: 'bad', no_show: 'bad' };
const distM = (a, b) => { const r = Math.PI / 180, R = 6371008.8, x = (b.lat - a.lat) * r, y = (b.lon - a.lon) * r; return 2 * R * Math.asin(Math.sqrt(Math.sin(x / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(y / 2) ** 2)); };
const kmTxt = (m) => (m / 1000).toFixed(1).replace('.', ',') + ' ' + tr('км', 'km');
const attrName = (a) => (LANG === 'uz' && a.nameUz ? a.nameUz : a.name);
/** Метка запроса, по которой сервер узнаёт повтор. Работает и там, где страница открыта не по https (в локальной сети). */
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16)));

/** Постоянные надписи страницы: у элемента русский текст и data-uz с узбекским (для полей: data-uz-ph). */
function applyLang() {
  document.documentElement.lang = LANG;
  document.querySelectorAll('[data-uz]').forEach((el) => { if (el.dataset.ru == null) el.dataset.ru = el.textContent; el.textContent = LANG === 'uz' ? el.dataset.uz : el.dataset.ru; });
  document.querySelectorAll('[data-uz-ph]').forEach((el) => { if (el.dataset.ruPh == null) el.dataset.ruPh = el.placeholder; el.placeholder = LANG === 'uz' ? el.dataset.uzPh : el.dataset.ruPh; });
  document.querySelectorAll('[data-lang]').forEach((b) => b.classList.toggle('on', b.dataset.lang === LANG));
}
function setLang(l) { LANG = l; localStorage.setItem('lang', l); applyLang(); if (window.onLang) window.onLang(); }

let token = sessionStorage.getItem('tt') || '', me = null, cat = null, sid = 1;
function toast(msg, err) { const t = $('toast'); t.textContent = msg; t.className = err ? 'err' : ''; t.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(() => (t.style.display = 'none'), err ? 6000 : 2500); }
async function api(path, method = 'GET', body) {
  const r = await fetch('/api/v1/' + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
  if (r.status === 401 && token) { logout(); throw new Error(tr('Войдите заново', 'Qayta kiring')); }
  if (!r.ok) throw new Error((Array.isArray(j?.message) ? j.message.join(', ') : j?.message) || tr('Ошибка ', 'Xato ') + r.status);
  return j;
}
const act = async (fn, ok) => { try { const r = await fn(); if (ok) toast(ok); return r ?? true; } catch (e) { toast(e.message, true); return null; } };
function logout() { token = ''; sessionStorage.removeItem('tt'); if (window.onLogout) window.onLogout(); $('app').style.display = 'none'; $('login').style.display = 'flex'; }

/** Вход. roles: кому открыта эта страница. После входа вызывается start(). */
function initLogin(roles, start) {
  const enter = async () => {
    try { me = await api('auth/me'); if (!roles.includes(me.role)) { token = ''; sessionStorage.removeItem('tt'); throw new Error(tr('Эта страница вам недоступна', 'Bu sahifa sizga yopiq')); } cat = await api('catalog'); sid = cat.serviceId; } catch (e) { $('lerr').textContent = token ? '' : e.message; token = ''; sessionStorage.removeItem('tt'); $('login').style.display = 'flex'; return; }
    $('login').style.display = 'none'; $('app').style.display = 'flex';
    const svc = cat.services.find((s) => s.id === sid)?.name || '';
    if ($('who')) $('who').textContent = ({ admin: tr('Администратор', 'Administrator'), partner: tr('Партнёр', 'Hamkor'), operator: tr('Оператор', 'Operator') }[me.role]) + ' · ' + svc;
    start();
  };
  $('go').addEventListener('click', async () => {
    $('lerr').textContent = '';
    try {
      const r = await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: $('lg').value, password: $('pw').value }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.message || tr('Ошибка входа', 'Kirishda xato'));
      token = j.token; sessionStorage.setItem('tt', token); $('pw').value = ''; enter();
    } catch (e) { $('lerr').textContent = e.message; }
  });
  $('pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('go').click(); });
  $('lg').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('pw').focus(); });
  $('out').addEventListener('click', logout);
  document.querySelectorAll('[data-lang]').forEach((b) => b.addEventListener('click', () => setLang(b.dataset.lang)));
  applyLang();
  if (token) enter(); else $('login').style.display = 'flex';
}

/** Карта: своя карта Узбекистана (файл в нашем хранилище), а если она не загрузилась, плитки OpenStreetMap. */
function makeMap(id, onClick) {
  if (!window.L) { $(id).innerHTML = `<div class="mute" style="padding:16px">${tr('Карта не загрузилась: проверьте интернет и обновите страницу.', 'Xarita yuklanmadi: internetni tekshirib, sahifani yangilang.')}</div>`; return null; }
  const map = L.map(id).setView(cat?.map?.center || [40.8087, 69.1988], 14);
  // по очереди: плитки со своего сервера (подробнее, с названиями улиц), файл своей карты в хранилище, и только потом OpenStreetMap
  map.baseName = '';
  (async () => {
    if (cat?.map?.server !== false) try {
      const st = await (await fetch('/tiles/styles.json')).json();
      if (st?.[0]?.id) { L.tileLayer(`/tiles/styles/${st[0].id}/{z}/{x}/{y}.png`, { maxZoom: 19, attribution: '© OpenStreetMap · Tarvuz' }).addTo(map); map.baseName = 'own-server'; return; }
    } catch {}
    const pm = cat?.map?.pmtiles;
    if (window.protomapsL && pm) {
      try {
        const r = await fetch(pm, { headers: { Range: 'bytes=0-6' } });
        const head = new TextDecoder().decode(new Uint8Array(await r.arrayBuffer()).slice(0, 7));
        if (r.ok && head === 'PMTiles') { protomapsL.leafletLayer({ url: pm, flavor: 'light', lang: LANG === 'uz' ? 'uz' : 'ru', maxDataZoom: 14, attribution: '© OpenStreetMap · Tarvuz' }).addTo(map); map.baseName = 'own-file'; return; }
      } catch {}
    }
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map); map.baseName = 'osm';
  })();
  if (onClick) map.on('click', (e) => onClick({ lat: e.latlng.lat, lon: e.latlng.lng }));
  setTimeout(() => map.invalidateSize(), 80);
  // место под карту поменяло размер (окно растянули, строка кнопок над картой перенеслась): карта подстраивается сама
  if (window.ResizeObserver) { const ro = new ResizeObserver(() => map.invalidateSize()); ro.observe($(id)); map.on('unload', () => ro.disconnect()); }
  return map;
}
const mkIcon = (cls) => L.divIcon({ className: '', html: `<div class="mk ${cls}"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] });
