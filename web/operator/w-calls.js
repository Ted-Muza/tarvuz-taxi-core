// Звонок: карточка звонящего поверх всех окон. Один щелчок открывает такси, доставку или заявку на услугу, номер уже вписан.
// Пока АТС не подключена, список звонков пуст и карточка не появляется; переход «Доставка» из окна заказа работает и без неё.
let deliveryUrl = 'https://admin.tarvuzgo.uz', servicesUrl = 'https://admin.tarvuztaxi.uz', callsTimer = null, callCards = new Map(), callsSig = '';

/** Операторская доставки с новым заказом на этот номер. Номер ещё и копируется: если там поле пустое, его вставляют Ctrl+V. */
function openDelivery(phone) {
  const p = String(phone || '').trim();
  if (p) { try { navigator.clipboard?.writeText(p).catch(() => {}); } catch { /* буфер закрыт */ } }
  window.open(deliveryUrl + '/orders/new' + (p ? '?phone=' + encodeURIComponent(p) : ''), '_blank'); // каждый раз новая вкладка: начатый там заказ не стирается
  if (p) toast(tr('Доставка открыта, номер скопирован: ', 'Yetkazib berish ochildi, raqam nusxalandi: ') + p);
}

/** Заявка на услугу (мастер, грузовые, трезвый водитель, Дед Мороз) в админке суперапа, номер звонящего уже вписан. */
function openService(phone) {
  const p = String(phone || '').trim();
  if (p) { try { navigator.clipboard?.writeText(p).catch(() => {}); } catch { /* буфер закрыт */ } }
  // одна и та же вкладка на все звонки: вход в админку держится во вкладке, а новый номер приходит сменой адреса
  window.open(servicesUrl + '/#/jobs' + (p ? '?phone=' + encodeURIComponent(p) : ''), 'tarvuz-services');
  if (p) toast(tr('Заявка на услугу открыта, номер скопирован: ', 'Xizmat arizasi ochildi, raqam nusxalandi: ') + p);
}

async function takeCall(id, as) {
  const c = callCards.get(id); if (!c) return;
  callCards.delete(id); drawCalls();
  // окно открывается сразу по щелчку: после ответа сервера браузер счёл бы его непрошеным и не пустил
  const w = as === 'taxi' ? openWin('order', c.phone ? { phone: c.phone } : {}) : as === 'service' ? openService(c.phone) : openDelivery(c.phone);
  const r = await api(`calls/${encodeURIComponent(id)}/take`, 'POST', { as, serviceId: sid }).catch(() => null);
  if (r && !r.ok && w?.id) WM.close(w.id, true); // второй такой же заказ не нужен
  if (r && !r.ok) toast(tr('Этот звонок уже взял другой оператор', 'Bu qo‘ng‘iroqni boshqa operator oldi'), true);
}

