const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => (n == null ? '' : Math.round(Number(n)).toLocaleString('ru-RU').replace(/\u00a0/g, ' '));
const sum = (n) => (n == null ? '—' : num(n) + ' сум');
const hm = (d) => new Date(d).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const dm = (d) => new Date(d).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', '');
const today = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
const STATE = { new: 'Новый', preliminary: 'Предварительный', searching: 'Поиск', offered: 'Предложен', assigned: 'Едет к клиенту', arrived: 'На месте', in_trip: 'В пути', payment: 'Расчёт', done: 'Выполнен', cancelled: 'Отменён', no_show: 'Клиент не вышел' };
const CLS = { searching: 'bad', new: 'bad', arrived: 'go', in_trip: 'go', done: 'go', cancelled: 'bad', no_show: 'bad' };
const FIN = ['done', 'cancelled', 'no_show'];
const distM = (a, b) => { const r = Math.PI / 180, R = 6371008.8, x = (b.lat - a.lat) * r, y = (b.lon - a.lon) * r; return 2 * R * Math.asin(Math.sqrt(Math.sin(x / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(y / 2) ** 2)); };
const kmTxt = (m) => (m / 1000).toFixed(1).replace('.', ',') + ' км';

let token = sessionStorage.getItem('tt') || '', me = null, cat = null, sid = 1, reasons = { operator: [] };
let orders = [], drivers = [], openId = null, filter = 'live', A = null, B = null, pick = null, timer = null, groupId = null, attrs = new Set(), lastPts = [], map, layer;

function toast(msg, err) { const t = $('toast'); t.textContent = msg; t.className = err ? 'err' : ''; t.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(() => (t.style.display = 'none'), err ? 6000 : 2500); }
async function api(path, method = 'GET', body) {
  const r = await fetch('/api/v1/' + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
  if (r.status === 401 && token) { logout(); throw new Error('Войдите заново'); }
  if (!r.ok) throw new Error((Array.isArray(j?.message) ? j.message.join(', ') : j?.message) || 'Ошибка ' + r.status);
  return j;
}
const act = async (fn, ok) => { try { const r = await fn(); if (ok) toast(ok); return r ?? true; } catch (e) { toast(e.message, true); return null; } };

// ---------- вход ----------
$('go').addEventListener('click', async () => {
  $('lerr').textContent = '';
  try {
    const r = await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: $('lg').value, password: $('pw').value }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.message || 'Ошибка входа');
    token = j.token; sessionStorage.setItem('tt', token); $('pw').value = ''; start();
  } catch (e) { $('lerr').textContent = e.message; }
});
$('pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('go').click(); });
$('lg').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('pw').focus(); });
$('out').addEventListener('click', logout);
function logout() { token = ''; sessionStorage.removeItem('tt'); clearInterval(timer); $('app').style.display = 'none'; $('login').style.display = 'flex'; }

// ---------- запуск ----------
async function start() {
  try { me = await api('auth/me'); cat = await api('catalog'); } catch { return logout(); }
  sid = cat.serviceId; groupId = cat.groups[0]?.id ?? null;
  reasons = await api('cancel-reasons?serviceId=' + sid).catch(() => ({ operator: [] }));
  $('login').style.display = 'none'; $('app').style.display = 'flex';
  const svc = cat.services.find((s) => s.id === sid)?.name || '';
  $('who').textContent = (me.role === 'admin' ? 'Администратор' : me.role === 'partner' ? 'Партнёр' : 'Оператор') + ' · ' + svc;
  $('m-title').textContent = 'Карта · ' + svc; $('ad-host').textContent = location.host;
  $('segAd').style.display = me.role === 'operator' ? 'none' : '';
  chips();
  if (!map && window.L) {
    map = L.map('map').setView([40.8087, 69.1988], 14);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
    layer = L.layerGroup().addTo(map);
    map.on('click', (e) => { const p = { lat: e.latlng.lat, lon: e.latlng.lng }; const w = pick || (!A ? 'A' : 'B'); if (w === 'A') A = p; else B = p; pick = null; pts(); });
  }
  if (!window.L) $('map').innerHTML = '<div class="mute" style="padding:16px">Карта не загрузилась: проверьте интернет и обновите страницу.</div>';
  setTimeout(() => map && map.invalidateSize(), 60);
  await refresh(); clearInterval(timer); timer = setInterval(refresh, 3000);
}
document.querySelectorAll('#seg button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#seg button').forEach((x) => x.classList.toggle('on', x === b));
  $('op').style.display = b.dataset.v === 'op' ? 'flex' : 'none'; $('ad').style.display = b.dataset.v === 'ad' ? 'flex' : 'none';
  if (b.dataset.v === 'ad') section(cur); else setTimeout(() => map && map.invalidateSize(), 60);
}));

