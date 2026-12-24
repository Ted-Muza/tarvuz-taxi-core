// Операторская: карточка клиента, новый заказ, заказы в работе, карта, свободные водители.
let ed = null; // правка открытого заказа: { id, to, comment, contact, pass, pt }
let reasons = { operator: [] }, orders = [], drivers = [], openId = null, filter = 'live', A = null, B = null, pick = null, timer = null, groupId = null, attrs = new Set(), lastPts = [], map, layer, routeLine = null, seenIds = null;

initLogin(['admin', 'operator'], async () => {
  groupId = cat.groups[0]?.id ?? null;
  reasons = await api('cancel-reasons?serviceId=' + sid).catch(() => ({ operator: [] }));
  $('toAdmin').style.display = me.role === 'operator' ? 'none' : '';
  if (!map) {
    map = makeMap('map', async (p) => {
      if (pick === 'E' && ed) { pick = null; ed.pt = p; if (!ed.to.trim()) { const r = await api(`geo/reverse?lat=${p.lat}&lon=${p.lon}`).catch(() => null); if (r?.text) ed.to = r.text; } renderOrders(); draw(); return; }
      const w = pick || (!A ? 'A' : 'B'); if (w === 'A') A = p; else B = p; pick = null; pts();
      // адрес не набран: подписываем точку тем, что там находится по своим геоданным
      const inp = $(w === 'A' ? 'n-from' : 'n-to');
      if (!inp.value.trim()) { const r = await api(`geo/reverse?lat=${p.lat}&lon=${p.lon}`).catch(() => null); if (r?.text && !inp.value.trim()) { inp.value = r.text; pts(); } }
    });
    if (map) layer = L.layerGroup().addTo(map);
  }
  texts(); chips(); pts();
  await refresh(); clearInterval(timer); timer = setInterval(refresh, 3000);
  $('n-phone').focus();
});
window.onLogout = () => clearInterval(timer);
window.onLang = () => { texts(); chips(); renderOrders(); renderFree(); near(); est(); if ($('n-phone').value) loadCard(); };
function texts() {
  const svc = cat.services.find((s) => s.id === sid)?.name || '';
  $('m-title').textContent = tr('Карта', 'Xarita') + ' · ' + svc;
  $('o-title').textContent = { live: tr('Заказы в работе', 'Ishdagi buyurtmalar'), pre: tr('Предварительные заказы', 'Oldindan buyurtmalar'), done: tr('Завершённые за двое суток', 'Ikki kunda tugaganlar'), bad: tr('Проблемные', 'Muammoli') }[filter];
  setTimeout(() => { if (map) $('m-base').textContent = { 'own-file': tr('Карта: своя', 'Xarita: o‘zimizniki'), 'own-server': tr('Карта: своя (сервер)', 'Xarita: o‘zimizniki (server)'), osm: tr('Карта: OpenStreetMap (своя не загрузилась)', 'Xarita: OpenStreetMap (o‘zimizniki yuklanmadi)') }[map.baseName] || ''; }, 2500);
}

async function refresh() {
  try { [orders, drivers] = await Promise.all([api('orders-recent?serviceId=' + sid), api('drivers?serviceId=' + sid)]); } catch { return; }
  $('s-act').textContent = orders.filter((o) => !FIN.includes(o.state)).length;
  $('s-drv').textContent = drivers.filter((d) => d.status !== 'offline').length;
  if (openId) { try { const o = await api('orders/' + openId); const i = orders.findIndex((x) => x.id === openId); if (i >= 0) orders[i] = o; } catch {} }
  if (!document.activeElement?.closest('#orders')) renderOrders();
  renderFree(); near(); draw();
}

