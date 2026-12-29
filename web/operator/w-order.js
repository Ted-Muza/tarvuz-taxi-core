// Окно «Заказ»: новый заказ (карточка звонящего, адреса, тариф, доплаты, сумма) и открытый заказ
// (кто везёт, события, чек, назначить вручную, изменить, отменить). Таких окон может быть открыто несколько.
let orderWinN = 0;
WIN.order = {
  keep: false,
  id: (p) => (p.id ? 'order-' + p.id : 'order-new-' + ++orderWinN),
  title: (p) => (p.id ? tr('Заказ № ', 'Buyurtma № ') + p.id : tr('Новый заказ', 'Yangi buyurtma')),
  geo: { x: 0.12, y: 0.04, w: 0.76, h: 0.92 },
  build: (win, p) => (p.id ? orderCard(win, Number(p.id)) : orderNew(win, p)),
};

/** Маленькая карта внутри окна заказа. Возвращает { map, layer } или null, если карта не загрузилась. */
function orderMap(win, onClick) {
  const id = 'map-' + win.id;
  win.body.querySelector('[data-r="map"]').id = id;
  const map = makeMap(id, onClick);
  return map ? { map, layer: L.layerGroup().addTo(map) } : null;
}

// ---------------------------------------------------------------- новый заказ
function orderNew(win, p) {
  let A = null, B = null, pick = null, groupId = cat.groups[0]?.id ?? null, attrs = new Set(), lastPts = [], routeLine = null, estN = 0, cardT = null, created = false;
  // Метка запроса: повторная отправка того же заказа (связь оборвалась, оператор нажал ещё раз) не создаёт второй заказ.
  // Как только в окне что-то изменили, это уже другой заказ, и метка берётся новая.
  let reqId = null, sending = false;
  win.body.innerHTML = `
    <div class="ocols">
      <div class="ocol form">
        <div class="orow"><div class="seg kind"><button class="on" type="button" data-uz="Taksi">Такси</button><button type="button" data-r="toGo" data-uz="Yetkazish" title="Открыть этот номер в операторской доставки">Доставка</button></div><span class="mute" data-uz="qo‘ng‘iroq qilayotgan raqamni kiriting">введите номер звонящего</span></div>
        <input data-r="phone" class="big" placeholder="+998 90 123 45 67" inputmode="tel" autocomplete="off">
        <label class="f"><span data-uz="Mijoz ismi">Имя клиента</span><input data-r="name" autocomplete="off"></label>
        <label class="f"><span><span data-uz="Qayerdan">Откуда</span> <span data-r="a-st"></span></span>
          <div class="orow"><div class="ac" style="flex:1"><input data-r="from" autocomplete="off" placeholder="Адрес или ориентир" data-uz-ph="Manzil yoki mo‘ljal"><div class="list" data-r="ac-from" style="display:none"></div></div><button class="btn line sm" data-r="pickA" data-uz="Xaritada nuqta">Точка на карте</button></div></label>
        <label class="f"><span><span data-uz="Qayerga">Куда</span> <span data-r="b-st"></span></span>
          <div class="orow"><div class="ac" style="flex:1"><input data-r="to" autocomplete="off" placeholder="Можно не указывать" data-uz-ph="Ko‘rsatmasa ham bo‘ladi"><div class="list" data-r="ac-to" style="display:none"></div></div><button class="btn line sm" data-r="pickB" data-uz="Xaritada nuqta">Точка на карте</button></div></label>
        <div class="grid2">
          <label class="f"><span data-uz="Qo‘ng‘iroq qilinadigan raqam (boshqa odam uchun)">Звонить на (если заказ для другого)</span><input data-r="contact" inputmode="tel" autocomplete="off"></label>
          <label class="f"><span data-uz="Yo‘lovchi">Пассажир</span><input data-r="pass" autocomplete="off"></label>
        </div>
        <label class="f"><span data-uz="Vaqtga (oldindan buyurtma). Bo‘sh: hozir">Ко времени (предварительный заказ). Пусто: сейчас</span><input data-r="at" type="datetime-local"></label>
        <div class="sec" data-uz="Tarif">Тариф</div><div class="chips" data-r="groups"></div>
        <div class="sec" data-uz="Qo‘shimcha to‘lovlar">Доплаты</div><div class="chips" data-r="extra"></div>
        <div class="sec" data-uz="Mashinaga talablar">Требования к машине</div><div class="chips" data-r="req"></div>
        <label class="f"><span data-uz="Haydovchiga izoh">Комментарий водителю</span><input data-r="comment" autocomplete="off"></label>
        <div class="hint"><div class="orow" style="justify-content:space-between"><b data-uz="Ekipaj: avtomatik">Экипаж: автоматически</b><span data-r="near"></span></div>
          <div class="mute" data-uz="Eng yaqin bo‘sh haydovchi tayinlanadi. Yaqinda hech kim bo‘lmasa, buyurtma efirga chiqadi va uni istalgan haydovchi oladi. Qo‘lda tayinlash: buyurtma oynasida.">Назначается ближайший свободный водитель. Если рядом никого нет, заказ уходит в эфир, и его берёт любой водитель. Назначить вручную можно в окне заказа.</div></div>
      </div>
      <div class="ocol side">
        <div data-r="card" class="ccard"></div>
        <div data-r="map" class="omap"></div>
        <div class="mute" data-uz="Xaritani bosing: avval olib ketish joyi, keyin boradigan joy.">Щелчок по карте ставит точку: сначала место подачи, потом место назначения.</div>
        <div data-r="histBox" style="display:none"><div class="h" style="margin:6px 0" data-uz="Mijoz buyurtmalari tarixi">История заказов клиента</div>
          <div class="wgrid" style="max-height:220px"><table class="g fit"><thead><tr><th style="width:92px" data-uz="Sana">Дата</th><th data-uz="Yo‘nalish">Маршрут</th><th style="width:150px" data-uz="Natija">Итог</th><th class="r" style="width:70px" data-uz="Summa">Сумма</th></tr></thead><tbody data-r="hist"></tbody></table></div></div>
      </div>
    </div>
    <div class="ofoot"><div><div class="mute" data-r="estl"></div><div class="total" data-r="est">—</div></div>
      <div class="orow"><button class="btn line" data-r="clear" data-uz="Tozalash">Очистить</button><button class="btn line" data-r="cancel" data-uz="Yopish · Esc">Закрыть · Esc</button><button class="btn go" data-r="go" data-uz="Yaratish · Enter">Создать · Enter</button></div></div>`;
  const $w = (r) => win.body.querySelector(`[data-r="${r}"]`);
  const M = orderMap(win, async (pt) => {
    const w = pick || (!A ? 'A' : 'B'); if (w === 'A') A = pt; else B = pt; pick = null; pts();
    // адрес не набран: подписываем точку тем, что там находится по своим геоданным
    const inp = $w(w === 'A' ? 'from' : 'to');
    if (!inp.value.trim()) { const r = await api(`geo/reverse?lat=${pt.lat}&lon=${pt.lon}`).catch(() => null); if (r?.text && !inp.value.trim()) { inp.value = r.text; pts(); } }
  });

  function draw() {
    if (!M) return; M.layer.clearLayers();
    drivers.filter((d) => d.lat != null && d.status === 'free').forEach((d) => L.marker([d.lat, d.lon], { icon: mkIcon('') }).bindTooltip(`${d.callsign || ''} ${d.name}`).addTo(M.layer));
    if (A) L.marker([A.lat, A.lon], { icon: mkIcon('a') }).bindTooltip('A', { permanent: true, direction: 'top' }).addTo(M.layer);
    if (B) L.marker([B.lat, B.lon], { icon: mkIcon('b') }).bindTooltip('B', { permanent: true, direction: 'top' }).addTo(M.layer);
    if (routeLine && A && B) L.polyline(routeLine, { color: '#0F4D2E', weight: 5, opacity: 0.8 }).addTo(M.layer);
  }
  function pts() {
    reqId = null; // точки поменялись: это уже другой заказ
    const ok = (x) => (x ? `<b style="color:var(--g)">· ${tr('точка стоит', 'nuqta qo‘yildi')}</b>` : `<span style="color:var(--redd)">· ${tr('точки нет', 'nuqta yo‘q')}</span>`);
    $w('a-st').innerHTML = ok(A); $w('b-st').innerHTML = $w('to').value || B ? ok(B) : '';
    routeLine = null; draw(); near(); est();
  }
  function near() {
    const f = A ? drivers.filter((d) => d.status === 'free' && d.lat != null).map((d) => ({ d, m: distM(d, A) })).sort((x, y) => x.m - y.m)[0] : null;
    $w('near').textContent = !A ? tr('точка А не выбрана: заказ уйдёт в эфир', 'A nuqta tanlanmagan: buyurtma efirga chiqadi') : f ? `${f.d.callsign || ''} · ${f.d.car || f.d.name} · ${kmTxt(f.m)}` : tr('свободных рядом нет: заказ уйдёт в эфир', 'yaqinda bo‘sh haydovchi yo‘q: buyurtma efirga chiqadi');
  }
  const atIso = () => ($w('at').value ? new Date($w('at').value).toISOString() : undefined);
  async function est() {
    const n = ++estN;
    if (!A || !B || !groupId) { $w('est').textContent = '—'; $w('estl').textContent = tr('Поставьте точки А и Б, чтобы увидеть сумму', 'Summani ko‘rish uchun A va B nuqtalarni qo‘ying'); return; }
    const r = await api('orders-estimate', 'POST', { serviceId: sid, groupId, pickup: A, destination: B, attributes: [...attrs], pickupAt: atIso() }).catch(() => null);
    if (n !== estN || !r || !WM.has(win.id)) return;
    routeLine = r.line?.length > 1 ? r.line : null; draw();
    $w('est').textContent = sum(r.total);
    $w('estl').textContent = `${tr('Примерно', 'Taxminan')} · ${String(r.km).replace('.', ',')} ${tr('км', 'km')} · ${r.minutes} ${tr('мин', 'daq')}${r.approx ? tr(' · по прямой', ' · to‘g‘ri chiziq bo‘yicha') : tr(' · по дороге', ' · yo‘l bo‘yicha')}${r.countryKm > 0 ? ` · ${tr('за городом', 'shahar tashqarisida')} ${String(r.countryKm).replace('.', ',')} ${tr('км', 'km')}` : ''}${r.night ? tr(' · ночной тариф', ' · tungi tarif') : ''}`;
  }
  function chips() {
    $w('groups').innerHTML = cat.groups.map((g) => `<div class="chip ${g.id === groupId ? 'on' : ''}" data-g="${g.id}">${esc(g.name)}</div>`).join('');
    const chip = (a) => `<div class="chip ${attrs.has(a.name) ? 'on' : ''}" data-a="${esc(a.name)}">${esc(attrName(a))}${a.amount ? ' +' + num(a.amount) : ''}${a.percent ? ' +' + a.percent + '%' : ''}</div>`;
    $w('extra').innerHTML = cat.attributes.filter((a) => !a.requiresDriver).map(chip).join('') || `<span class="mute">—</span>`;
    $w('req').innerHTML = cat.attributes.filter((a) => a.requiresDriver).map(chip).join('') || `<span class="mute">—</span>`;
    win.body.querySelectorAll('[data-g]').forEach((c) => c.addEventListener('click', () => { groupId = Number(c.dataset.g); reqId = null; chips(); est(); }));
    win.body.querySelectorAll('[data-a]').forEach((c) => c.addEventListener('click', () => { attrs.has(c.dataset.a) ? attrs.delete(c.dataset.a) : attrs.add(c.dataset.a); reqId = null; chips(); est(); }));
  }

  // ---- карточка звонящего
  async function loadCard() {
    lastPts = []; $w('histBox').style.display = 'none';
    if ($w('phone').value.replace(/\D/g, '').length < 9) { $w('card').innerHTML = ''; return; }
    const c = await api('clients/card?phone=' + encodeURIComponent($w('phone').value)).catch(() => null);
    if (!c || !WM.has(win.id)) return;
    if (!c.known) { $w('card').innerHTML = `<div class="cname">${tr('Новый клиент', 'Yangi mijoz')}</div><div class="mute">${tr('Заказов с этого номера ещё не было', 'Bu raqamdan hali buyurtma bo‘lmagan')}</div>`; return; }
    if (c.name && !$w('name').value) $w('name').value = c.name;
    lastPts = c.lastPoints || [];
    const S = STATE(), total = c.orders.done + c.orders.cancelled + c.orders.noShow, last = c.history[0];
    const cats = { white: tr('белый список', 'oq ro‘yxat'), grey: tr('серый список', 'kulrang ro‘yxat'), black: tr('ЧЁРНЫЙ СПИСОК', 'QORA RO‘YXAT') };
    $w('card').innerHTML = `<div class="cname">${esc(c.name || tr('Без имени', 'Ismsiz'))}</div><div class="mute">${esc(c.phone)}${c.orders.done >= 5 ? ' · ' + tr('постоянный клиент', 'doimiy mijoz') : ''}${c.category !== 'normal' ? ` · <b style="color:var(--redd)">${cats[c.category]}</b>` : ''}</div>
      ${c.activeOrder ? `<div style="color:var(--redd);font-weight:700">${tr('Уже есть активный заказ №', 'Faol buyurtma bor №')}${c.activeOrder.id}</div>` : ''}
      <div class="cstats"><div class="stat"><b>${total}</b><span class="mute">${tr('всего заказов', 'jami buyurtma')}</span></div><div class="stat"><b>${c.orders.done}</b><span class="mute">${tr('выполнено', 'bajarilgan')}</span></div><div class="stat"><b>${c.orders.cancelled + c.orders.noShow}</b><span class="mute">${tr('отмен и невыходов', 'bekor va chiqmagan')}</span></div></div>
      <div class="cinfo">${last ? `${tr('Последний заказ', 'Oxirgi buyurtma')}: ${dm(last.at)}, ${esc(last.pickup)}${last.destination ? ' → ' + esc(last.destination) : ''}${last.total != null ? ', ' + sum(last.total) : ''}<br>` : ''}${c.frequentRoute ? `${tr('Чаще всего едет', 'Ko‘p yuradigan yo‘li')}: ${esc(c.frequentRoute.pickup)} → ${esc(c.frequentRoute.destination || '')}, ${c.frequentRoute.times} ${tr('раз', 'marta')}<br>` : ''}${c.orders.fromPhone >= c.orders.fromApp ? tr('Обычно заказывает по телефону', 'Odatda telefon orqali buyurtma qiladi') : tr('Обычно заказывает из приложения', 'Odatda ilovadan buyurtma qiladi')} · ${tr('бонусы', 'bonuslar')} ${num(c.bonus) || 0}${c.note ? `<br>${tr('Заметка', 'Eslatma')}: ${esc(c.note)}` : ''}</div>
      ${lastPts.length ? `<div class="caddr"><div class="mute" style="font-weight:600">${tr('Последние адреса', 'Oxirgi manzillar')}</div>${lastPts.map((x, i) => `<button class="addr" data-i="${i}">F${i + 1} · ${esc(x.text)}</button>`).join('')}</div>` : ''}`;
    win.body.querySelectorAll('.addr').forEach((b) => b.addEventListener('click', () => useAddr(Number(b.dataset.i))));
    $w('hist').innerHTML = c.history.map((h) => `<tr><td>${dm(h.at)}</td><td>${esc(h.pickup)}${h.destination ? ' → ' + esc(h.destination) : ''}</td><td><span style="font-weight:600;color:${h.state === 'done' ? 'var(--g)' : FIN.includes(h.state) ? 'var(--redd)' : 'var(--ink)'}">${S[h.state] || h.state}${h.cancelReason ? ': ' + esc(h.cancelReason) : ''}</span></td><td class="r">${num(h.total)}</td></tr>`).join('');
    $w('histBox').style.display = c.history.length ? '' : 'none';
  }
  function useAddr(i) {
    const x = lastPts[i]; if (!x) return;
    const toA = !$w('from').value;
    $w(toA ? 'from' : 'to').value = x.text;
    if (x.lat != null) { if (toA) A = { lat: x.lat, lon: x.lon }; else B = { lat: x.lat, lon: x.lon }; if (toA && M) M.map.panTo([x.lat, x.lon]); }
    pts();
  }

  // ---- подсказка адресов: свой справочник, затем свои геоданные (улицы, дома, места)
  const KIND = () => ({ street: tr('улица', 'ko‘cha'), house: tr('дом', 'uy'), poi: tr('место', 'joy'), place: tr('населённый пункт', 'aholi punkti') });
  function autocomplete(inp, list, which) {
    let items = [], sel = -1, h;
    const close = () => { list.style.display = 'none'; sel = -1; };
    const choose = (x) => { inp.value = x.name; close(); if (x.lat != null) { if (which === 'A') A = { lat: x.lat, lon: x.lon }; else B = { lat: x.lat, lon: x.lon }; if (M) M.map.panTo([x.lat, x.lon]); pts(); } else toast(tr('У этого адреса ещё нет точки: поставьте её на карте, и она запомнится', 'Bu manzilning nuqtasi yo‘q: xaritada belgilang, eslab qolinadi')); };
    const show = () => { list.innerHTML = items.map((x, i) => `<div data-i="${i}" class="${i === sel ? 'sel' : ''}"><span>${esc(x.name)}${x.source === 'map' ? ` <span class="mute">${esc([KIND()[x.kind], x.city].filter(Boolean).join(', '))}</span>` : x.alias ? ` <span class="mute">${esc(x.alias)}</span>` : ''}</span><span class="mute">${x.source === 'map' ? tr('карта', 'xarita') : x.lat != null ? '●' : tr('без точки', 'nuqtasiz')}</span></div>`).join(''); list.style.display = items.length ? '' : 'none'; list.querySelectorAll('div').forEach((d) => d.addEventListener('mousedown', (e) => { e.preventDefault(); choose(items[Number(d.dataset.i)]); })); };
    inp.addEventListener('input', () => { if (which === 'A') A = null; else B = null; pts(); clearTimeout(h); h = setTimeout(async () => { const q = inp.value.trim(); if (q.length < 2) return close(); items = await api(`places?serviceId=${sid}&q=${encodeURIComponent(q)}`).catch(() => []); sel = -1; show(); }, 200); });
    inp.addEventListener('keydown', (e) => {
      if (list.style.display === 'none') return;
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); show(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); show(); }
      else if (e.key === 'Enter' && sel >= 0) { e.preventDefault(); e.stopPropagation(); choose(items[sel]); }
      else if (e.key === 'Escape') { e.stopPropagation(); close(); }
    });
    inp.addEventListener('blur', () => setTimeout(close, 150));
  }
  autocomplete($w('from'), $w('ac-from'), 'A'); autocomplete($w('to'), $w('ac-to'), 'B');

  const dirty = () => ['phone', 'name', 'from', 'to', 'contact', 'pass', 'comment', 'at'].some((r) => $w(r).value.trim()) || !!A || !!B;
  function clearForm() { A = B = null; attrs = new Set(); lastPts = []; ['phone', 'name', 'from', 'to', 'contact', 'pass', 'comment', 'at'].forEach((r) => ($w(r).value = '')); $w('card').innerHTML = ''; $w('histBox').style.display = 'none'; chips(); pts(); $w('phone').focus(); }
  async function create() {
    if (!$w('phone').value.trim()) return void toast(tr('Введите телефон клиента', 'Mijoz telefonini kiriting'), true);
    if (!$w('from').value.trim()) return void toast(tr('Введите адрес подачи', 'Olib ketish manzilini kiriting'), true);
    if (sending) return; // второй Enter, пока первый запрос ещё идёт
    sending = true; $w('go').disabled = true;
    reqId = reqId || uuid();
    const from = $w('from').value.trim(), to = $w('to').value.trim(), a = A, b = B;
    const r = await act(() => api('orders', 'POST', {
      serviceId: sid, groupId, clientPhone: $w('phone').value, clientName: $w('name').value || undefined, source: 'phone',
      contactPhone: $w('contact').value || undefined, passenger: $w('pass').value || undefined,
      pickup: { text: from, ...(a || {}) }, destination: to ? { text: to, ...(b || {}) } : undefined,
      comment: $w('comment').value || undefined, attributes: [...attrs], pickupAt: atIso(), requestId: reqId,
    }));
    sending = false;
    if (WM.has(win.id)) $w('go').disabled = false;
    if (!r) return;
    // свой справочник адресов учится: название с точкой запоминается для следующих заказов
    if (a) api('places', 'POST', { serviceId: sid, name: from, ...a }).catch(() => {});
    if (to && b) api('places', 'POST', { serviceId: sid, name: to, ...b }).catch(() => {});
    toast(`${tr('Заказ №', 'Buyurtma №')}${r.id}: ${STATE()[r.state] || r.state}`);
    created = true;
    orderCreated(r); // сначала сообщаем остальным окнам: вынесенное окно после закрытия уже ничего не скажет
    WM.close(win.id, true);
  }

  $w('phone').addEventListener('input', () => { clearTimeout(cardT); cardT = setTimeout(loadCard, 450); });
  for (const ev of ['input', 'change']) win.body.addEventListener(ev, () => { reqId = null; });
  $w('pickA').addEventListener('click', (e) => { e.preventDefault(); pick = 'A'; toast(tr('Нажмите на карте место подачи', 'Xaritada olib ketish joyini bosing')); });
  $w('pickB').addEventListener('click', (e) => { e.preventDefault(); pick = 'B'; toast(tr('Нажмите на карте место назначения', 'Xaritada boradigan joyni bosing')); });
  $w('at').addEventListener('change', est);
  // клиент просит доставку: тот же номер одним щелчком уходит в операторскую доставки
  $w('toGo').addEventListener('click', (e) => { e.preventDefault(); openDelivery($w('phone').value); });
  $w('clear').addEventListener('click', clearForm);
  $w('cancel').addEventListener('click', () => WM.close(win.id));
  $w('go').addEventListener('click', create);

  if (p.repeat) { // «Повторить»: тот же клиент и те же адреса
    const o = p.repeat;
    $w('phone').value = o.client.phone || ''; $w('name').value = o.client.name || ''; $w('from').value = o.pickup.text; $w('to').value = o.destination?.text || '';
    A = o.pickup.lat != null ? { lat: o.pickup.lat, lon: o.pickup.lon } : null; B = o.destination?.lat != null ? { lat: o.destination.lat, lon: o.destination.lon } : null;
    if (o.groupId && cat.groups.some((g) => g.id === o.groupId)) groupId = o.groupId;
  }
  if (p.pickup) {
    A = { lat: Number(p.pickup.lat), lon: Number(p.pickup.lon) };
    if (p.pickup.text) $w('from').value = p.pickup.text;
    // точка выбрана на карте: подписываем её тем, что там находится по своим геоданным
    else api(`geo/reverse?lat=${A.lat}&lon=${A.lon}`).then((r) => { if (r?.text && WM.has(win.id) && !$w('from').value.trim()) { $w('from').value = r.text; pts(); } }).catch(() => {});
  }
  if (p.phone) $w('phone').value = p.phone;
  chips(); pts(); applyLang();
  if ($w('phone').value) loadCard();
  if (A && M) M.map.setView([A.lat, A.lon], 15);
  // курсор сразу в поле телефона: оператор нажимает Insert и тут же набирает номер, первые цифры не должны пропасть
  $w('phone').focus();
  setTimeout(() => { if (WM.has(win.id) && !win.body.contains(document.activeElement)) $w('phone').focus(); }, 30);

  return {
    render: () => { near(); draw(); },
    resize: () => M?.map.invalidateSize(),
    focus: () => {},
    canClose: () => created || !dirty() || confirm(tr('Закрыть окно? Набранный заказ не сохранится.', 'Oyna yopilsinmi? Terilgan buyurtma saqlanmaydi.')),
    close: () => { clearTimeout(cardT); M?.map.remove(); },
    key(e) {
      if (['F1', 'F2', 'F3'].includes(e.key) && lastPts.length && !e.defaultPrevented) { e.preventDefault(); useAddr(Number(e.key[1]) - 1); return; }
      if (e.key === 'Escape') { e.preventDefault(); WM.close(win.id); return; }
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && win.body.contains(e.target)) { e.preventDefault(); if (e.target === $w('phone')) $w('from').focus(); else create(); }
    },
  };
}