/** +998901112233 → +998 90 111 22 33: так номер читают вслух. */
const callPhone = (p) => String(p).replace(/^\+998(\d\d)(\d{3})(\d\d)(\d\d)$/, '+998 $1 $2 $3 $4');
const callsHidden = new Set();
function drawCalls() {
  if (mouseHeld()) return; // кнопку не подменяем под рукой: нарисуется при следующем опросе
  const list = [...callCards.values()];
  const sig = JSON.stringify([LANG, list.map((c) => [c.id, c.state, c.phone, c.info])]);
  if (sig === callsSig) return;
  callsSig = sig;
  $('calls').innerHTML = list.map((c, i) => {
    const k = c.info, st = { ringing: tr('Звонит', 'Qo‘ng‘iroq qilmoqda'), answered: tr('Разговор', 'Suhbat'), ended: tr('Звонок закончен', 'Qo‘ng‘iroq tugadi') }[c.state];
    const last = k?.history?.[0];
    return `<div class="call ${c.state}" data-id="${esc(c.id)}">
      <div class="callh"><span class="dot"></span><b>${st}</b>${c.line ? `<span class="mute">${esc(c.line)}</span>` : ''}<button class="x" data-c="hide" title="${tr('Убрать', 'Olib tashlash')}">×</button></div>
      <div class="callp">${esc(c.phone ? callPhone(c.phone) : tr('Номер скрыт', 'Raqam yashirilgan'))}</div>
      <div>${!k ? '' : k.known ? `<b>${esc(k.name || tr('Без имени', 'Ismsiz'))}</b>${k.category === 'black' ? ` · <b style="color:var(--redd)">${tr('ЧЁРНЫЙ СПИСОК', 'QORA RO‘YXAT')}</b>` : ''} <span class="mute">· ${tr('выполнено заказов', 'bajarilgan buyurtma')}: ${k.orders.done}</span>` : `<b>${tr('Новый клиент', 'Yangi mijoz')}</b>`}</div>
      ${k?.activeOrder ? `<div style="color:var(--redd);font-weight:700">${tr('Уже есть заказ такси №', 'Faol taksi buyurtmasi №')} ${k.activeOrder.id}</div>` : ''}
      ${last ? `<div class="mute">${tr('Последняя поездка', 'Oxirgi safar')}: ${esc(last.pickup)}${last.destination ? ' → ' + esc(last.destination) : ''}</div>` : ''}
      <div class="callb"><button class="btn" data-c="taxi">${tr('Такси', 'Taksi')}${i ? '' : ' <small>Alt+1</small>'}</button><button class="btn dark" data-c="delivery">${tr('Доставка', 'Yetkazish')}${i ? '' : ' <small>Alt+2</small>'}</button><button class="btn dark" data-c="service">${tr('Услуга', 'Xizmat')}${i ? '' : ' <small>Alt+3</small>'}</button></div>
    </div>`;
  }).join('');
}
$('calls').addEventListener('click', (e) => {
  const b = e.target.closest('[data-c]'); if (!b) return;
  const id = b.closest('.call').dataset.id;
  if (b.dataset.c === 'hide') { callsHidden.add(id + callCards.get(id)?.at0); callCards.delete(id); drawCalls(); } else takeCall(id, b.dataset.c);
});
document.addEventListener('keydown', (e) => {
  if (!e.altKey || !callCards.size || $('app').style.display === 'none') return;
  const as = { Digit1: 'taxi', Digit2: 'delivery', Digit3: 'service' }[e.code] || { 1: 'taxi', 2: 'delivery', 3: 'service' }[e.key];
  if (as) { e.preventDefault(); takeCall([...callCards.keys()][0], as); }
});

async function pollCalls() {
  const r = await api('calls?serviceId=' + sid).catch(() => null);
  if (!r) return;
  deliveryUrl = r.deliveryUrl || deliveryUrl; servicesUrl = r.servicesUrl || servicesUrl;
  const next = new Map();
  for (const c of r.calls) {
    const old = callCards.get(c.id);
    // тот же номер звонит снова: убранная раньше карточка появляется опять
    const at0 = old && !(old.state === 'ended' && c.state !== 'ended') ? old.at0 : c.at;
    if (callsHidden.has(c.id + at0) || (c.state !== 'ringing' && callsHidden.size && !old && [...callsHidden].some((h) => h.startsWith(c.id)))) continue;
    next.set(c.id, { ...c, at0, info: old?.phone === c.phone ? old?.info : undefined });
    if (c.phone && !next.get(c.id).info) {
      api('clients/card?phone=' + encodeURIComponent(c.phone)).then((k) => { const x = callCards.get(c.id); if (x) { x.info = k; drawCalls(); } }).catch(() => {});
    }
  }
  callCards = next; drawCalls();
}
/** Карточки звонков показывает главное окно; в окне, вынесенном на второй монитор, их нет, чтобы не было двух одинаковых. */
function startCalls() { clearInterval(callsTimer); if (SOLO) { api('calls?serviceId=' + sid).then((r) => { deliveryUrl = r.deliveryUrl || deliveryUrl; servicesUrl = r.servicesUrl || servicesUrl; }).catch(() => {}); return; } pollCalls(); callsTimer = setInterval(pollCalls, 1000); }
function stopCalls() { clearInterval(callsTimer); callCards = new Map(); callsSig = ''; $('calls').innerHTML = ''; }