// ---------- таблица заказов ----------
document.querySelectorAll('#o-tabs .chip').forEach((c) => c.addEventListener('click', () => { filter = c.dataset.f; document.querySelectorAll('#o-tabs .chip').forEach((x) => x.classList.toggle('on', x === c)); texts(); renderOrders(); }));
function renderOrders() {
  const S = STATE();
  const pre = orders.filter((o) => o.state === 'preliminary'), live = orders.filter((o) => !FIN.includes(o.state) && o.state !== 'preliminary'), fin = orders.filter((o) => FIN.includes(o.state)), bad = orders.filter((o) => o.needsReview || (o.state === 'searching' && Date.now() - new Date(o.createdAt) > 180e3));
  $('o-n1').textContent = live.length; $('o-n2').textContent = fin.length; $('o-n3').textContent = bad.length; $('o-n4').textContent = pre.length;
  const list = filter === 'live' ? live : filter === 'pre' ? pre : filter === 'done' ? fin : bad;
  if (!list.length) { $('orders').innerHTML = `<tr><td colspan="6" class="mute" style="padding:18px 10px">${filter === 'live' ? tr('Сейчас заказов в работе нет. Новый заказ создаётся слева.', 'Hozir ishda buyurtma yo‘q. Yangi buyurtma chap tomonda yaratiladi.') : tr('Пусто.', 'Bo‘sh.')}</td></tr>`; return; }
  $('orders').innerHTML = list.map((o) => {
    const age = Date.now() - new Date(o.createdAt);
    const wait = o.state === 'searching' ? ' ' + Math.floor(age / 60000) + ':' + String(Math.floor((age / 1000) % 60)).padStart(2, '0') : '';
    return `<tr class="row" data-id="${o.id}"><th>${o.id}</th><td>${hm(o.createdAt)}</td><td>${esc(o.pickup.text)}${o.destination ? ' → ' + esc(o.destination.text) : ''}<div class="mute">${esc(o.client.name || '')} ${esc(o.client.phone)}${o.source === 'street' ? ` · <b>${o.continuesOrderId ? tr('продолжение №', 'davomi №') + o.continuesOrderId : tr('с бордюра', 'yo‘ldan')}</b>` : ''}</div></td>
      <td>${o.driver ? esc((o.driver.callsign || '') + ' · ' + (o.driver.car || o.driver.name)) : ''}</td>
      <td><span class="pill ${CLS[o.state] || ''}">${S[o.state] || o.state}${wait}</span>${o.pickupAt ? `<div class="mute">${tr('ко времени', 'vaqtga')} ${dm(o.pickupAt)}</div>` : ''}${o.needsReview ? `<div class="mute" style="color:var(--redd)">${tr('на проверку', 'tekshiruvga')}</div>` : ''}</td>
      <td class="r">${o.total != null ? num(o.total) : o.estimate != null ? '≈ ' + num(o.estimate) : ''}</td></tr>${openId === o.id ? detail(o) : ''}`;
  }).join('');
  document.querySelectorAll('#orders tr.row').forEach((trEl) => trEl.addEventListener('click', () => { const id = Number(trEl.dataset.id); openId = openId === id ? null : id; renderOrders(); draw(); const o = orders.find((x) => x.id === id); if (openId && map && o?.pickup.lat != null) map.panTo([o.pickup.lat, o.pickup.lon]); if (openId) refresh(); }));
  document.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', async () => { const id = b.dataset.cancel; if (await act(() => api(`orders/${id}/cancel`, 'POST', { reason: $('cr-' + id).value }), tr('Заказ отменён', 'Buyurtma bekor qilindi'))) { document.activeElement.blur(); refresh(); } }));
  document.querySelectorAll('[data-assign]').forEach((b) => b.addEventListener('click', async () => { const id = b.dataset.assign, driverId = Number($('as-' + id).value); if (!driverId) return toast(tr('Выберите водителя', 'Haydovchini tanlang'), true); if (await act(() => api(`orders/${id}/assign`, 'POST', { driverId }), tr('Водитель назначен', 'Haydovchi tayinlandi'))) { document.activeElement.blur(); refresh(); } }));
  document.querySelectorAll('[data-ed]').forEach((b) => b.addEventListener('click', () => { const o = orders.find((x) => x.id === Number(b.dataset.ed)); ed = { id: o.id, to: o.destination?.text || '', comment: o.comment || '', contact: o.contactPhone || '', pass: o.passenger || '', pt: null }; renderOrders(); }));
  if (ed) {
    for (const [id, k] of [['ed-to', 'to'], ['ed-comment', 'comment'], ['ed-contact', 'contact'], ['ed-pass', 'pass']]) $(id)?.addEventListener('input', (e) => { ed[k] = e.target.value; if (k === 'to') ed.pt = null; });
    $('ed-pick')?.addEventListener('click', () => { pick = 'E'; toast(tr('Нажмите на карте новое место назначения', 'Xaritada yangi boradigan joyni bosing')); });
    $('ed-x')?.addEventListener('click', () => { ed = null; renderOrders(); });
    $('ed-save')?.addEventListener('click', async () => {
      const o = orders.find((x) => x.id === ed.id); const same = o && (o.destination?.text || '') === ed.to.trim() && !ed.pt;
      const destination = !ed.to.trim() ? null : { text: ed.to.trim(), ...(ed.pt || (same && o.destination?.lat != null ? { lat: o.destination.lat, lon: o.destination.lon } : {})) };
      if (await act(() => api(`orders/${ed.id}/edit`, 'POST', { destination, comment: ed.comment, contactPhone: ed.contact, passenger: ed.pass }), tr('Заказ изменён, водитель видит правку', 'Buyurtma o‘zgartirildi, haydovchi ko‘radi'))) { ed = null; document.activeElement.blur(); refresh(); }
    });
  }
  document.querySelectorAll('[data-rev]').forEach((b) => b.addEventListener('click', async () => { if (await act(() => api(`orders/${b.dataset.rev}/review-done`, 'POST', {}), tr('Отметка снята', 'Belgi olindi'))) { document.activeElement.blur(); refresh(); } }));
  document.querySelectorAll('[data-repeat]').forEach((b) => b.addEventListener('click', () => { const o = orders.find((x) => x.id === Number(b.dataset.repeat)); if (!o) return; $('n-phone').value = o.client.phone; $('n-name').value = o.client.name || ''; $('n-from').value = o.pickup.text; $('n-to').value = o.destination?.text || ''; A = o.pickup.lat != null ? { lat: o.pickup.lat, lon: o.pickup.lon } : null; B = o.destination?.lat != null ? { lat: o.destination.lat, lon: o.destination.lon } : null; pts(); loadCard(); window.scrollTo({ top: 0, behavior: 'smooth' }); }));
}
function detail(o) {
  const S = STATE(), live = !FIN.includes(o.state), free = drivers.filter((d) => d.status === 'free');
  const ev = (o.events || []).map((e) => `${hm(e.at)} ${S[e.to_state] || e.to_state}${e.reason ? ' (' + esc(e.reason) + ')' : ''}`).join(' · ');
  const rc = o.receipt, parts = rc ? [[tr('посадка', 'o‘tirish'), rc.boarding], [tr('расстояние', 'masofa'), rc.distance], [tr('ожидание', 'kutish'), rc.waiting], [tr('остановки', 'to‘xtashlar'), rc.stops], ...(rc.surcharges || []).map((s) => [s.name, s.amount])].filter((p) => p[1]).map((p) => `${esc(p[0])} ${num(p[1])}`).join(' + ') : '';
  return `<tr><td colspan="6" style="background:#FAFCFB;font-size:13px;line-height:1.6">
    ${o.driver ? `${tr('Водитель', 'Haydovchi')}: <b>${esc(o.driver.callsign || '')} ${esc(o.driver.name)}</b> · ${esc(o.driver.car || '')}<br>` : ''}
    ${o.contactPhone ? `${tr('Звонить на', 'Qo‘ng‘iroq')}: ${esc(o.contactPhone)}${o.passenger ? ' · ' + esc(o.passenger) : ''}<br>` : ''}${o.comment ? `${tr('Комментарий', 'Izoh')}: ${esc(o.comment)}<br>` : ''}
    ${o.surcharges?.length ? `${tr('Атрибуты', 'Atributlar')}: ${esc(o.surcharges.map((s) => s.name).join(', '))}<br>` : ''}
    ${rc ? `${tr('Чек', 'Chek')}: ${parts} = <b>${sum(o.total)}</b>${o.meter?.totalKm != null ? ' · ' + kmTxt(o.meter.totalKm * 1000) : ''}<br>` : ''}
    ${o.cancelReason ? `${tr('Причина отмены', 'Bekor qilish sababi')}: ${esc(o.cancelReason)}<br>` : ''}${o.reviewReasons?.length ? `<span style="color:var(--redd)">${tr('Проверить', 'Tekshirish')}: ${esc(o.reviewReasons.join(', '))}</span><br>` : ''}
    <span class="mute">${ev}</span>
    <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">${live ? `<select id="as-${o.id}" style="flex:1 1 180px"><option value="">${tr('Назначить вручную…', 'Qo‘lda tayinlash…')}</option>${free.map((d) => `<option value="${d.id}">${esc(d.callsign || '')} · ${esc(d.name)}${o.pickup.lat != null && d.lat != null ? ' · ' + kmTxt(distM(d, o.pickup)) : ''}</option>`).join('')}</select><button class="btn sm" data-assign="${o.id}">${tr('Назначить', 'Tayinlash')}</button>
      <select id="cr-${o.id}" style="flex:1 1 180px">${(reasons.operator.length ? reasons.operator : ['Клиент отказался']).map((r) => `<option>${esc(r)}</option>`).join('')}</select><button class="btn red sm" data-cancel="${o.id}">${tr('Отменить заказ', 'Bekor qilish')}</button>${ed?.id === o.id ? `<div style="flex:1 1 100%;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;background:#fff;border:2px solid var(--g);border-radius:10px;padding:10px"><label class="f" style="grid-column:1/3">${tr('Куда', 'Qayerga')} ${ed.pt ? `<b style="color:var(--g)">· ${tr('новая точка стоит', 'yangi nuqta qo‘yildi')}</b>` : ''}<div style="display:flex;gap:8px"><input id="ed-to" value="${esc(ed.to)}"><button class="btn line sm" id="ed-pick" style="white-space:nowrap">${tr('Точка на карте', 'Xaritada nuqta')}</button></div></label><label class="f">${tr('Звонить на', 'Qo‘ng‘iroq')}<input id="ed-contact" value="${esc(ed.contact)}"></label><label class="f">${tr('Пассажир', 'Yo‘lovchi')}<input id="ed-pass" value="${esc(ed.pass)}"></label><label class="f" style="grid-column:1/3">${tr('Комментарий водителю', 'Haydovchiga izoh')}<input id="ed-comment" value="${esc(ed.comment)}"></label><div style="grid-column:1/3;display:flex;gap:8px"><button class="btn sm" id="ed-save">${tr('Сохранить правку', 'Saqlash')}</button><button class="btn line sm" id="ed-x">${tr('Отмена', 'Bekor')}</button></div></div>` : `<button class="btn line sm" data-ed="${o.id}">${tr('Изменить заказ', 'Buyurtmani o‘zgartirish')}</button>`}` : `<button class="btn line sm" data-repeat="${o.id}">${tr('Повторить заказ', 'Buyurtmani takrorlash')}</button>`}${o.needsReview ? ` <button class="btn sm" data-rev="${o.id}">${tr('Проверено', 'Tekshirildi')}</button>` : ''}</div></td></tr>`;
}

