// Окно «Экипажи»: все водители службы таблицей — кто чем занят, сколько времени, какой заказ, связь, баланс.
// Двойной щелчок показывает экипаж на карте.
WIN.crews = {
  title: () => tr('Экипажи', 'Ekipajlar'),
  geo: { x: 0.2, y: 0.12, w: 0.62, h: 0.7 },
  build(win) {
    let onlyOnline = true, group = 0, text = '', sort = { key: 'callsign', dir: 1 }, sel = selDriver, shown = [];
    win.body.innerHTML = `
      <div class="wtool">
        <label class="inl ck"><input type="checkbox" data-r="online" checked><span data-uz="Faqat liniyadagilar">Только на линии</span></label>
        <button data-do="map"><span data-uz="Xaritada">На карте</span></button>
        <button data-do="track"><span data-uz="Treking">Трекинг</span></button>
        <button data-do="order"><span data-uz="Buyurtmasi">Его заказ</span></button>
        <input data-r="q" placeholder="Позывной, водитель, машина, телефон" data-uz-ph="Belgi, haydovchi, mashina, telefon" autocomplete="off">
      </div>
      <div class="wgrid" tabindex="0" data-r="grid"><table class="g"><thead></thead><tbody></tbody></table></div>
      <div class="wgroups" data-r="groups"></div>
      <div class="wstatus"><span data-r="count"></span><span data-r="sum"></span></div>`;
    const $w = (r) => win.body.querySelector(`[data-r="${r}"]`);
    const grid = $w('grid'), thead = grid.querySelector('thead'), tbody = grid.querySelector('tbody');
    const RANK = { with_client: 0, waiting: 1, to_client: 2, offered: 3, free: 4, break: 5, offline: 6 };
    const COLS = () => {
      const M = MODES();
      return [
        { k: 'callsign', t: tr('Позывной', 'Belgi'), w: 76, v: (d) => d.callsign || '', h: (d) => `<b>${esc(d.callsign || '—')}</b>`, num: true },
        { k: 'mode', t: tr('Состояние', 'Holati'), w: 140, v: (d) => RANK[d.mode] ?? 9, h: (d) => `<i class="dot" style="background:${MODE_COLOR[d.mode]}"></i>${esc(modeText(d))}` },
        { k: 'since', t: tr('Время', 'Vaqt'), w: 72, v: (d) => (d.since ? -new Date(d.since).getTime() : 0), h: (d) => `<span data-since="${d.id}">${d.since && d.mode !== 'offline' ? span(Date.now() - new Date(d.since)) : ''}</span>` },
        { k: 'order', t: tr('Заказ', 'Buyurtma'), w: 88, v: (d) => d.orderId || 0, h: (d) => (d.orderId ? '№ ' + d.orderId + (d.nextOrderId ? ` <span class="mute" title="${tr('Следующий заказ', 'Keyingi buyurtma')}">→ ${d.nextOrderId}</span>` : '') : '') },
        { k: 'name', t: tr('Водитель', 'Haydovchi'), w: 170, v: (d) => d.name, h: (d) => esc(d.name) },
        { k: 'car', t: tr('Автомобиль', 'Avtomobil'), w: 150, v: (d) => d.car || '', h: (d) => esc([d.car, d.carColor].filter(Boolean).join(' · ')) },
        { k: 'plate', t: tr('Гос. номер', 'Davlat raqami'), w: 92, v: (d) => d.carPlate || '', h: (d) => esc(d.carPlate || '') },
        { k: 'grp', t: tr('Группа', 'Guruh'), w: 92, v: (d) => groupName(d.groupId), h: (d) => esc(groupName(d.groupId)) },
        { k: 'bal', t: tr('Баланс', 'Balans'), w: 84, r: true, v: (d) => d.balance, h: (d) => `<span class="${d.balance < 0 ? 'late' : ''}">${num(d.balance) || 0}</span>` },
        { k: 'phone', t: tr('Телефон', 'Telefon'), w: 118, v: (d) => d.phone || '', h: (d) => esc(d.phone || '') },
        { k: 'speed', t: tr('Скорость', 'Tezlik'), w: 70, r: true, v: (d) => d.speedKmh ?? -1, h: (d) => (d.speedKmh != null && d.mode !== 'offline' ? Math.round(d.speedKmh) : '') },
        { k: 'seen', t: tr('Связь', 'Aloqa'), w: 90, v: (d) => (d.seenAt ? -new Date(d.seenAt).getTime() : 0), h: (d) => (d.seenAt ? (d.mode === 'offline' ? dm(d.seenAt) : `<span data-seen="${d.id}">${span(Date.now() - new Date(d.seenAt))}</span>`) : `<span class="mute">${tr('не было', 'bo‘lmagan')}</span>`) },
      ];
    };
    const current = () => drivers.find((d) => d.id === sel) || null;

    function render() {
      const cols = COLS(), words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const hay = (d) => [d.callsign, d.name, d.car, d.carPlate, d.phone].filter(Boolean).join(' ').toLowerCase();
      let rows = drivers.filter((d) => (!onlyOnline || d.mode !== 'offline') && (!group || d.groupId === group) && (!words.length || words.every((x) => hay(d).includes(x))));
      const col = cols.find((c) => c.k === sort.key) || cols[0];
      const cmp = (x, y) => (col.num || typeof x === 'string' ? String(x).localeCompare(String(y), 'ru', { numeric: true }) : x > y ? 1 : x < y ? -1 : 0);
      rows = rows.slice().sort((a, b) => (cmp(col.v(a), col.v(b)) || a.id - b.id) * sort.dir);
      shown = rows;
      setHtml(thead, `<tr>${cols.map((c) => `<th data-k="${c.k}" style="width:${c.w}px" class="${c.r ? 'r' : ''}">${esc(c.t)}${sort.key === c.k ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr>`);
      const top = grid.scrollTop;
      const fresh = setHtml(tbody, rows.length
        ? rows.map((d) => `<tr data-id="${d.id}" class="m-${d.mode}${d.id === sel ? ' sel' : ''}">${cols.map((c) => `<td class="${c.r ? 'r' : ''}">${c.h(d)}</td>`).join('')}</tr>`).join('')
        : `<tr class="none"><td colspan="${cols.length}">${esc(onlyOnline ? tr('На линии никого нет.', 'Liniyada hech kim yo‘q.') : tr('Водителей нет.', 'Haydovchilar yo‘q.'))}</td></tr>`);
      if (fresh) grid.scrollTop = top; else ticks();
      setHtml($w('groups'), [{ id: 0, name: tr('Все', 'Hammasi') }, ...cat.groups].map((g) => `<button data-g="${g.id}" class="${g.id === group ? 'on' : ''}">${esc(g.name)}</button>`).join(''));
      const all = drivers.filter((d) => !group || d.groupId === group), M = MODES(), n = (m) => all.filter((d) => d.mode === m).length;
      status();
      $w('sum').textContent = ['free', 'offered', 'to_client', 'waiting', 'with_client', 'break', 'offline'].filter((m) => n(m) || m === 'free').map((m) => `${M[m]}: ${n(m)}`).join(' · ');
    }
    const mark = (id) => { tbody.querySelectorAll('tr.sel').forEach((r) => r.classList.remove('sel')); const row = tbody.querySelector(`tr[data-id="${id}"]`); row?.classList.add('sel'); tbody.__sig = null; return row; };
    const status = () => { $w('count').textContent = `${shown.findIndex((d) => d.id === sel) + 1}/${shown.length}`; };
    function pick(id, scroll) {
      sel = id;
      const row = mark(id);
      if (row && scroll) row.scrollIntoView({ block: 'nearest' });
      status();
      selectDriver(id, win.id);
    }
    const onMap = () => { const d = current(); if (!d) return; if (d.lat == null) return void toast(tr('У этого экипажа ещё нет координат', 'Bu ekipajning koordinatasi yo‘q'), true); openWin('map'); selectDriver(d.id, null, true); };

    $w('online').addEventListener('change', (e) => { onlyOnline = e.target.checked; render(); });
    thead.addEventListener('click', (e) => { const th = e.target.closest('th[data-k]'); if (th) { sort = { key: th.dataset.k, dir: sort.key === th.dataset.k ? -sort.dir : 1 }; render(); } });
    $w('groups').addEventListener('click', (e) => { const b = e.target.closest('button[data-g]'); if (b) { group = Number(b.dataset.g); render(); } });
    $w('q').addEventListener('input', (e) => { text = e.target.value; render(); });
    tbody.addEventListener('click', (e) => { const r = e.target.closest('tr[data-id]'); if (r) pick(Number(r.dataset.id)); });
    tbody.addEventListener('dblclick', (e) => { const r = e.target.closest('tr[data-id]'); if (r) { pick(Number(r.dataset.id)); onMap(); } });
    win.body.querySelectorAll('[data-do]').forEach((b) => b.addEventListener('click', () => {
      const d = current(), a = b.dataset.do;
      if (!d) return void toast(tr('Выберите экипаж в таблице', 'Jadvaldan ekipajni tanlang'), true);
      if (a === 'map') onMap();
      else if (a === 'track') openWin('track', { driverId: d.id });
      else if (a === 'order') { if (d.orderId) openWin('order', { id: d.orderId }); else toast(tr('Экипаж сейчас без заказа', 'Ekipaj hozir buyurtmasiz'), true); }
    }));
    function ticks() {
      for (const el of tbody.querySelectorAll('[data-since]')) { const d = drivers.find((x) => x.id === Number(el.dataset.since)); if (d?.since && d.mode !== 'offline') el.textContent = span(Date.now() - new Date(d.since)); }
      for (const el of tbody.querySelectorAll('[data-seen]')) { const d = drivers.find((x) => x.id === Number(el.dataset.seen)); if (d?.seenAt) el.textContent = span(Date.now() - new Date(d.seenAt)); }
    }
    const tick = setInterval(ticks, 1000);

    render(); applyLang();
    return {
      render,
      close: () => clearInterval(tick),
      focus: () => grid.focus({ preventScroll: true }),
      select: (what, id) => { if (what === 'driver' && id !== sel) { sel = id; mark(id)?.scrollIntoView({ block: 'nearest' }); status(); } },
      key(e) {
        if (e.target.tagName === 'INPUT') return;
        const i = shown.findIndex((d) => d.id === sel);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = shown[Math.min(Math.max((i < 0 ? -1 : i) + (e.key === 'ArrowDown' ? 1 : -1), 0), shown.length - 1)]; if (n) pick(n.id, true); }
        else if (e.key === 'Enter') { e.preventDefault(); onMap(); }
      },
    };
  },
};