async function refresh() {
  try { [orders, drivers] = await Promise.all([api('orders-recent?serviceId=' + sid), api('drivers?serviceId=' + sid)]); } catch { return; }
  $('s-act').textContent = orders.filter((o) => !FIN.includes(o.state)).length;
  $('s-drv').textContent = drivers.filter((d) => d.status !== 'offline').length;
  if (openId) { try { const o = await api('orders/' + openId); const i = orders.findIndex((x) => x.id === openId); if (i >= 0) orders[i] = o; } catch {} }
  if (!document.activeElement?.closest('#orders')) renderOrders();
  renderFree(); near(); draw();
}

// ---------- таблица заказов ----------
document.querySelectorAll('#o-tabs .chip').forEach((c) => c.addEventListener('click', () => { filter = c.dataset.f; document.querySelectorAll('#o-tabs .chip').forEach((x) => x.classList.toggle('on', x === c)); $('o-title').textContent = { live: 'Заказы в работе', done: 'Завершённые за двое суток', bad: 'Проблемные' }[filter]; renderOrders(); }));
function renderOrders() {
  const live = orders.filter((o) => !FIN.includes(o.state)), fin = orders.filter((o) => FIN.includes(o.state)), bad = orders.filter((o) => o.needsReview || (o.state === 'searching' && Date.now() - new Date(o.createdAt) > 180e3));
  $('o-n1').textContent = live.length; $('o-n2').textContent = fin.length; $('o-n3').textContent = bad.length;
  const list = filter === 'live' ? live : filter === 'done' ? fin : bad;
  if (!list.length) { $('orders').innerHTML = `<tr><td colspan="6" class="mute" style="padding:18px 10px">${filter === 'live' ? 'Сейчас заказов в работе нет. Новый заказ создаётся слева.' : 'Пусто.'}</td></tr>`; return; }
  $('orders').innerHTML = list.map((o) => {
    const age = Date.now() - new Date(o.createdAt);
    const wait = o.state === 'searching' ? ' ' + Math.floor(age / 60000) + ':' + String(Math.floor((age / 1000) % 60)).padStart(2, '0') : '';
    return `<tr class="row" data-id="${o.id}"><th>${o.id}</th><td>${hm(o.createdAt)}</td><td>${esc(o.pickup.text)}${o.destination ? ' → ' + esc(o.destination.text) : ''}<div class="mute">${esc(o.client.name || '')} ${esc(o.client.phone)}</div></td>
      <td>${o.driver ? esc((o.driver.callsign || '') + ' · ' + (o.driver.car || o.driver.name)) : ''}</td>
      <td><span class="pill ${CLS[o.state] || ''}">${STATE[o.state] || o.state}${wait}</span>${o.needsReview ? '<div class="mute" style="color:var(--redd)">на проверку</div>' : ''}</td>
      <td class="r">${o.total != null ? num(o.total) : o.estimate != null ? '≈ ' + num(o.estimate) : ''}</td></tr>${openId === o.id ? detail(o) : ''}`;
  }).join('');
  document.querySelectorAll('#orders tr.row').forEach((tr) => tr.addEventListener('click', () => { const id = Number(tr.dataset.id); openId = openId === id ? null : id; renderOrders(); draw(); const o = orders.find((x) => x.id === id); if (openId && map && o?.pickup.lat != null) map.panTo([o.pickup.lat, o.pickup.lon]); if (openId) refresh(); }));
  document.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', async () => { const id = b.dataset.cancel; if (await act(() => api(`orders/${id}/cancel`, 'POST', { reason: $('cr-' + id).value }), 'Заказ отменён')) { document.activeElement.blur(); refresh(); } }));
  document.querySelectorAll('[data-assign]').forEach((b) => b.addEventListener('click', async () => { const id = b.dataset.assign, driverId = Number($('as-' + id).value); if (!driverId) return toast('Выберите водителя', true); if (await act(() => api(`orders/${id}/assign`, 'POST', { driverId }), 'Водитель назначен')) { document.activeElement.blur(); refresh(); } }));
}
function detail(o) {
  const live = !FIN.includes(o.state), free = drivers.filter((d) => d.status === 'free');
  const ev = (o.events || []).map((e) => `${hm(e.at)} ${STATE[e.to_state] || e.to_state}${e.reason ? ' (' + esc(e.reason) + ')' : ''}`).join(' · ');
  const rc = o.receipt, parts = rc ? [['посадка', rc.boarding], ['расстояние', rc.distance], ['ожидание', rc.waiting], ['остановки', rc.stops], ...(rc.surcharges || []).map((s) => [s.name, s.amount])].filter((p) => p[1]).map((p) => `${esc(p[0])} ${num(p[1])}`).join(' + ') : '';
  return `<tr><td colspan="6" style="background:#FAFCFB;font-size:13px;line-height:1.6">
    ${o.driver ? `Водитель: <b>${esc(o.driver.callsign || '')} ${esc(o.driver.name)}</b> · ${esc(o.driver.car || '')}<br>` : ''}
    ${o.contactPhone ? `Звонить на: ${esc(o.contactPhone)}${o.passenger ? ' · ' + esc(o.passenger) : ''}<br>` : ''}${o.comment ? `Комментарий: ${esc(o.comment)}<br>` : ''}
    ${o.surcharges?.length ? `Атрибуты: ${esc(o.surcharges.map((s) => s.name).join(', '))}<br>` : ''}
    ${rc ? `Чек: ${parts} = <b>${sum(o.total)}</b>${o.meter?.totalKm != null ? ' · ' + Number(o.meter.totalKm).toFixed(2).replace('.', ',') + ' км' : ''}<br>` : ''}
    ${o.cancelReason ? `Причина отмены: ${esc(o.cancelReason)}<br>` : ''}${o.reviewReasons?.length ? `<span style="color:var(--redd)">Проверить: ${esc(o.reviewReasons.join(', '))}</span><br>` : ''}
    <span class="mute">${ev}</span>
    ${live ? `<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><select id="as-${o.id}" style="flex:1 1 180px"><option value="">Назначить вручную…</option>${free.map((d) => `<option value="${d.id}">${esc(d.callsign || '')} · ${esc(d.name)}${o.pickup.lat != null && d.lat != null ? ' · ' + kmTxt(distM(d, o.pickup)) : ''}</option>`).join('')}</select><button class="btn sm" data-assign="${o.id}">Назначить</button>
      <select id="cr-${o.id}" style="flex:1 1 180px">${(reasons.operator.length ? reasons.operator : ['Клиент отказался']).map((r) => `<option>${esc(r)}</option>`).join('')}</select><button class="btn red sm" data-cancel="${o.id}">Отменить заказ</button></div>` : ''}</td></tr>`;
}