// ---------- свободные водители и карта ----------
function renderFree() {
  const free = drivers.filter((d) => d.status === 'free').map((d) => ({ d, m: A && d.lat != null ? distM(d, A) : null })).sort((x, y) => (x.m ?? 1e12) - (y.m ?? 1e12));
  const busy = drivers.filter((d) => d.status === 'busy').length, off = drivers.filter((d) => d.status === 'offline').length;
  $('free').innerHTML = (free.length ? free.map(({ d, m }) => `<div style="display:flex;justify-content:space-between;gap:8px;cursor:pointer" data-drv="${d.id}"><div><b>${esc(d.callsign || '—')}</b> · ${esc(d.car || d.name)}</div><div class="mute">${m != null ? kmTxt(m) + tr(' до А', ' A gacha') : d.lat == null ? tr('нет координат', 'koordinata yo‘q') : tr('свободен', 'bo‘sh')}</div></div>`).join('') : `<div class="mute">${tr('Свободных водителей на линии нет.', 'Liniyada bo‘sh haydovchi yo‘q.')}</div>`) + `<div class="mute" style="border-top:1px solid var(--line);padding-top:8px">${tr('На заказе', 'Buyurtmada')}: ${busy} · ${tr('не на линии', 'liniyada emas')}: ${off}</div>`;
  document.querySelectorAll('[data-drv]').forEach((el) => el.addEventListener('click', () => { const d = drivers.find((x) => x.id === Number(el.dataset.drv)); if (map && d?.lat != null) map.setView([d.lat, d.lon], 16); }));
}
function draw() {
  if (!layer) return; layer.clearLayers();
  drivers.filter((d) => d.lat != null && d.status !== 'offline').forEach((d) => L.marker([d.lat, d.lon], { icon: mkIcon(d.status === 'free' ? '' : 'busy') }).bindTooltip(`${d.callsign || ''} ${d.name}`).addTo(layer));
  orders.filter((o) => !FIN.includes(o.state) && o.pickup.lat != null && o.id !== openId).forEach((o) => L.marker([o.pickup.lat, o.pickup.lon], { icon: mkIcon('ord') }).bindTooltip('№' + o.id + ' ' + o.pickup.text).addTo(layer));
  const o = orders.find((x) => x.id === openId);
  if (o?.pickup.lat != null) { L.marker([o.pickup.lat, o.pickup.lon], { icon: mkIcon('a') }).bindTooltip('№' + o.id).addTo(layer); if (o.destination?.lat != null) { L.marker([o.destination.lat, o.destination.lon], { icon: mkIcon('b') }).addTo(layer); L.polyline([[o.pickup.lat, o.pickup.lon], [o.destination.lat, o.destination.lon]], { color: '#0F4D2E', weight: 3, dashArray: '8 6' }).addTo(layer); } }
  if (ed?.pt) L.marker([ed.pt.lat, ed.pt.lon], { icon: mkIcon('b') }).bindTooltip(tr('новое «куда»', 'yangi manzil'), { permanent: true, direction: 'top' }).addTo(layer);
  if (A) L.marker([A.lat, A.lon], { icon: mkIcon('a') }).bindTooltip('A', { permanent: true, direction: 'top' }).addTo(layer);
  if (B) L.marker([B.lat, B.lon], { icon: mkIcon('b') }).bindTooltip('B', { permanent: true, direction: 'top' }).addTo(layer);
  if (routeLine && A && B) L.polyline(routeLine, { color: '#0F4D2E', weight: 5, opacity: 0.8 }).addTo(layer);
}

