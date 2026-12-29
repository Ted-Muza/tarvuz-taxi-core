// Операторская Tarvuz: окна, как в привычной диспетчерской программе.
// Этот файл: вход, общие данные (заказы и водители обновляются каждые 3 секунды), кнопки вверху, открытие окон.
// Сами окна лежат в файлах w-*.js, а то, как окна двигаются и запоминаются, в wm.js.
const PARAMS = new URLSearchParams(location.search);
/** Страница открыта как одно вынесенное окно (на втором мониторе): его вид. */
const SOLO = WIN[PARAMS.get('w')] ? PARAMS.get('w') : null;
let orders = [], drivers = [], reasons = { operator: [] }, timer = null, selOrder = null, selDriver = null, booted = false;

/** Чем занят экипаж: подписи и цвета одни во всех окнах. */
const MODES = () => ({
  offline: tr('Не на линии', 'Liniyada emas'), break: tr('Перерыв', 'Tanaffus'), free: tr('Свободен', 'Bo‘sh'), offered: tr('Предложен заказ', 'Buyurtma taklif qilindi'),
  to_client: tr('Едет к клиенту', 'Mijozga ketyapti'), waiting: tr('Ждёт клиента', 'Mijozni kutyapti'), with_client: tr('Везёт клиента', 'Mijozni olib ketyapti'),
});
/** Состояние экипажа словами: перерыв на доставку — не отдых, оператор должен это видеть. */
const modeText = (d) => (d.mode === 'break' && d.breakReason === 'delivery' ? tr('Везёт доставку', 'Yetkazib bermoqda') : MODES()[d.mode] || d.mode);
const MODE_COLOR = { offline: '#8A9690', break: '#5F7384', free: '#1B8A3E', offered: '#C98A00', to_client: '#1D6FD1', waiting: '#8B3FC7', with_client: '#D62839' };
/** Промежуток времени: 4:07, 1:02:15. */
const span = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const groupName = (id) => cat?.groups.find((g) => g.id === id)?.name || '';
/**
 * Меняет содержимое, только когда оно стало другим. Данные приходят каждые 3 секунды, и без этого таблица мигала бы,
 * сбрасывала выделенный мышью текст и изредка теряла щелчок (строку заменили между нажатием и отпусканием кнопки).
 * Идущие часы в ячейках (сколько заказ в состоянии, сколько экипаж свободен) в сравнении не участвуют: их ведёт таймер окна.
 */
function setHtml(el, html) {
  const sig = html.replace(/(<span data-(?:clock|since|seen)="\d+"[^>]*>)[^<]*/g, '$1');
  if (el.__sig === sig) return false;
  el.__sig = sig; el.innerHTML = html;
  return true;
}
const tashkentDay = (d) => new Date(new Date(d).getTime() + 5 * 3600e3).toISOString().slice(0, 10);

// ---- окна в разных окнах программы слышат друг друга: выбран заказ или экипаж, что-то изменилось, вышли
const bus = (() => { try { return new BroadcastChannel('tarvuz-op'); } catch { return null; } })();
const tell = (m) => { try { bus?.postMessage(m); } catch { /* канал закрыт */ } };
function selectOrder(id, fromWin, focusIt, quiet) {
  selOrder = id;
  WM.each((w) => { if (w.id !== fromWin) w.api?.select?.('order', id, !!focusIt); });
  if (!quiet) tell({ t: 'order', id, focus: !!focusIt });
}
function selectDriver(id, fromWin, focusIt, quiet) {
  selDriver = id;
  WM.each((w) => { if (w.id !== fromWin) w.api?.select?.('driver', id, !!focusIt); });
  if (!quiet) tell({ t: 'driver', id, focus: !!focusIt });
}
if (bus) bus.onmessage = (e) => {
  const m = e.data || {};
  if (!booted) return;
  if (m.t === 'order') selectOrder(m.id, null, m.focus, true);
  else if (m.t === 'driver') selectDriver(m.id, null, m.focus, true);
  else if (m.t === 'changed') refresh();
  else if (m.t === 'lang' && m.lang !== LANG) { LANG = m.lang; localStorage.setItem('lang', LANG); applyLang(); relabel(); }
  else if (m.t === 'logout' && token) logout();
  else if (m.t === 'created' && !SOLO) orderCreated(m.order, true);
};

// ---- открыть окно
const popUrl = (kind, p) => location.pathname + '?w=' + kind + Object.entries(p || {}).filter(([, v]) => v != null && typeof v !== 'object').map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('');
function openWin(kind, p = {}) {
  const def = WIN[kind]; if (!def) return null;
  // вынесенное окно своих окон не держит: всё остальное открывается так же отдельно
  if (SOLO && WM.list().length) { WM.popup(popUrl(kind, p), kind); return null; }
  const id = def.id ? def.id(p) : kind;
  const had = WM.get(id);
  if (had) { had.api?.show?.(p); return WM.focus(id); }
  const w = WM.open({ id, kind, title: def.title(p), geo: def.geo, keep: def.keep !== false && !SOLO, solo: !!SOLO, pop: kind === 'order' && !p.id ? null : () => popUrl(kind, p), build: (win) => { win.params = p; return def.build(win, p); } });
  if (SOLO && w) document.title = w.title + ' · Tarvuz';
  return w;
}