// ---------- свободные водители и карта ----------
function renderFree() {
  const free = drivers.filter((d) => d.status === 'free').map((d) => ({ d, m: A && d.lat != null ? distM(d, A) : null })).sort((x, y) => (x.m ?? 1e12) - (y.m ?? 1e12));
  const busy = drivers.filter((d) => d.status === 'busy').length, off = drivers.filter((d) => d.status === 'offline').length;
  $('free').innerHTML = (free.length ? free.map(({ d, m }) => `<div style="display:flex;justify-content:space-between;gap:8px"><div><b>${esc(d.callsign || '—')}</b> · ${esc(d.car || d.name)}</div><div class="mute">${m != null ? kmTxt(m) + ' до А' : d.lat == null ? 'нет координат' : 'свободен'}</div></div>`).join('') : '<div class="mute">Свободных водителей на линии нет.</div>') + `<div class="mute" style="border-top:1px solid var(--line);padding-top:8px">На заказе: ${busy} · не на линии: ${off}</div>`;
}
const icon = (cls) => L.divIcon({ className: '', html: `<div class="mk ${cls}"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] });
function draw() {
  if (!layer) return; layer.clearLayers();
  drivers.filter((d) => d.lat != null && d.status !== 'offline').forEach((d) => L.marker([d.lat, d.lon], { icon: icon(d.status === 'free' ? '' : 'busy') }).bindTooltip(`${d.callsign || ''} ${d.name}`).addTo(layer));
  orders.filter((o) => !FIN.includes(o.state) && o.pickup.lat != null && o.id !== openId).forEach((o) => L.marker([o.pickup.lat, o.pickup.lon], { icon: icon('ord') }).bindTooltip('№' + o.id + ' ' + o.pickup.text).addTo(layer));
  const o = orders.find((x) => x.id === openId);
  if (o?.pickup.lat != null) { L.marker([o.pickup.lat, o.pickup.lon], { icon: icon('a') }).bindTooltip('№' + o.id + ' подача').addTo(layer); if (o.destination?.lat != null) { L.marker([o.destination.lat, o.destination.lon], { icon: icon('b') }).addTo(layer); L.polyline([[o.pickup.lat, o.pickup.lon], [o.destination.lat, o.destination.lon]], { color: '#0F4D2E', weight: 4, dashArray: '8 6' }).addTo(layer); } }
  if (A) L.marker([A.lat, A.lon], { icon: icon('a') }).bindTooltip('А: новый заказ', { permanent: true, direction: 'top' }).addTo(layer);
  if (B) L.marker([B.lat, B.lon], { icon: icon('b') }).bindTooltip('Б', { permanent: true, direction: 'top' }).addTo(layer);
  if (A && B) L.polyline([[A.lat, A.lon], [B.lat, B.lon]], { color: '#0F4D2E', weight: 3, dashArray: '8 6' }).addTo(layer);
}

// ---------- карточка клиента ----------
let cardT;
$('n-phone').addEventListener('input', () => { clearTimeout(cardT); cardT = setTimeout(loadCard, 450); });
async function loadCard() {
  lastPts = []; $('histBox').style.display = 'none';
  if ($('n-phone').value.replace(/\D/g, '').length < 9) { $('c-card').innerHTML = ''; return; }
  const c = await api('clients/card?phone=' + encodeURIComponent($('n-phone').value)).catch(() => null);
  if (!c) return;
  if (!c.known) { $('c-card').innerHTML = '<div style="font-size:20px;font-weight:700">Новый клиент</div><div class="mute" style="font-size:14px">Заказов с этого номера ещё не было</div>'; return; }
  if (c.name && !$('n-name').value) $('n-name').value = c.name;
  lastPts = c.lastPoints || [];
  const total = c.orders.done + c.orders.cancelled + c.orders.noShow, last = c.history[0];
  $('c-card').innerHTML = `<div><div style="font-size:20px;font-weight:700">${esc(c.name || 'Без имени')}</div><div style="font-size:14px;color:var(--mute)">${esc(c.phone)}${c.orders.done >= 5 ? ' · постоянный клиент' : ''}${c.category !== 'normal' ? ' · список: ' + esc(c.category) : ''}</div></div>
    ${c.activeOrder ? `<div style="color:var(--redd);font-weight:700">Уже есть активный заказ №${c.activeOrder.id}</div>` : ''}
    <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:10px 0"><div class="stat"><b>${total}</b><span class="mute">всего заказов</span></div><div class="stat"><b>${c.orders.done}</b><span class="mute">выполнено</span></div><div class="stat"><b>${c.orders.cancelled + c.orders.noShow}</b><span class="mute">отмен и невыходов</span></div></div>
    <div style="font-size:13px;line-height:1.5">${last ? `Последний заказ: ${dm(last.at)}, ${esc(last.pickup)}${last.destination ? ' → ' + esc(last.destination) : ''}${last.total != null ? ', ' + sum(last.total) : ''}<br>` : ''}${c.frequentRoute ? `Чаще всего едет: ${esc(c.frequentRoute.pickup)} → ${esc(c.frequentRoute.destination || '')}, ${c.frequentRoute.times} раз<br>` : ''}${c.orders.fromPhone >= c.orders.fromApp ? 'Обычно заказывает по телефону' : 'Обычно заказывает из приложения'} · бонусы ${num(c.bonus) || 0}${c.note ? '<br>Заметка: ' + esc(c.note) : ''}</div>
    ${lastPts.length ? `<div style="display:flex;flex-direction:column;gap:6px;margin-top:10px"><div style="font-size:12px;font-weight:600;color:var(--mute)">Последние адреса</div>${lastPts.map((p, i) => `<button class="addr" data-i="${i}">F${i + 1} · ${esc(p.text)}</button>`).join('')}</div>` : ''}`;
  document.querySelectorAll('.addr').forEach((b) => b.addEventListener('click', () => useAddr(Number(b.dataset.i))));
  $('hist').innerHTML = c.history.map((h) => `<tr><th>${dm(h.at)}</th><td>${esc(h.pickup)}${h.destination ? ' → ' + esc(h.destination) : ''}</td><td><span style="font-weight:600;color:${h.state === 'done' ? 'var(--g)' : FIN.includes(h.state) ? 'var(--redd)' : 'var(--ink)'}">${STATE[h.state] || h.state}${h.cancelReason ? ': ' + esc(h.cancelReason) : ''}</span></td><td class="r">${num(h.total)}</td></tr>`).join('');
  $('histBox').style.display = c.history.length ? '' : 'none';
}
function useAddr(i) {
  const p = lastPts[i]; if (!p) return;
  const toA = !$('n-from').value;
  $(toA ? 'n-from' : 'n-to').value = p.text;
  if (p.lat != null) { if (toA) A = { lat: p.lat, lon: p.lon }; else B = { lat: p.lat, lon: p.lon }; if (toA && map) map.panTo([p.lat, p.lon]); }
  pts();
}
document.addEventListener('keydown', (e) => {
  if ($('app').style.display === 'none' || $('op').style.display === 'none') return;
  if (['F1', 'F2', 'F3'].includes(e.key) && lastPts.length) { e.preventDefault(); useAddr(Number(e.key[1]) - 1); }
  if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.id?.startsWith('n-')) { e.preventDefault(); if (e.target.id === 'n-phone') $('n-from').focus(); else $('n-go').click(); }
});

// ---------- новый заказ ----------
function chips() {
  $('n-chips').innerHTML = cat.groups.map((g) => `<div class="chip ${g.id === groupId ? 'on' : ''}" data-g="${g.id}">${esc(g.name)}</div>`).join('') + cat.attributes.map((a) => `<div class="chip ${attrs.has(a.name) ? 'on' : ''}" data-a="${esc(a.name)}">${esc(a.name)}${a.amount ? ' +' + num(a.amount) : a.percent ? ' +' + a.percent + '%' : ''}</div>`).join('');
  document.querySelectorAll('#n-chips [data-g]').forEach((c) => c.addEventListener('click', () => { groupId = Number(c.dataset.g); chips(); est(); }));
  document.querySelectorAll('#n-chips [data-a]').forEach((c) => c.addEventListener('click', () => { attrs.has(c.dataset.a) ? attrs.delete(c.dataset.a) : attrs.add(c.dataset.a); chips(); est(); }));
}
$('pickA').addEventListener('click', (e) => { e.preventDefault(); pick = 'A'; toast('Нажмите на карте место подачи'); });
$('pickB').addEventListener('click', (e) => { e.preventDefault(); pick = 'B'; toast('Нажмите на карте место назначения'); });
function pts() { $('a-st').innerHTML = A ? '<b style="color:var(--g)">· точка А стоит</b>' : ''; $('b-st').innerHTML = B ? '<b style="color:var(--g)">· точка Б стоит</b>' : ''; draw(); renderFree(); near(); est(); }
function near() {
  const f = A ? drivers.filter((d) => d.status === 'free' && d.lat != null).map((d) => ({ d, m: distM(d, A) })).sort((x, y) => x.m - y.m)[0] : null;
  $('n-near').textContent = !A ? 'точка А не выбрана: заказ уйдёт в эфир' : f ? `${f.d.callsign || ''} · ${f.d.car || f.d.name} · ${kmTxt(f.m)}` : 'свободных рядом нет: заказ уйдёт в эфир';
}
let estN = 0;
async function est() {
  const n = ++estN;
  if (!A || !B || !groupId) { $('n-est').textContent = '—'; $('n-estl').textContent = 'Поставьте точки А и Б на карте, чтобы увидеть сумму'; return; }
  const r = await api('orders-estimate', 'POST', { serviceId: sid, groupId, pickup: A, destination: B, attributes: [...attrs] }).catch(() => null);
  if (n !== estN || !r) return;
  $('n-est').textContent = sum(r.total); $('n-estl').textContent = `Примерно · ${String(r.km).replace('.', ',')} км${attrs.size ? ' · ' + [...attrs].join(', ').toLowerCase() : ''}`;
}
$('n-go').addEventListener('click', async () => {
  if (!$('n-phone').value.trim()) return toast('Введите телефон клиента', true);
  if (!$('n-from').value.trim()) return toast('Введите адрес подачи', true);
  $('n-go').disabled = true;
  const r = await act(() => api('orders', 'POST', {
    serviceId: sid, groupId, clientPhone: $('n-phone').value, clientName: $('n-name').value || undefined, source: 'phone',
    contactPhone: $('n-contact').value || undefined, passenger: $('n-pass').value || undefined,
    pickup: { text: $('n-from').value, ...(A || {}) }, destination: $('n-to').value ? { text: $('n-to').value, ...(B || {}) } : undefined,
    comment: $('n-comment').value || undefined, attributes: [...attrs], requestId: crypto.randomUUID(),
  }));
  $('n-go').disabled = false;
  if (!r) return;
  toast(`Заказ №${r.id} создан: ${STATE[r.state] || r.state}`);
  A = B = null; attrs = new Set(); lastPts = []; ['n-phone', 'n-name', 'n-from', 'n-to', 'n-contact', 'n-pass', 'n-comment'].forEach((i) => ($(i).value = '')); $('c-card').innerHTML = ''; $('histBox').style.display = 'none';
  chips(); pts(); openId = r.id; filter = 'live'; document.querySelectorAll('#o-tabs .chip').forEach((x) => x.classList.toggle('on', x.dataset.f === 'live')); refresh(); $('n-phone').focus();
});

// ================= управление =================
let cur = 'sum';
document.querySelectorAll('#adnav a').forEach((a) => a.addEventListener('click', () => section(a.dataset.s)));
const head = (t, extra = '') => `<div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px"><h1>${t}</h1><div style="font-size:13px;color:var(--mute)">${extra}</div></div>`;
const dateBar = (id) => `<div style="display:flex;gap:8px;max-width:320px"><input type="date" id="${id}" value="${today()}"><button class="btn sm" id="${id}-go">Показать</button></div>`;
async function section(s) {
  cur = s; document.querySelectorAll('#adnav a').forEach((a) => a.classList.toggle('on', a.dataset.s === s));
  const m = $('admain'), svc = 'Служба: ' + (cat.services.find((x) => x.id === sid)?.name || '');
  const admin = me.role === 'admin';
  if (s === 'sum') {
    m.innerHTML = head('Сводка за день', svc) + dateBar('sd') + '<div id="sumBody"></div>';
    const load = async () => {
      const d = await api(`reports/daily?serviceId=${sid}&date=${$('sd').value}`).catch((e) => (toast(e.message, true), null)); if (!d) return;
      const rides = d.orders.byState?.done || 0;
      $('sumBody').innerHTML = `<div class="cards" style="margin-bottom:16px">
        <div class="box"><span class="mute">Заказов</span><b>${d.orders.created}</b><span style="font-size:12px;color:var(--g);font-weight:600">выполнено ${d.orders.donePercent}%</span></div>
        <div class="box"><span class="mute">Выручка водителей</span><b>${num(d.money.ridesTotal) || 0}</b><span class="mute">средний чек ${rides ? num(d.money.ridesTotal / rides) : '—'}</span></div>
        <div class="box"><span class="mute">Комиссия службы</span><b>${num(d.money.commission) || 0}</b><span class="mute">это выручка службы</span></div>
        <div class="box"><span class="mute">Среднее время назначения</span><b>${d.orders.avgAssignSeconds} с</b><span class="mute">на линии ${drivers.filter((x) => x.status !== 'offline').length} водителей</span></div>
        <div class="box"><span class="mute">На проверку</span><b style="color:${d.orders.needsReview ? 'var(--redd)' : 'inherit'}">${d.orders.needsReview}</b><span class="mute">заказы с расхождением</span></div></div>
        <div style="display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start">
        <div class="box" style="flex:1 1 320px"><div class="h" style="margin-bottom:8px">Деньги</div><table class="t"><tbody>
          <tr><th>Наличные</th><td class="r">${sum(d.money.cash)}</td></tr><tr><th>Карта</th><td class="r">${sum(d.money.card)}</td></tr>
          <tr><th>Налог с водителей (удержан)</th><td class="r">${sum(d.money.taxWithheld)}</td></tr><tr><th>Пополнения баланса</th><td class="r">${sum(d.money.topups)}</td></tr><tr><th>Выплаты водителям</th><td class="r">${sum(d.money.payouts)}</td></tr></tbody></table></div>
        <div class="box" style="flex:1 1 320px"><div class="h" style="margin-bottom:8px">Заказы по состояниям</div><table class="t"><tbody>${Object.entries(d.orders.byState || {}).map(([k, v]) => `<tr><th>${STATE[k] || k}</th><td class="r">${v}</td></tr>`).join('') || '<tr><td class="mute">Заказов нет</td></tr>'}</tbody></table>
          ${d.cancelReasons.length ? `<div class="h" style="margin:14px 0 8px">Причины отмен</div><table class="t"><tbody>${d.cancelReasons.map((r) => `<tr><th>${esc(r.reason)}</th><td>${esc(r.by)}</td><td class="r">${r.count}</td></tr>`).join('')}</tbody></table>` : ''}</div></div>`;
    };
    $('sd-go').addEventListener('click', load); load();
  }
  if (s === 'tar') {
    const list = await api('tariffs-full?serviceId=' + sid).catch(() => []);
    m.innerHTML = head('Тарифы', svc) + list.map((t) => tariffBox(t, admin)).join('');
    list.forEach((t) => tariffBind(t, admin));
  }
  if (s === 'drv') {
    await refresh();
    m.innerHTML = head('Водители и машины', svc) + (admin ? `<div class="box" style="display:flex;flex-direction:column;gap:10px"><div class="h">Новый водитель</div><div class="gridf">
      <label class="f">Имя<input id="d-name"></label><label class="f">Телефон (это логин)<input id="d-phone" inputmode="tel" placeholder="+998"></label><label class="f">Позывной<input id="d-call"></label>
      <label class="f">Машина<input id="d-car" placeholder="Cobalt белый 01 A 123 AA"></label><label class="f">Группа<select id="d-group">${cat.groups.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></label><label class="f">Пароль (от 8 символов)<input id="d-pass" autocomplete="off"></label></div>
      <div><button class="btn" id="d-go">Завести водителя</button></div></div>` : '') +
      `<div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:560px"><thead><tr><th>Позывной</th><th>Водитель</th><th>Машина</th><th>Состояние</th><th class="r">Баланс</th><th></th></tr></thead><tbody>${drivers.map((d) => `<tr><th>${esc(d.callsign || '')}</th><td>${esc(d.name)}</td><td>${esc(d.car || '')}</td><td><span class="pill ${d.status === 'free' ? 'go' : ''}">${{ free: 'свободен', busy: 'на заказе №' + d.orderId, offline: 'не на линии', break: 'перерыв' }[d.status]}</span></td><td class="r" style="${d.balance < 0 ? 'color:var(--redd);font-weight:700' : ''}">${num(d.balance) || 0}</td><td class="r"><button class="btn line sm" data-top="${d.id}">Пополнить</button>${admin ? ` <button class="btn line sm" data-pw="${d.id}">Новый пароль</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="mute">Водителей пока нет.</td></tr>'}</tbody></table></div></div>`;
    $('d-go')?.addEventListener('click', async () => { if (await act(() => api('drivers', 'POST', { serviceId: sid, groupId: Number($('d-group').value), fullName: $('d-name').value, phone: $('d-phone').value, callsign: $('d-call').value, car: $('d-car').value, password: $('d-pass').value }), 'Водитель заведён: вход по телефону и паролю')) section('drv'); });
    document.querySelectorAll('[data-top]').forEach((b) => b.addEventListener('click', async () => { const v = prompt('Сумма пополнения, сум'); if (!v) return; if (await act(() => api(`drivers/${b.dataset.top}/balance`, 'POST', { kind: 'topup', amount: Number(v.replace(/\D/g, '')), note: 'пополнение' }), 'Баланс пополнен')) section('drv'); }));
    document.querySelectorAll('[data-pw]').forEach((b) => b.addEventListener('click', async () => { const v = prompt('Новый пароль водителя (от 8 символов)'); if (!v) return; await act(() => api('drivers/password', 'POST', { driverId: Number(b.dataset.pw), password: v }), 'Пароль изменён, прежние входы водителя закрыты'); }));
  }
  if (s === 'stf') {
    if (!admin) { m.innerHTML = head('Операторы и роли', svc) + '<div class="box mute">Раздел доступен администратору.</div>'; return; }
    const st = await api('staff').catch(() => []);
    m.innerHTML = head('Операторы и роли', svc) + `<div class="box" style="display:flex;flex-direction:column;gap:10px"><div class="h">Новый сотрудник</div><div class="gridf"><label class="f">Логин<input id="s-login" autocapitalize="off"></label><label class="f">Имя<input id="s-name"></label><label class="f">Роль<select id="s-role"><option value="operator">Оператор</option><option value="partner">Партнёр (только просмотр своей службы)</option><option value="admin">Администратор</option></select></label><label class="f">Пароль (от 8 символов)<input id="s-pass" autocomplete="off"></label></div><div><button class="btn" id="s-go">Завести сотрудника</button></div></div>
      <div class="box"><table class="t"><thead><tr><th>Логин</th><th>Имя</th><th>Роль</th><th>Состояние</th></tr></thead><tbody>${st.map((x) => `<tr><th>${esc(x.login)}</th><td>${esc(x.full_name)}</td><td>${{ admin: 'Администратор', operator: 'Оператор', partner: 'Партнёр' }[x.role] || esc(x.role)}</td><td>${x.active ? 'работает' : 'отключён'}</td></tr>`).join('')}</tbody></table></div>`;
    $('s-go').addEventListener('click', async () => { if (await act(() => api('staff', 'POST', { login: $('s-login').value, role: $('s-role').value, fullName: $('s-name').value, password: $('s-pass').value, serviceId: sid }), 'Сотрудник заведён')) section('stf'); });
  }
  if (s === 'rep') {
    m.innerHTML = head('Отчёт по водителям за день', svc) + dateBar('rd') + '<div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:640px"><thead><tr><th>Позывной</th><th>Водитель</th><th class="r">Часов на линии</th><th class="r">Выполнил</th><th class="r">Оборот</th><th class="r">Предложено</th><th class="r">Принял</th><th class="r">Отказался</th><th class="r">Пропустил</th></tr></thead><tbody id="repBody"></tbody></table></div></div>';
    const load = async () => { const d = await api(`reports/drivers?serviceId=${sid}&date=${$('rd').value}`).catch((e) => (toast(e.message, true), null)); if (!d) return; $('repBody').innerHTML = d.drivers.map((r) => `<tr><th>${esc(r.callsign || '')}</th><td>${esc(r.name)}</td><td class="r">${String(r.onlineHours).replace('.', ',')}</td><td class="r">${r.done}</td><td class="r">${num(r.total) || 0}</td><td class="r">${r.offered}</td><td class="r">${r.accepted}</td><td class="r">${r.refused}</td><td class="r">${r.missed}</td></tr>`).join('') || '<tr><td colspan="9" class="mute">Нет данных.</td></tr>'; };
    $('rd-go').addEventListener('click', load); load();
  }
  if (s === 'log') {
    const a = admin ? await api('audit?limit=200').catch(() => []) : [];
    const ACT = { order_cancel: 'Отмена заказа', order_assign: 'Ручное назначение', balance_topup: 'Пополнение баланса', balance_payout: 'Выплата', balance_fine: 'Штраф', balance_bonus: 'Премия', balance_manual: 'Ручная правка баланса', driver_groups: 'Группы водителя', tariff_save: 'Изменение тарифа', payment_confirmed: 'Оплата картой подтверждена' };
    m.innerHTML = head('Журнал действий', svc) + (admin ? `<div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:560px"><thead><tr><th>Когда</th><th>Кто</th><th>Действие</th><th>Над чем</th><th>Подробности</th></tr></thead><tbody>${a.map((r) => `<tr><th>${dm(r.at)}</th><td>${r.actorKind === 'staff' ? 'сотрудник ' + r.actorId : esc(r.actorKind)}</td><td>${ACT[r.action] || esc(r.action)}</td><td>${{ order: 'заказ', driver: 'водитель', tariff: 'тариф' }[r.entity] || esc(r.entity)} ${r.entityId ?? ''}</td><td class="mute">${esc(r.action === 'tariff_save' ? 'прежние и новые числа сохранены' : Object.entries(r.details || {}).map(([k, v]) => k + ': ' + (typeof v === 'object' ? JSON.stringify(v) : v)).join(', '))}</td></tr>`).join('') || '<tr><td colspan="5" class="mute">Записей пока нет.</td></tr>'}</tbody></table></div></div>` : '<div class="box mute">Раздел доступен администратору.</div>');
  }
}
function tariffBox(t, admin) {
  const p = t.params, ro = admin ? '' : 'disabled', st = (z, i, k) => (z.steps?.[i]?.[k] ?? '');
  const inp = (path, v) => `<input data-t="${t.id}" data-p="${path}" value="${v ?? ''}" inputmode="decimal" ${ro}>`;
  const two = (label, path) => `<tr><th>${label}</th><td>${inp('city.' + path, p.city[path])}</td><td>${inp('country.' + path, p.country[path])}</td></tr>`;
  const step = (i, label) => `<tr><th>${label}</th><td><div style="display:flex;gap:6px;align-items:center">${inp(`city.steps.${i}.price`, st(p.city, i, 'price'))}<span class="mute">до</span>${inp(`city.steps.${i}.up_to_km`, st(p.city, i, 'up_to_km'))}<span class="mute">км</span></div></td><td><div style="display:flex;gap:6px;align-items:center">${inp(`country.steps.${i}.price`, st(p.country, i, 'price'))}<span class="mute">до</span>${inp(`country.steps.${i}.up_to_km`, st(p.country, i, 'up_to_km'))}<span class="mute">км</span></div></td></tr>`;
  const ns = (p.time_surcharges || [])[0];
  return `<div class="box" style="display:flex;flex-direction:column;gap:14px;max-width:900px"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px"><div style="font-size:16px;font-weight:700">Тариф «${esc(p.name || t.name)}»</div>${admin ? `<button class="btn" id="ts-${t.id}">Сохранить</button>` : '<span class="mute">менять тариф может администратор</span>'}</div>
    <div style="overflow-x:auto"><table class="t" style="min-width:520px"><thead><tr><th style="width:34%">Параметр</th><th style="width:33%">По городу</th><th style="width:33%">За городом</th></tr></thead><tbody>
    ${two('Минимальная стоимость', 'min_cost')}${two('Посадка', 'boarding')}${step(0, 'Цена км, первая ступень')}${step(1, 'Цена км, вторая ступень')}${two('Цена км далее', 'price_after')}</tbody></table></div>
    <div class="gridf"><label class="f">Бесплатное ожидание, мин${inp('free_wait_min', p.free_wait_min)}</label><label class="f">Минута ожидания, сум${inp('wait_price_min', p.wait_price_min)}</label><label class="f">Минута остановки, сум${inp('stop_price_min', p.stop_price_min)}</label><label class="f">Округление вверх до, сум${inp('round_to', p.round_to)}</label>
    ${ns ? `<label class="f">${esc(ns.name)} ${esc(ns.from)}–${esc(ns.to)}, сум${inp('time_surcharges.0.amount', ns.amount)}</label>` : ''}</div>
    <div style="background:var(--pale);border-radius:10px;padding:12px 14px;font-size:13px;line-height:1.6;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><b>Проверка тарифа:</b> поездка <input id="tk-${t.id}" value="3" style="width:64px;padding:6px 8px"> км по городу, ожидание <input id="tw-${t.id}" value="5" style="width:64px;padding:6px 8px"> мин = <b id="tr-${t.id}">…</b></div></div>`;
}
function tariffRead(t) {
  const p = JSON.parse(JSON.stringify(t.params));
  document.querySelectorAll(`input[data-t="${t.id}"]`).forEach((i) => {
    const path = i.dataset.p.split('.'), raw = i.value.trim().replace(/\s/g, '').replace(',', '.');
    let o = p; for (let k = 0; k < path.length - 1; k++) { const key = path[k], next = /^\d+$/.test(path[k + 1]) ? [] : {}; if (o[key] == null) o[key] = next; o = o[key]; }
    if (raw === '') delete o[path[path.length - 1]]; else o[path[path.length - 1]] = Number(raw);
  });
  for (const z of [p.city, p.country]) z.steps = (z.steps || []).filter((s) => s && s.price != null && s.up_to_km != null).sort((a, b) => a.up_to_km - b.up_to_km);
  return p;
}
function tariffBind(t, admin) {
  const check = async () => { const r = await api('tariffs-check', 'POST', { params: tariffRead(t), km: Number($('tk-' + t.id).value.replace(',', '.')), waitMin: Number($('tw-' + t.id).value) }).catch(() => null); $('tr-' + t.id).textContent = r ? [['посадка', r.boarding], ['расстояние', r.distance], ['ожидание', r.waiting]].filter((x) => x[1]).map((x) => `${x[0]} ${num(x[1])}`).join(' + ') + ` = ${sum(r.total)}${r.minimumApplied ? ' (минимальная стоимость)' : ''}` : 'проверьте числа'; };
  let h; const later = () => { clearTimeout(h); h = setTimeout(check, 350); };
  document.querySelectorAll(`input[data-t="${t.id}"], #tk-${t.id}, #tw-${t.id}`).forEach((i) => i.addEventListener('input', later)); check();
  if (admin) $('ts-' + t.id).addEventListener('click', async () => { if (!confirm('Сохранить тариф? Новые заказы сразу будут считаться по этим числам.')) return; if (await act(() => api('tariffs/' + t.id, 'POST', { params: tariffRead(t) }), 'Тариф сохранён')) section('tar'); });
}
if (token) start();