// ---------- карточка клиента ----------
let cardT;
$('n-phone').addEventListener('input', () => { clearTimeout(cardT); cardT = setTimeout(loadCard, 450); });
async function loadCard() {
  lastPts = []; $('histBox').style.display = 'none';
  if ($('n-phone').value.replace(/\D/g, '').length < 9) { $('c-card').innerHTML = ''; return; }
  const c = await api('clients/card?phone=' + encodeURIComponent($('n-phone').value)).catch(() => null);
  if (!c) return;
  if (!c.known) { $('c-card').innerHTML = `<div style="font-size:20px;font-weight:700">${tr('Новый клиент', 'Yangi mijoz')}</div><div class="mute" style="font-size:14px">${tr('Заказов с этого номера ещё не было', 'Bu raqamdan hali buyurtma bo‘lmagan')}</div>`; return; }
  if (c.name && !$('n-name').value) $('n-name').value = c.name;
  lastPts = c.lastPoints || [];
  const S = STATE(), total = c.orders.done + c.orders.cancelled + c.orders.noShow, last = c.history[0];
  const cats = { white: tr('белый список', 'oq ro‘yxat'), grey: tr('серый список', 'kulrang ro‘yxat'), black: tr('ЧЁРНЫЙ СПИСОК', 'QORA RO‘YXAT') };
  $('c-card').innerHTML = `<div><div style="font-size:20px;font-weight:700">${esc(c.name || tr('Без имени', 'Ismsiz'))}</div><div style="font-size:14px;color:var(--mute)">${esc(c.phone)}${c.orders.done >= 5 ? ' · ' + tr('постоянный клиент', 'doimiy mijoz') : ''}${c.category !== 'normal' ? ` · <b style="color:var(--redd)">${cats[c.category]}</b>` : ''}</div></div>
    ${c.activeOrder ? `<div style="color:var(--redd);font-weight:700">${tr('Уже есть активный заказ №', 'Faol buyurtma bor №')}${c.activeOrder.id}</div>` : ''}
    <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:10px 0"><div class="stat"><b>${total}</b><span class="mute">${tr('всего заказов', 'jami buyurtma')}</span></div><div class="stat"><b>${c.orders.done}</b><span class="mute">${tr('выполнено', 'bajarilgan')}</span></div><div class="stat"><b>${c.orders.cancelled + c.orders.noShow}</b><span class="mute">${tr('отмен и невыходов', 'bekor va chiqmagan')}</span></div></div>
    <div style="font-size:13px;line-height:1.5">${last ? `${tr('Последний заказ', 'Oxirgi buyurtma')}: ${dm(last.at)}, ${esc(last.pickup)}${last.destination ? ' → ' + esc(last.destination) : ''}${last.total != null ? ', ' + sum(last.total) : ''}<br>` : ''}${c.frequentRoute ? `${tr('Чаще всего едет', 'Ko‘p yuradigan yo‘li')}: ${esc(c.frequentRoute.pickup)} → ${esc(c.frequentRoute.destination || '')}, ${c.frequentRoute.times} ${tr('раз', 'marta')}<br>` : ''}${c.orders.fromPhone >= c.orders.fromApp ? tr('Обычно заказывает по телефону', 'Odatda telefon orqali buyurtma qiladi') : tr('Обычно заказывает из приложения', 'Odatda ilovadan buyurtma qiladi')} · ${tr('бонусы', 'bonuslar')} ${num(c.bonus) || 0}${c.note ? `<br>${tr('Заметка', 'Eslatma')}: ${esc(c.note)}` : ''}</div>
    ${lastPts.length ? `<div style="display:flex;flex-direction:column;gap:6px;margin-top:10px"><div style="font-size:12px;font-weight:600;color:var(--mute)">${tr('Последние адреса', 'Oxirgi manzillar')}</div>${lastPts.map((p, i) => `<button class="addr" data-i="${i}">F${i + 1} · ${esc(p.text)}</button>`).join('')}</div>` : ''}`;
  document.querySelectorAll('.addr').forEach((b) => b.addEventListener('click', () => useAddr(Number(b.dataset.i))));
  $('hist').innerHTML = c.history.map((h) => `<tr><th>${dm(h.at)}</th><td>${esc(h.pickup)}${h.destination ? ' → ' + esc(h.destination) : ''}</td><td><span style="font-weight:600;color:${h.state === 'done' ? 'var(--g)' : FIN.includes(h.state) ? 'var(--redd)' : 'var(--ink)'}">${S[h.state] || h.state}${h.cancelReason ? ': ' + esc(h.cancelReason) : ''}</span></td><td class="r">${num(h.total)}</td></tr>`).join('');
  $('histBox').style.display = c.history.length ? '' : 'none';
}
function useAddr(i) {
  const p = lastPts[i]; if (!p) return;
  const toA = !$('n-from').value;
  $(toA ? 'n-from' : 'n-to').value = p.text;
  if (p.lat != null) { if (toA) A = { lat: p.lat, lon: p.lon }; else B = { lat: p.lat, lon: p.lon }; if (toA && map) map.panTo([p.lat, p.lon]); }
  pts();
}

