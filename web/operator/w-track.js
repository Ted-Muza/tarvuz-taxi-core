// Окно «Трекинг экипажа»: где ездил водитель за выбранное время (сегодня, вчера, последние часы или свой отрезок:
// ночная смена идёт через полночь). Линия на карте раскрашена по тому, чем он был занят (свободен, ехал к клиенту,
// ждал, вёз), рядом итоги: часы на линии, в движении и стоя, километры с заказом и без. Ползунок проигрывает запись.
WIN.track = {
  title: () => tr('Трекинг экипажа', 'Ekipaj trekingi'),
  geo: { x: 0.08, y: 0.05, w: 0.84, h: 0.9 },
  build(win, p) {
    // период: 'today' и 'yesterday' — сутки по Ташкенту, 'h12' и 'h24' — последние часы (окно ползёт за временем), 'custom' — свой отрезок
    let driverId = Number(p.driverId) || selDriver || null, preset = 'today', from = 0, to = 0, day = null, loading = 0, idx = 0, playing = null, rate = 5, cursor = null, focusOrder = null;
    const dayStart = (d) => new Date(`${d}T00:00:00+05:00`).getTime();
    const setPreset = (k, d) => {
      preset = k; const now = Date.now();
      if (k === 'today') { from = dayStart(today()); to = from + 86400e3; }
      else if (k === 'yesterday') { to = dayStart(today()); from = to - 86400e3; }
      else if (k === 'h12') { to = now; from = now - 12 * 3600e3; }
      else if (k === 'h24') { to = now; from = now - 24 * 3600e3; }
      else if (k === 'day' && d) { preset = 'custom'; from = dayStart(d); to = from + 86400e3; }
    };
    /** Что показать: день (date), свой отрезок (from и to, миллисекунды) или заказ (orderId: его участок выделяется). */
    const want = (q) => {
      const a = Number(q.from), b = Number(q.to);
      if (a > 0 && b > a) { preset = 'custom'; from = a; to = Math.min(b, a + 3 * 86400e3); }
      else if (/^\d{4}-\d{2}-\d{2}$/.test(q.date || '')) setPreset('day', q.date);
      else return false;
      return true;
    };
    // ночью «сегодня» ещё пустое: показываем последние 12 часов
    if (!want(p)) setPreset(new Date(Date.now() + 5 * 3600e3).getUTCHours() < 6 ? 'h12' : 'today');
    focusOrder = Number(p.orderId) || null;
    const T_COLOR = { free: MODE_COLOR.free, to_client: MODE_COLOR.to_client, waiting: MODE_COLOR.waiting, with_client: MODE_COLOR.with_client };
    win.body.innerHTML = `
      <div class="wtool">
        <label class="inl"><span data-uz="Ekipaj:">Экипаж:</span><select data-r="who" style="min-width:210px"></select></label>
        <button data-pre="today"><span data-uz="Bugun">Сегодня</span></button><button data-pre="yesterday"><span data-uz="Kecha">Вчера</span></button><button data-pre="h12"><span data-uz="12 soat">12 часов</span></button><button data-pre="h24"><span data-uz="24 soat">24 часа</span></button>
        <label class="inl"><span data-uz="dan">с</span><input type="datetime-local" data-r="from"></label><label class="inl"><span data-uz="gacha">по</span><input type="datetime-local" data-r="to"></label>
        <button data-r="prev" title="${esc(tr('Раньше на такой же отрезок', 'Shuncha vaqt oldin'))}">◀</button><button data-r="next" title="${esc(tr('Позже на такой же отрезок', 'Shuncha vaqt keyin'))}">▶</button>
        <span class="lg" style="margin-left:auto">${['free', 'to_client', 'waiting', 'with_client'].map((m) => `<i style="background:${T_COLOR[m]}"></i><span data-lm="${m}"></span>`).join('')}</span>
      </div>
      <div class="tcols">
        <div class="tleft"><div class="wmap" data-r="map"></div>
          <div class="tplay"><button data-r="play">▶</button><select data-r="rate"><option value="1">×1</option><option value="5" selected>×5</option><option value="20">×20</option><option value="60">×60</option></select>
            <span class="tedge" data-r="t0"></span><div class="tbar"><div class="tline" data-r="line"></div><input type="range" data-r="pos" min="0" max="0" value="0"></div><span class="tedge" data-r="t1"></span>
            <span data-r="now" class="tnow"></span></div>
        </div>
        <div class="tside"><div data-r="sum"></div>
          <div class="h" style="margin:10px 0 4px" data-uz="Shu vaqtdagi buyurtmalar">Заказы за это время</div>
          <div class="wgrid" style="flex:1;min-height:90px"><table class="g fit"><thead><tr><th style="width:52px" data-uz="Vaqt">Время</th><th data-uz="Yo‘nalish">Маршрут</th><th style="width:78px" class="r" data-uz="Summa">Сумма</th></tr></thead><tbody data-r="trips"></tbody></table></div>
        </div>
      </div>`;
    const $w = (r) => win.body.querySelector(`[data-r="${r}"]`);
    $w('map').id = 'map-' + win.id;
    const map = makeMap($w('map').id), layer = map ? L.layerGroup().addTo(map) : null;
    const hms = (t) => new Date(t * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Tashkent' });
    const hmT = (d) => new Date(d).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tashkent' });
    const dur = (min) => (min >= 60 ? `${Math.floor(min / 60)} ${tr('ч', 'soat')} ${String(min % 60).padStart(2, '0')} ${tr('мин', 'daq')}` : `${min} ${tr('мин', 'daq')}`);
    const km = (v) => String(v ?? 0).replace('.', ',') + ' ' + tr('км', 'km');
    /** Время для поля «дата и время» (по часам этого компьютера) и обратно. */
    const toField = (ms) => { const x = new Date(ms - new Date(ms).getTimezoneOffset() * 60e3); return x.toISOString().slice(0, 16); };
    const dayTxt = (ms) => new Date(ms).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tashkent' }).replace(',', '');

    function who() {
      const el = $w('who'), list = drivers.slice().sort((a, b) => String(a.callsign || a.name).localeCompare(String(b.callsign || b.name), 'ru', { numeric: true }));
      const html = `<option value="">${esc(tr('— выберите —', '— tanlang —'))}</option>` + list.map((d) => `<option value="${d.id}">${esc(d.callsign || '—')} · ${esc(d.name)}</option>`).join('');
      if (el.dataset.html !== html && document.activeElement !== el) { el.innerHTML = html; el.dataset.html = html; }
      el.value = driverId ? String(driverId) : '';
    }

    function drawRoute() {
      if (!map) return; layer.clearLayers(); cursor = null;
      const r = day?.route || []; if (!r.length) return;
      // подряд идущие точки одного занятия — одна линия; обрыв связи (больше двух минут без точек, отмечает сервер) линию рвёт
      let line = null, mode = null;
      const flush = () => { if (line && line.length > 1) L.polyline(line, { color: T_COLOR[mode] || '#555', weight: mode === 'with_client' ? 5 : 4, opacity: focusOrder ? 0.35 : 0.9 }).addTo(layer); };
      for (let i = 0; i < r.length; i++) {
        const a = r[i - 1], b = r[i], gap = !a || b.gap;
        if (gap || b.mode !== mode) { flush(); line = gap ? [] : [[a.lat, a.lon]]; mode = b.mode; }
        line.push([b.lat, b.lon]);
      }
      flush();
      if (focusOrder) { const part = r.filter((x) => x.orderId === focusOrder); if (part.length > 1) L.polyline(part.map((x) => [x.lat, x.lon]), { color: '#111', weight: 7, opacity: 0.9 }).addTo(layer), L.polyline(part.map((x) => [x.lat, x.lon]), { color: '#FFD23F', weight: 4 }).addTo(layer); }
      // стоянки дольше трёх минут
      let s = 0;
      for (let i = 1; i <= r.length; i++) {
        if (i < r.length && distM(r[s], r[i]) < 40 && !r[i].gap) continue;
        const mins = Math.round((r[i - 1].t - r[s].t) / 60);
        if (mins >= 3) L.circleMarker([r[s].lat, r[s].lon], { radius: 6, color: '#333', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(`${tr('Стоял', 'Turdi')} ${dur(mins)} · ${hms(r[s].t).slice(0, 5)}–${hms(r[i - 1].t).slice(0, 5)}`).addTo(layer);
        s = i;
      }
      L.marker([r[0].lat, r[0].lon], { icon: mkIcon('a') }).bindTooltip(tr('Начало: ', 'Boshi: ') + hms(r[0].t).slice(0, 5)).addTo(layer);
      L.marker([r[r.length - 1].lat, r[r.length - 1].lon], { icon: mkIcon('b') }).bindTooltip(tr('Конец: ', 'Oxiri: ') + hms(r[r.length - 1].t).slice(0, 5)).addTo(layer);
      cursor = L.circleMarker([r[0].lat, r[0].lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#111', fillOpacity: 1 }).addTo(layer);
    }
    function fit(points) { if (map && points.length) { if (points.length === 1) map.setView(points[0], 15); else map.fitBounds(points, { padding: [30, 30], maxZoom: 17 }); } }

    /** Полоса над ползунком: чем был занят экипаж в каждый момент записи. Серое — записи нет (обрыв связи). */
    function strip() {
      const r = day?.route || [], el = $w('line');
      if (r.length < 2) { el.innerHTML = ''; $w('t0').textContent = $w('t1').textContent = ''; return; }
      const t0 = r[0].t, len = Math.max(1, r[r.length - 1].t - t0), parts = [];
      let s = 0;
      for (let i = 1; i <= r.length; i++) {
        if (i < r.length && !r[i].gap && r[i].mode === r[s].mode) continue;
        // участок до точки i относится к занятию, которое шло на этом участке; после обрыва участок начинается заново
        const end = i < r.length && !r[i].gap ? r[i].t : r[i - 1].t;
        if (end > r[s].t) parts.push(`<i style="left:${(((r[s].t - t0) / len) * 100).toFixed(3)}%;width:${(((end - r[s].t) / len) * 100).toFixed(3)}%;background:${T_COLOR[r[s].mode] || '#555'}" title="${esc(MODES()[r[s].mode] || r[s].mode)} ${hms(r[s].t).slice(0, 5)}–${hms(end).slice(0, 5)}"></i>`);
        s = i;
      }
      el.innerHTML = parts.join('');
      $w('t0').textContent = hms(t0).slice(0, 5); $w('t1').textContent = hms(r[r.length - 1].t).slice(0, 5);
    }
    /** Точка записи, ближайшая к времени t (секунды). */
    const nearest = (t) => { const r = day?.route || []; let lo = 0, hi = r.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (r[m].t < t) lo = m + 1; else hi = m; } return lo > 0 && t - r[lo - 1].t < r[lo].t - t ? lo - 1 : lo; };

    function at(i) {
      const r = day?.route || [];
      if (!r.length) { $w('now').textContent = ''; return; }
      idx = Math.min(Math.max(i, 0), r.length - 1); $w('pos').value = String(r[idx].t);
      const x = r[idx];
      if (cursor) { cursor.setLatLng([x.lat, x.lon]); cursor.setStyle({ fillColor: T_COLOR[x.mode] || '#111' }); }
      $w('now').innerHTML = `<b>${hms(x.t)}</b> · <i class="dot" style="background:${T_COLOR[x.mode]}"></i>${esc(MODES()[x.mode] || x.mode)}${x.speedKmh != null ? ` · ${Math.round(x.speedKmh)} ${tr('км/ч', 'km/soat')}` : ''}${x.orderId ? ` · ${tr('заказ № ', 'buyurtma № ')}${x.orderId}` : ''}`;
    }
    function play(on) {
      clearInterval(playing); playing = null; $w('play').textContent = '▶';
      const r = day?.route || [];
      if (!on || r.length < 2) return;
      if (idx >= r.length - 1) at(0);
      $w('play').textContent = '❚❚';
      // за один шаг (120 мс) проходит rate × 6 секунд записи: день в час записи проигрывается за секунды
      playing = setInterval(() => { let i = idx; const until = r[idx].t + rate * 6; while (i < r.length - 1 && r[i + 1].t <= until) i++; if (i === idx) i = Math.min(idx + 1, r.length - 1); at(i); if (map && cursor && !map.getBounds().pad(-0.1).contains(cursor.getLatLng())) map.panTo(cursor.getLatLng()); if (i >= r.length - 1) play(false); }, 120);
    }

    function paint() {
      const M = MODES();
      win.body.querySelectorAll('[data-lm]').forEach((el) => { el.textContent = M[el.dataset.lm]; });
      const d = drivers.find((x) => x.id === driverId);
      WM.setTitle(win.id, tr('Трекинг экипажа', 'Ekipaj trekingi') + (d ? ` · ${d.callsign || ''} ${d.name} · ${dayTxt(from)} – ${dayTxt(Math.min(to, Date.now()))}` : ''));
      win.body.querySelectorAll('[data-pre]').forEach((b) => b.classList.toggle('on', b.dataset.pre === preset));
      if (!driverId) { $w('sum').innerHTML = `<div class="mute">${tr('Выберите экипаж и время.', 'Ekipaj va vaqtni tanlang.')}</div>`; $w('trips').innerHTML = ''; return; }
      if (!day) { $w('sum').innerHTML = `<div class="mute">${tr('Загрузка…', 'Yuklanmoqda…')}</div>`; return; }
      const row = (k, v, cls = '') => `<div class="kv ${cls}"><span>${k}</span><div>${v}</div></div>`;
      const ses = day.online.sessions.map((s) => `${hmT(s.from)}–${s.open ? tr('сейчас', 'hozir') : hmT(s.to)}`).join(', ');
      const o = day.orders, noPts = !day.route.length;
      // доля времени с заказом и без: одной полоской, чтобы было видно с первого взгляда
      const withOrder = day.timeMin.withClient + day.timeMin.toClient + day.timeMin.waiting, all = withOrder + day.timeMin.free;
      const pc = (v) => (all ? Math.round((v / all) * 100) : 0);
      const share = all ? `<div class="tshare" title="${esc(tr('Доля записанного времени', 'Yozilgan vaqt ulushi'))}"><i style="width:${pc(day.timeMin.withClient)}%;background:${T_COLOR.with_client}"></i><i style="width:${pc(day.timeMin.toClient)}%;background:${T_COLOR.to_client}"></i><i style="width:${pc(day.timeMin.waiting)}%;background:${T_COLOR.waiting}"></i><i style="flex:1;background:${T_COLOR.free}"></i></div><div class="tsharel"><span>${tr('с заказом', 'buyurtma bilan')} ${pc(withOrder)}%</span><span>${tr('без заказа', 'buyurtmasiz')} ${100 - pc(withOrder)}%</span></div>` : '';
      $w('sum').innerHTML = `
        ${row(tr('На линии', 'Liniyada'), `<b>${dur(day.online.minutes ?? Math.round(day.online.hours * 60))}</b>${ses ? `<div class="mute">${esc(ses)}</div>` : ''}`)}
        ${row(tr('В движении', 'Harakatda'), `<b>${dur(day.movingMin.moving)}</b> · ${km(day.movingMin.km)}`)}
        ${row(tr('Стоял', 'Turgan'), dur(day.movingMin.standing))}
        ${day.movingMin.noData >= 2 ? row(tr('Нет записи', 'Yozuv yo‘q'), `<span class="late">${dur(day.movingMin.noData)}</span><div class="mute">${tr('на линии, но точек не было: нет связи или приложение закрыто', 'liniyada, lekin nuqtalar kelmagan: aloqa yo‘q yoki ilova yopiq')}</div>`) : ''}
        <div class="tsep"></div>
        ${share}
        ${row(`<b>${tr('С заказом', 'Buyurtma bilan')}</b>`, `<b>${dur(withOrder)}</b> · ${km(Math.round((day.distanceKm.withClient + day.distanceKm.toClient) * 10) / 10)}`)}
        ${row(`<i class="dot" style="background:${T_COLOR.with_client}"></i>${tr('вёз клиента', 'mijozni olib ketgan')}`, `${dur(day.timeMin.withClient)} · ${km(day.distanceKm.withClient)}`, 'sub')}
        ${row(`<i class="dot" style="background:${T_COLOR.to_client}"></i>${tr('ехал к клиенту', 'mijozga ketgan')}`, `${dur(day.timeMin.toClient)} · ${km(day.distanceKm.toClient)}`, 'sub')}
        ${row(`<i class="dot" style="background:${T_COLOR.waiting}"></i>${tr('ждал клиента', 'mijozni kutgan')}`, dur(day.timeMin.waiting), 'sub')}
        ${row(`<b><i class="dot" style="background:${T_COLOR.free}"></i>${tr('Без заказа', 'Buyurtmasiz')}</b>`, `<b>${dur(day.timeMin.free)}</b> · ${km(day.distanceKm.free)}`)}
        ${row(tr('Всего пробег', 'Jami yurgan'), `<b>${km(day.distanceKm.total)}</b>`)}
        <div class="tsep"></div>
        ${row(tr('Скорость', 'Tezlik'), `${tr('макс.', 'eng yuqori')} ${Math.round(day.speedKmh.max)} · ${tr('средняя в движении', 'harakatdagi o‘rtacha')} ${Math.round(day.speedKmh.avgMoving)} ${tr('км/ч', 'km/soat')}${day.speedKmh.over90Points ? ` · <span class="late">${tr('быстрее 90: ', '90 dan tez: ')}${day.speedKmh.over90Points}</span>` : ''}`)}
        ${row(tr('Заказы', 'Buyurtmalar'), `${tr('выполнено', 'bajarildi')} <b>${o.done}</b> · ${tr('предложено', 'taklif')} ${o.offered} · ${tr('принял', 'qabul')} ${o.accepted} · ${tr('отказ', 'rad')} ${o.refused} · ${tr('пропустил', 'o‘tkazib yubordi')} ${o.missed}${o.noShow ? ` · ${tr('клиент не вышел', 'mijoz chiqmadi')} ${o.noShow}` : ''}`)}
        ${row(tr('Выручка', 'Tushum'), `<b>${sum(day.money.total)}</b> · ${tr('комиссия', 'komissiya')} ${num(day.money.commission) || 0}`)}
        ${noPts ? `<div class="mute" style="margin-top:8px">${tr('Точек за это время нет: водитель не выходил на линию в Tarvuz Pro.', 'Bu vaqt uchun nuqtalar yo‘q: haydovchi Tarvuz Pro’da liniyaga chiqmagan.')}</div>` : ''}`;
      const S = STATE();
      $w('trips').innerHTML = day.trips.length ? day.trips.map((t) => `<tr data-id="${t.id}" class="s-${t.state}${t.id === focusOrder ? ' sel' : ''}"><td>${hmT(t.assignedAt || t.createdAt)}</td><td>${esc(t.pickup)}${t.destination ? ' → ' + esc(t.destination) : ''}<div class="mute">№ ${t.id} · ${esc(S[t.state] || t.state)}${t.startedAt && t.finishedAt ? ` · ${hmT(t.startedAt)}–${hmT(t.finishedAt)}` : ''}</div></td><td class="r">${t.total != null ? num(t.total) : ''}</td></tr>`).join('') : `<tr class="none"><td colspan="3">${tr('Заказов нет.', 'Buyurtmalar yo‘q.')}</td></tr>`;
    }

    async function load(keepView) {
      if (keepView && (preset === 'h12' || preset === 'h24')) setPreset(preset); // окно «последние часы» идёт за временем
      if (document.activeElement !== $w('from')) $w('from').value = toField(from);
      if (document.activeElement !== $w('to')) $w('to').value = toField(to);
      who(); if (!keepView) play(false);
      if (!driverId) { day = null; drawRoute(); paint(); return; }
      const n = ++loading; if (!keepView) { day = null; paint(); }
      let r = null;
      try { r = await api(`reports/driver-day?driverId=${driverId}&from=${encodeURIComponent(new Date(from).toISOString())}&to=${encodeURIComponent(new Date(to).toISOString())}`); } catch (e) { if (n === loading && WM.has(win.id)) $w('sum').innerHTML = `<div class="late">${esc(e.message)}</div>`; return; }
      if (n !== loading || !WM.has(win.id)) return;
      const same = keepView && day && day.route.length === r.route.length;
      day = r;
      const pos = $w('pos'); pos.min = String(day.route[0]?.t ?? 0); pos.max = String(day.route[day.route.length - 1]?.t ?? 0);
      if (!same) {
        drawRoute(); strip();
        const part = focusOrder ? day.route.filter((x) => x.orderId === focusOrder) : [];
        if (keepView) at(idx);
        else if (part.length) { fit(part.map((x) => [x.lat, x.lon])); at(day.route.indexOf(part[0])); } // пришли из окна заказа: сразу его участок
        else { fit(day.route.map((x) => [x.lat, x.lon])); at(0); }
      }
      paint();
    }

    $w('who').addEventListener('change', (e) => { driverId = Number(e.target.value) || null; focusOrder = null; load(); });
    const custom = () => {
      const a = new Date($w('from').value).getTime(), b = new Date($w('to').value).getTime();
      if (!Number.isFinite(a) || !Number.isFinite(b)) return;
      if (b <= a) return void toast(tr('Конец отрезка должен быть позже начала', 'Oraliq oxiri boshidan keyin bo‘lishi kerak'), true);
      if (b - a > 3 * 86400e3) return void toast(tr('Отрезок не длиннее трёх суток', 'Oraliq uch sutkadan oshmasin'), true);
      preset = 'custom'; from = a; to = b; focusOrder = null; load();
    };
    $w('from').addEventListener('change', custom); $w('to').addEventListener('change', custom);
    win.body.querySelectorAll('[data-pre]').forEach((b) => b.addEventListener('click', () => { setPreset(b.dataset.pre); focusOrder = null; load(); }));
    const move = (dir) => { const len = to - from; preset = 'custom'; from += dir * len; to += dir * len; focusOrder = null; load(); };
    $w('prev').addEventListener('click', () => move(-1));
    $w('next').addEventListener('click', () => move(1));
    $w('pos').addEventListener('input', (e) => { play(false); at(nearest(Number(e.target.value))); });
    $w('play').addEventListener('click', () => play(!playing));
    $w('rate').addEventListener('change', (e) => { rate = Number(e.target.value) || 5; });
    $w('trips').addEventListener('click', (e) => {
      const tr0 = e.target.closest('tr[data-id]'); if (!tr0) return;
      const id = Number(tr0.dataset.id); focusOrder = focusOrder === id ? null : id;
      drawRoute(); paint();
      const part = (day?.route || []).filter((x) => x.orderId === id);
      if (focusOrder && part.length) { fit(part.map((x) => [x.lat, x.lon])); at(day.route.indexOf(part[0])); } else at(idx);
    });
    $w('trips').addEventListener('dblclick', (e) => { const tr0 = e.target.closest('tr[data-id]'); if (tr0) openWin('order', { id: Number(tr0.dataset.id) }); });

    applyLang(); load();
    return {
      // пока отрезок доходит до «сейчас», запись дополняется сама (раз в 15 секунд), если проигрывание не идёт
      render: (() => { let last = Date.now(); return () => { who(); if (to >= Date.now() - 60e3 && driverId && !playing && Date.now() - last > 15000) { last = Date.now(); load(true); } }; })(),
      lang: () => { strip(); paint(); at(idx); },
      resize: () => map?.invalidateSize(),
      close: () => { clearInterval(playing); map?.remove(); },
      select: (what, id) => { if (what === 'driver' && id && !driverId) { driverId = id; load(); } },
      show: (q) => { if (q.driverId) driverId = Number(q.driverId); want(q); focusOrder = Number(q.orderId) || null; load(); },
    };
  },
};