// ---- пока кнопка мыши нажата, окна не перерисовываются: иначе кнопку или строку могло бы заменить прямо под рукой,
// и щелчок пропал бы. Отложенная отрисовка выполняется, как только кнопку отпустили.
let heldAt = 0, lateRender = false;
/** Кнопка мыши сейчас нажата (не дольше 5 секунд: отпустить её могли и за пределами окна). */
const mouseHeld = () => heldAt > 0 && Date.now() - heldAt < 5000;
document.addEventListener('mousedown', () => { heldAt = Date.now(); }, true);
document.addEventListener('mouseup', () => { heldAt = 0; if (lateRender) { lateRender = false; setTimeout(renderAll, 0); } }, true);
window.addEventListener('blur', () => { heldAt = 0; });
function renderAll() {
  if (mouseHeld()) { lateRender = true; return; }
  WM.each((w) => w.api?.render?.());
}

// ---- данные
let failed = 0, lastOk = 0;
/** Связь с сервером пропала: оператор видит это сразу и знает, от какого времени данные на экране. Один сбой не в счёт. */
function connection() {
  const el = $('conn'), lost = failed >= 2;
  el.style.display = lost ? '' : 'none';
  if (lost) el.textContent = tr('Нет связи с сервером', 'Server bilan aloqa yo‘q') + (lastOk ? ` · ${tr('данные от', 'ma’lumotlar vaqti')} ${new Date(lastOk).toLocaleTimeString('ru-RU')}` : '');
}
async function refresh() {
  try { [orders, drivers] = await Promise.all([api('orders-recent?limit=200&serviceId=' + sid), api('drivers?serviceId=' + sid)]); } catch { failed++; connection(); return; }
  failed = 0; lastOk = Date.now(); connection();
  $('s-act').textContent = orders.filter((o) => !FIN.includes(o.state)).length;
  $('s-drv').textContent = drivers.filter((d) => d.status !== 'offline').length;
  renderAll();
}
/** Оператор что-то изменил: свои окна обновляются сразу, остальные окна программы узнают об этом. */
async function dataChanged() { tell({ t: 'changed' }); await refresh(); }
/** Заказ создан: он появляется в таблице и выделяется, вкладка переключается на нужную. */
async function orderCreated(order, heard) {
  if (!heard) tell({ t: 'created', order: { id: order.id, state: order.state } });
  await refresh();
  const w = WM.get('orders');
  if (w) { w.api?.showTab?.(order.state === 'preliminary' ? 'pre' : 'live'); selectOrder(order.id, null, false, true); }
}

function relabel() {
  if (me && cat) $('who').textContent = ({ admin: tr('Администратор', 'Administrator'), partner: tr('Партнёр', 'Hamkor'), operator: tr('Оператор', 'Operator') }[me.role]) + ' · ' + (cat.services.find((s) => s.id === sid)?.name || '');
  WM.each((w) => { if (WIN[w.kind]) WM.setTitle(w.id, WIN[w.kind].title(w.params || {})); w.api?.render?.(); w.api?.lang?.(); });
}

document.querySelectorAll('#tools [data-open]').forEach((b) => b.addEventListener('click', () => openWin(b.dataset.open)));
document.querySelectorAll('#tools [data-arr]').forEach((b) => b.addEventListener('click', () => WM.arrange(b.dataset.arr)));
document.addEventListener('keydown', (e) => {
  if ($('app').style.display === 'none') return;
  // Insert: новый заказ из любого окна (Shift+Insert и Ctrl+Insert остаются вставкой и копированием)
  if (e.key === 'Insert' && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) { e.preventDefault(); openWin('order'); return; }
  WM.active()?.api?.key?.(e);
});

initLogin(['admin', 'operator'], async () => {
  reasons = await api('cancel-reasons?serviceId=' + sid).catch(() => ({ operator: [] }));
  $('toAdmin').style.display = me.role === 'operator' ? 'none' : '';
  document.body.classList.toggle('solo', !!SOLO);
  if (!booted) { WM.init($('desk'), $('wtabs'), () => { if (SOLO && booted && !WM.list().length) window.close(); }); }
  await refresh(); clearInterval(timer); timer = setInterval(refresh, 3000);
  if (SOLO) {
    const p = {}; for (const [k, v] of PARAMS) if (k !== 'w') p[k] = v;
    if (p.id) p.id = Number(p.id); if (p.driverId) p.driverId = Number(p.driverId);
    openWin(SOLO, p);
  } else {
    // те же окна, что были открыты в прошлый раз; в первый раз заказы и карта рядом
    const last = WM.lastOpen().filter((k) => WIN[k] && WIN[k].keep !== false);
    for (const k of last.length ? last : ['orders', 'map']) openWin(k);
    if (WM.has('orders')) WM.focus('orders');
  }
  booted = true;
  startCalls();
});
window.onLogout = () => { clearInterval(timer); stopCalls(); booted = false; WM.closeAll(); tell({ t: 'logout' }); if (SOLO) window.close(); };
window.onLang = () => { relabel(); tell({ t: 'lang', lang: LANG }); };