// ---------- подсказка адресов: свой справочник, затем свои геоданные (улицы, дома, места) ----------
const KIND = () => ({ street: tr('улица', 'ko‘cha'), house: tr('дом', 'uy'), poi: tr('место', 'joy'), place: tr('населённый пункт', 'aholi punkti') });
const atIso = () => ($('n-at').value ? new Date($('n-at').value).toISOString() : undefined);
function autocomplete(inputId, listId, which) {
  const inp = $(inputId), list = $(listId); let items = [], sel = -1, h;
  const close = () => { list.style.display = 'none'; sel = -1; };
  const choose = (p) => { inp.value = p.name; close(); if (p.lat != null) { if (which === 'A') A = { lat: p.lat, lon: p.lon }; else B = { lat: p.lat, lon: p.lon }; if (map) map.panTo([p.lat, p.lon]); pts(); } else toast(tr('У этого адреса ещё нет точки: поставьте её на карте, и она запомнится', 'Bu manzilning nuqtasi yo‘q: xaritada belgilang, eslab qolinadi')); };
  const show = () => { list.innerHTML = items.map((p, i) => `<div data-i="${i}" class="${i === sel ? 'sel' : ''}"><span>${esc(p.name)}${p.source === 'map' ? ` <span class="mute">${esc([KIND()[p.kind], p.city].filter(Boolean).join(', '))}</span>` : p.alias ? ` <span class="mute">${esc(p.alias)}</span>` : ''}</span><span class="mute">${p.source === 'map' ? tr('карта', 'xarita') : p.lat != null ? '●' : tr('без точки', 'nuqtasiz')}</span></div>`).join(''); list.style.display = items.length ? '' : 'none'; list.querySelectorAll('div').forEach((d) => d.addEventListener('mousedown', (e) => { e.preventDefault(); choose(items[Number(d.dataset.i)]); })); };
  inp.addEventListener('input', () => { if (which === 'A') A = null; else B = null; pts(); clearTimeout(h); h = setTimeout(async () => { const q = inp.value.trim(); if (q.length < 2) return close(); items = await api(`places?serviceId=${sid}&q=${encodeURIComponent(q)}`).catch(() => []); sel = -1; show(); }, 200); });
  inp.addEventListener('keydown', (e) => {
    if (list.style.display === 'none') return;
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); show(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); show(); }
    else if (e.key === 'Enter' && sel >= 0) { e.preventDefault(); e.stopPropagation(); choose(items[sel]); }
    else if (e.key === 'Escape') close();
  });
  inp.addEventListener('blur', () => setTimeout(close, 150));
}
autocomplete('n-from', 'ac-from', 'A'); autocomplete('n-to', 'ac-to', 'B');