// ---------------------------------------------------------------- открытый заказ
/** Пока водитель не приехал, у заказа можно менять и подачу, и доплаты. */
const early = (o) => ['preliminary', 'searching', 'offered', 'assigned'].includes(o.state);
function orderCard(win, id) {
  let o = orders.find((x) => x.id === id) || null, ed = null, pick = false, busy = false, loaded = false;
  win.body.innerHTML = `<div class="ocols"><div class="ocol form" data-r="info"><div class="mute" style="padding:8px">${tr('Загрузка…', 'Yuklanmoqda…')}</div></div>
    <div class="ocol side"><div data-r="map" class="omap"></div><div class="h" style="margin:8px 0 4px" data-uz="Buyurtma voqealari">События заказа</div><div data-r="ev" class="oev"></div></div></div>`;
  const $w = (r) => win.body.querySelector(`[data-r="${r}"]`);
  const M = orderMap(win, async (pt) => {
    if (!pick || !ed) return;
    if (pick === 'A') {
      ed.apt = pt;
      const r = await api(`geo/reverse?lat=${pt.lat}&lon=${pt.lon}`).catch(() => null); if (r?.text && !ed.fromTyped) ed.from = r.text;
      pick = false; paint(); draw(); return;
    }
    pick = false; ed.pt = pt;
    if (!ed.to.trim()) { const r = await api(`geo/reverse?lat=${pt.lat}&lon=${pt.lon}`).catch(() => null); if (r?.text) ed.to = r.text; }
    paint(); draw();
  });
  let fitted = false;

  function draw() {
    if (!M || !o) return; M.layer.clearLayers();
    const live = !FIN.includes(o.state), d = o.driver ? drivers.find((x) => x.id === o.driver.id) : null, box = [];
    if (o.pickup.lat != null) { L.marker([o.pickup.lat, o.pickup.lon], { icon: mkIcon('a') }).bindTooltip('A', { permanent: true, direction: 'top' }).addTo(M.layer); box.push([o.pickup.lat, o.pickup.lon]); }
    if (o.destination?.lat != null) { L.marker([o.destination.lat, o.destination.lon], { icon: mkIcon('b') }).bindTooltip('B', { permanent: true, direction: 'top' }).addTo(M.layer); box.push([o.destination.lat, o.destination.lon]); if (o.pickup.lat != null) L.polyline([[o.pickup.lat, o.pickup.lon], [o.destination.lat, o.destination.lon]], { color: '#0F4D2E', weight: 3, dashArray: '8 6' }).addTo(M.layer); }
    if (live && d?.lat != null) { L.marker([d.lat, d.lon], { icon: mkIcon('busy') }).bindTooltip(`${d.callsign || ''} ${d.name}`, { permanent: true, direction: 'bottom' }).addTo(M.layer); box.push([d.lat, d.lon]); }
    if (live && !o.driver) drivers.filter((x) => x.status === 'free' && x.lat != null).forEach((x) => L.marker([x.lat, x.lon], { icon: mkIcon('') }).bindTooltip(`${x.callsign || ''} ${x.name}`).addTo(M.layer));
    if (ed?.apt) L.marker([ed.apt.lat, ed.apt.lon], { icon: mkIcon('a') }).bindTooltip(tr('новая подача', 'yangi olib ketish joyi'), { permanent: true, direction: 'top' }).addTo(M.layer);
    if (ed?.pt) L.marker([ed.pt.lat, ed.pt.lon], { icon: mkIcon('b') }).bindTooltip(tr('новое «куда»', 'yangi manzil'), { permanent: true, direction: 'top' }).addTo(M.layer);
    // Заказ целиком в поле зрения: один раз, когда окно уже нарисовано полностью (события заказа занимают место под картой).
    // Дальше карту двигает только оператор.
    if (!fitted && box.length) { M.map.invalidateSize(); if (box.length === 1) M.map.setView(box[0], 15); else M.map.fitBounds(box, { padding: [34, 34], maxZoom: 16 }); if (loaded) fitted = true; }
  }

  function paint() {
    if (!o) return;
    const S = STATE(), live = !FIN.includes(o.state), free = drivers.filter((d) => d.status === 'free');
    WM.setTitle(win.id, `${tr('Заказ № ', 'Buyurtma № ')}${o.id} · ${S[o.state] || o.state}`);
    const rc = o.receipt, parts = rc ? [[tr('посадка', 'o‘tirish'), rc.boarding], [tr('расстояние', 'masofa'), rc.distance], [tr('ожидание', 'kutish'), rc.waiting], [tr('остановки', 'to‘xtashlar'), rc.stops], ...(rc.surcharges || []).map((s) => [s.name, s.amount])].filter((x) => x[1]).map((x) => `${esc(x[0])} ${num(x[1])}`).join(' + ') : '';
    const row = (k, v) => (v ? `<div class="kv"><span>${k}</span><div>${v}</div></div>` : '');
    $w('info').innerHTML = `
      <div class="ohead s-${o.state}"><span class="st">${esc(S[o.state] || o.state)}</span><b>№ ${o.id}</b><span class="mute">${dm(o.createdAt)}${o.pickupAt ? ` · ${tr('ко времени', 'vaqtga')} ${dm(o.pickupAt)}` : ''} · ${esc(groupName(o.groupId))}</span><span class="total">${o.total != null ? sum(o.total) : o.estimate != null ? '≈ ' + sum(o.estimate) : ''}</span></div>
      ${row(tr('Клиент', 'Mijoz'), `<b>${esc(o.client.name || tr('Без имени', 'Ismsiz'))}</b> ${esc(o.client.phone || '')}${o.source === 'street' ? ` · ${o.continuesOrderId ? tr('продолжение №', 'davomi №') + o.continuesOrderId : tr('с бордюра', 'yo‘ldan')}` : ''}`)}
      ${row(tr('Звонить на', 'Qo‘ng‘iroq'), o.contactPhone ? esc(o.contactPhone) + (o.passenger ? ' · ' + esc(o.passenger) : '') : o.passenger ? esc(o.passenger) : '')}
      ${row(tr('Откуда', 'Qayerdan'), esc(o.pickup.text) + (o.pickup.lat == null ? ` <span class="mute">(${tr('без точки', 'nuqtasiz')})</span>` : ''))}
      ${row(tr('Куда', 'Qayerga'), o.destination ? esc(o.destination.text) : `<span class="mute">${tr('не указано', 'ko‘rsatilmagan')}</span>`)}
      ${row(tr('Водитель', 'Haydovchi'), o.driver ? `<b>${esc(o.driver.callsign || '')} ${esc(o.driver.name)}</b> · ${esc(o.driver.car || '')} <a href="#" data-r="trk">${tr('трекинг', 'treking')}</a>` : live ? `<span style="color:var(--redd)">${tr('не назначен', 'tayinlanmagan')}</span>` : '')}
      ${row(tr('Комментарий', 'Izoh'), esc(o.comment || ''))}
      ${row(tr('Атрибуты', 'Atributlar'), esc([...(o.surcharges || []).map((s) => s.name), ...(o.requiredAttrs || [])].join(', ')))}
      ${row(tr('Чек', 'Chek'), rc ? `${parts} = <b>${sum(o.total)}</b>${o.meter?.totalKm != null ? ' · ' + kmTxt(o.meter.totalKm * 1000) : ''}` : '')}
      ${row(tr('Причина отмены', 'Bekor qilish sababi'), esc(o.cancelReason || ''))}
      ${o.reviewReasons?.length ? row(tr('Проверить', 'Tekshirish'), `<span style="color:var(--redd)">${esc(o.reviewReasons.join(', '))}</span>`) : ''}
      <div class="oacts">
        ${live ? `<div class="oact"><select data-r="as"><option value="">${tr('Назначить вручную…', 'Qo‘lda tayinlash…')}</option>${free.map((d) => ({ d, m: o.pickup.lat != null && d.lat != null ? distM(d, o.pickup) : null })).sort((x, y) => (x.m ?? 1e12) - (y.m ?? 1e12)).map(({ d, m }) => `<option value="${d.id}">${esc(d.callsign || '')} · ${esc(d.name)}${m != null ? ' · ' + kmTxt(m) : ''}</option>`).join('')}${drivers.filter((d) => d.mode === 'with_client' && !d.nextOrderId && d.id !== o.driver?.id).map((d) => `<option value="${d.id}">${esc(d.callsign || '')} · ${esc(d.name)} · ${tr('следующим, довозит клиента', 'keyingi, mijozni olib boryapti')}</option>`).join('')}</select><button class="btn sm" data-r="assign">${tr('Назначить', 'Tayinlash')}</button></div>
        <div class="oact"><select data-r="cr">${(reasons.operator.length ? reasons.operator : ['Клиент отказался']).map((r) => `<option>${esc(r)}</option>`).join('')}</select><button class="btn red sm" data-r="cancel">${tr('Отменить заказ', 'Bekor qilish')}</button></div>` : ''}
        ${live && ed ? `<div class="oedit">${early(o) ? `<label class="f" style="grid-column:1/3">${tr('Откуда', 'Qayerdan')} ${ed.apt ? `<b style="color:var(--g)">· ${tr('новая точка стоит', 'yangi nuqta qo‘yildi')}</b>` : ''}<div class="orow"><input data-r="ed-from" value="${esc(ed.from)}"><button class="btn line sm" data-r="ed-picka" style="white-space:nowrap">${tr('Точка на карте', 'Xaritada nuqta')}</button></div></label>` : ''}<label class="f" style="grid-column:1/3">${tr('Куда', 'Qayerga')} ${ed.pt ? `<b style="color:var(--g)">· ${tr('новая точка стоит', 'yangi nuqta qo‘yildi')}</b>` : ''}<div class="orow"><input data-r="ed-to" value="${esc(ed.to)}"><button class="btn line sm" data-r="ed-pick" style="white-space:nowrap">${tr('Точка на карте', 'Xaritada nuqta')}</button></div></label>${early(o) ? `<div style="grid-column:1/3"><div class="mute" style="margin-bottom:4px">${tr('Доплаты и требования', 'Qo‘shimcha to‘lov va talablar')}</div><div class="chips">${cat.attributes.map((a) => `<div class="chip ${ed.attrs.has(a.name) ? 'on' : ''}" data-ea="${esc(a.name)}">${esc(attrName(a))}${a.amount ? ' +' + num(a.amount) : ''}${a.percent ? ' +' + a.percent + '%' : ''}</div>`).join('')}</div></div>` : ''}<label class="f">${tr('Звонить на', 'Qo‘ng‘iroq')}<input data-r="ed-contact" value="${esc(ed.contact)}"></label><label class="f">${tr('Пассажир', 'Yo‘lovchi')}<input data-r="ed-pass" value="${esc(ed.pass)}"></label><label class="f" style="grid-column:1/3">${tr('Комментарий водителю', 'Haydovchiga izoh')}<input data-r="ed-comment" value="${esc(ed.comment)}"></label><div class="orow" style="grid-column:1/3;justify-content:flex-end"><button class="btn line sm" data-r="ed-x">${tr('Не менять', 'O‘zgartirmaslik')}</button><button class="btn sm" data-r="ed-save">${tr('Сохранить правку', 'Saqlash')}</button></div></div>` : ''}
        <div class="orow">${live && !ed ? `<button class="btn line sm" data-r="ed">${tr('Изменить заказ', 'O‘zgartirish')}</button>` : ''}${o.needsReview && !live ? `<button class="btn line sm" data-r="rev">${tr('Проверено', 'Tekshirildi')}</button>` : ''}<button class="btn line sm" data-r="repeat">${tr('Повторить', 'Takrorlash')}</button><button class="btn line sm" data-r="close">${tr('Закрыть · Esc', 'Yopish · Esc')}</button></div>
      </div>`;
    $w('ev').innerHTML = (o.events || []).map((e) => `<div><b>${hm(e.at)}</b> ${esc(S[e.to_state] || e.to_state)}${e.reason ? ` <span class="mute">(${esc(e.reason)})</span>` : ''}</div>`).join('') || `<div class="mute">${tr('Событий нет', 'Voqealar yo‘q')}</div>`;

    const on = (r, ev, fn) => $w(r)?.addEventListener(ev, fn);
    // после удачного действия поле, в котором стоял курсор, отпускается: иначе окно считало бы, что оператор ещё набирает, и не обновилось
    const done = async (fn, ok) => { if (busy) return; busy = true; const r = await act(fn, ok); busy = false; if (r) { ed = null; pick = false; const a = document.activeElement; if (a && win.body.contains(a)) a.blur(); await load(); dataChanged(); } };
    on('assign', 'click', () => { const driverId = Number($w('as').value); if (!driverId) return void toast(tr('Выберите водителя', 'Haydovchini tanlang'), true); done(() => api(`orders/${id}/assign`, 'POST', { driverId }), tr('Водитель назначен', 'Haydovchi tayinlandi')); });
    on('cancel', 'click', () => done(() => api(`orders/${id}/cancel`, 'POST', { reason: $w('cr').value }), tr('Заказ отменён', 'Buyurtma bekor qilindi')));
    on('rev', 'click', () => done(() => api(`orders/${id}/review-done`, 'POST', {}), tr('Отметка снята', 'Belgi olindi')));
    on('ed', 'click', () => { ed = { from: o.pickup.text || '', fromTyped: false, apt: null, attrs: new Set([...(o.surcharges || []).map((x) => x.name), ...(o.requiredAttrs || [])]), to: o.destination?.text || '', comment: o.comment || '', contact: o.contactPhone || '', pass: o.passenger || '', pt: null }; paint(); $w('ed-to')?.focus(); });
    on('ed-x', 'click', () => { ed = null; pick = false; paint(); draw(); });
    on('ed-picka', 'click', () => { pick = 'A'; toast(tr('Нажмите на карте новое место подачи', 'Xaritada yangi olib ketish joyini bosing')); });
    on('ed-from', 'input', (e) => { ed.from = e.target.value; ed.fromTyped = true; ed.apt = null; });
    win.body.querySelectorAll('[data-ea]').forEach((b) => b.addEventListener('click', () => { const n = b.dataset.ea; ed.attrs.has(n) ? ed.attrs.delete(n) : ed.attrs.add(n); b.classList.toggle('on'); }));
    on('ed-pick', 'click', () => { pick = true; toast(tr('Нажмите на карте новое место назначения', 'Xaritada yangi boradigan joyni bosing')); });
    for (const [r, k] of [['ed-to', 'to'], ['ed-comment', 'comment'], ['ed-contact', 'contact'], ['ed-pass', 'pass']]) on(r, 'input', (e) => { ed[k] = e.target.value; if (k === 'to') ed.pt = null; });
    on('ed-save', 'click', () => {
      const same = (o.destination?.text || '') === ed.to.trim() && !ed.pt;
      const destination = !ed.to.trim() ? null : { text: ed.to.trim(), ...(ed.pt || (same && o.destination?.lat != null ? { lat: o.destination.lat, lon: o.destination.lon } : {})) };
      // подача и доплаты уходят, только если их меняли: у приехавшего водителя их менять уже нельзя
      const extra = {}, was = [...(o.surcharges || []).map((x) => x.name), ...(o.requiredAttrs || [])];
      if (early(o) && (ed.apt || ed.from.trim() !== (o.pickup.text || ''))) {
        if (!ed.from.trim()) return void toast(tr('Укажите адрес подачи', 'Olib ketish manzilini kiriting'), true);
        // поправили только слова: прежняя точка остаётся, если оператор это подтвердит; без точки заказ некому предложить
        const keep = !ed.apt && o.pickup.lat != null && confirm(tr('Новая точка на карте не выбрана. Оставить прежнюю точку подачи?', 'Xaritada yangi nuqta tanlanmagan. Avvalgi olib ketish nuqtasi qolsinmi?'));
        extra.pickup = { text: ed.from.trim(), ...(ed.apt || (keep ? { lat: o.pickup.lat, lon: o.pickup.lon } : {})) };
      }
      if (early(o) && (was.some((n) => !ed.attrs.has(n)) || [...ed.attrs].some((n) => !was.includes(n)))) extra.attributes = [...ed.attrs];
      done(() => api(`orders/${id}/edit`, 'POST', { ...extra, destination, comment: ed.comment, contactPhone: ed.contact, passenger: ed.pass }), tr('Заказ изменён, водитель видит правку', 'Buyurtma o‘zgartirildi, haydovchi ko‘radi'));
    });
    on('repeat', 'click', () => openWin('order', { repeat: o }));
    on('close', 'click', () => WM.close(win.id));
    // трекинг этого заказа: от получаса до принятия до получаса после окончания, участок заказа выделен
    on('trk', 'click', (e) => { e.preventDefault(); const a = new Date(o.assignedAt || o.createdAt).getTime(), b = o.finishedAt ? new Date(o.finishedAt).getTime() : Date.now(); openWin('track', { driverId: o.driver.id, from: a - 30 * 60e3, to: b + 30 * 60e3, orderId: o.id }); });
  }

  async function load() {
    try { o = await api('orders/' + id); loaded = true; } catch (e) { if (!loaded) { $w('info').innerHTML = `<div class="mute" style="padding:8px">${esc(e.message)}</div>`; return; } }
    if (!WM.has(win.id)) return;
    // пока оператор набирает правку или выбирает из списка, окно не перерисовывается под руками
    const a = document.activeElement;
    if (!(a && win.body.contains(a) && ['INPUT', 'SELECT'].includes(a.tagName)) && !mouseHeld()) paint();
    draw();
  }
  if (o) { paint(); draw(); }
  load();

  return {
    render: () => { if (!busy) load(); },
    resize: () => M?.map.invalidateSize(),
    close: () => M?.map.remove(),
    key(e) { if (e.key === 'Escape') { e.preventDefault(); if (ed) { ed = null; pick = false; paint(); draw(); } else WM.close(win.id); } },
  };
}