document.addEventListener('keydown', (e) => {
  if ($('app').style.display === 'none') return;
  if (['F1', 'F2', 'F3'].includes(e.key) && lastPts.length) { e.preventDefault(); useAddr(Number(e.key[1]) - 1); }
  if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.id?.startsWith('n-')) { e.preventDefault(); if (e.target.id === 'n-phone') $('n-from').focus(); else $('n-go').click(); }
});

// ---------- новый заказ ----------
function chips() {
  $('n-groups').innerHTML = cat.groups.map((g) => `<div class="chip ${g.id === groupId ? 'on' : ''}" data-g="${g.id}">${esc(g.name)}</div>`).join('');
  const chip = (a) => `<div class="chip ${attrs.has(a.name) ? 'on' : ''}" data-a="${esc(a.name)}">${esc(attrName(a))}${a.amount ? ' +' + num(a.amount) : ''}${a.percent ? ' +' + a.percent + '%' : ''}</div>`;
  $('n-extra').innerHTML = cat.attributes.filter((a) => !a.requiresDriver).map(chip).join('') || `<span class="mute">—</span>`;
  $('n-req').innerHTML = cat.attributes.filter((a) => a.requiresDriver).map(chip).join('') || `<span class="mute">—</span>`;
  document.querySelectorAll('[data-g]').forEach((c) => c.addEventListener('click', () => { groupId = Number(c.dataset.g); chips(); est(); }));
  document.querySelectorAll('[data-a]').forEach((c) => c.addEventListener('click', () => { attrs.has(c.dataset.a) ? attrs.delete(c.dataset.a) : attrs.add(c.dataset.a); chips(); est(); }));
}
$('pickA').addEventListener('click', (e) => { e.preventDefault(); pick = 'A'; toast(tr('Нажмите на карте место подачи', 'Xaritada olib ketish joyini bosing')); });
$('pickB').addEventListener('click', (e) => { e.preventDefault(); pick = 'B'; toast(tr('Нажмите на карте место назначения', 'Xaritada boradigan joyni bosing')); });
function pts() { const ok = (x) => (x ? `<b style="color:var(--g)">· ${tr('точка стоит', 'nuqta qo‘yildi')}</b>` : `<span style="color:var(--redd)">· ${tr('точки нет', 'nuqta yo‘q')}</span>`); $('a-st').innerHTML = ok(A); $('b-st').innerHTML = $('n-to').value || B ? ok(B) : ''; routeLine = null; draw(); renderFree(); near(); est(); }
function near() {
  const f = A ? drivers.filter((d) => d.status === 'free' && d.lat != null).map((d) => ({ d, m: distM(d, A) })).sort((x, y) => x.m - y.m)[0] : null;
  $('n-near').textContent = !A ? tr('точка А не выбрана: заказ уйдёт в эфир', 'A nuqta tanlanmagan: buyurtma efirga chiqadi') : f ? `${f.d.callsign || ''} · ${f.d.car || f.d.name} · ${kmTxt(f.m)}` : tr('свободных рядом нет: заказ уйдёт в эфир', 'yaqinda bo‘sh haydovchi yo‘q: buyurtma efirga chiqadi');
}
let estN = 0;
async function est() {
  const n = ++estN;
  if (!A || !B || !groupId) { $('n-est').textContent = '—'; $('n-estl').textContent = tr('Поставьте точки А и Б, чтобы увидеть сумму', 'Summani ko‘rish uchun A va B nuqtalarni qo‘ying'); return; }
  const r = await api('orders-estimate', 'POST', { serviceId: sid, groupId, pickup: A, destination: B, attributes: [...attrs], pickupAt: atIso() }).catch(() => null);
  if (n !== estN || !r) return;
  routeLine = r.line?.length > 1 ? r.line : null; draw();
  $('n-est').textContent = sum(r.total);
  $('n-estl').textContent = `${tr('Примерно', 'Taxminan')} · ${String(r.km).replace('.', ',')} ${tr('км', 'km')} · ${r.minutes} ${tr('мин', 'daq')}${r.approx ? tr(' · по прямой', ' · to‘g‘ri chiziq bo‘yicha') : tr(' · по дороге', ' · yo‘l bo‘yicha')}${r.countryKm > 0 ? ` · ${tr('за городом', 'shahar tashqarisida')} ${String(r.countryKm).replace('.', ',')} ${tr('км', 'km')}` : ''}`;
}
function clearForm() { A = B = null; attrs = new Set(); lastPts = []; ['n-phone', 'n-name', 'n-from', 'n-to', 'n-contact', 'n-pass', 'n-comment', 'n-at'].forEach((i) => ($(i).value = '')); $('c-card').innerHTML = ''; $('histBox').style.display = 'none'; chips(); pts(); $('n-phone').focus(); }
$('n-clear').addEventListener('click', clearForm);
$('n-go').addEventListener('click', async () => {
  if (!$('n-phone').value.trim()) return toast(tr('Введите телефон клиента', 'Mijoz telefonini kiriting'), true);
  if (!$('n-from').value.trim()) return toast(tr('Введите адрес подачи', 'Olib ketish manzilini kiriting'), true);
  $('n-go').disabled = true;
  const from = $('n-from').value.trim(), to = $('n-to').value.trim(), a = A, b = B;
  const r = await act(() => api('orders', 'POST', {
    serviceId: sid, groupId, clientPhone: $('n-phone').value, clientName: $('n-name').value || undefined, source: 'phone',
    contactPhone: $('n-contact').value || undefined, passenger: $('n-pass').value || undefined,
    pickup: { text: from, ...(a || {}) }, destination: to ? { text: to, ...(b || {}) } : undefined,
    comment: $('n-comment').value || undefined, attributes: [...attrs], pickupAt: atIso(), requestId: crypto.randomUUID(),
  }));
  $('n-go').disabled = false;
  if (!r) return;
  // свой справочник адресов учится: название с точкой запоминается для следующих заказов
  if (a) api('places', 'POST', { serviceId: sid, name: from, ...a }).catch(() => {});
  if (to && b) api('places', 'POST', { serviceId: sid, name: to, ...b }).catch(() => {});
  toast(`${tr('Заказ №', 'Buyurtma №')}${r.id}: ${STATE()[r.state] || r.state}`);
  const pre = r.state === 'preliminary';
  clearForm(); openId = r.id; filter = pre ? 'pre' : 'live'; document.querySelectorAll('#o-tabs .chip').forEach((x) => x.classList.toggle('on', x.dataset.f === filter)); texts(); refresh();
});
$('n-at').addEventListener('change', est);
