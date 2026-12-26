// Окно «Текущие/Предварительные заказы»: три вкладки (текущие, предварительные, недавно выполненные), поиск,
// таблица с цветом строки по состоянию заказа, внизу группы экипажей. Двойной щелчок или Enter открывает заказ.
WIN.orders = {
  title: () => tr('Текущие/Предварительные заказы', 'Joriy/Oldindan buyurtmalar'),
  geo: { x: 0, y: 0, w: 0.58, h: 1 },
  build(win) {
    let tab = 'live', group = 0, text = '', sort = { key: 'id', dir: -1 }, sel = selOrder, shown = [];
    win.body.innerHTML = `
      <div class="wtabs2" data-r="tabs">
        <button data-tab="live" class="on"><span data-uz="1: Joriy">1: Текущие</span> <b data-n="live">0</b></button>
        <button data-tab="pre"><span data-uz="2: Oldindan">2: Предварительные</span> <b data-n="pre">0</b></button>
        <button data-tab="done"><span data-uz="3: Yaqinda bajarilgan">3: Недавно выполненные</span> <b data-n="done">0</b></button>
        <button data-tab="bad"><span data-uz="4: Muammoli">4: Проблемные</span> <b data-n="bad">0</b></button>
      </div>
      <div class="wtool">
        <button data-do="new" title="Insert"><i>＋</i><span data-uz="Yangi buyurtma">Новый заказ</span></button>
        <button data-do="open" title="Enter"><span data-uz="Ochish">Открыть</span></button>
        <button data-do="map"><span data-uz="Xaritada">На карте</span></button>
        <button data-do="repeat"><span data-uz="Takrorlash">Повторить</span></button>
        <input data-r="q" placeholder="ИД, телефон, адрес, позывной" data-uz-ph="ID, telefon, manzil, chaqiruv belgisi" autocomplete="off">
      </div>
      <div class="wgrid" tabindex="0" data-r="grid"><table class="g"><thead></thead><tbody></tbody></table></div>
      <div class="wgroups" data-r="groups"></div>
      <div class="wstatus"><span data-r="count"></span><span data-r="sort"></span></div>`;
    const $w = (r) => win.body.querySelector(`[data-r="${r}"]`);
    const grid = $w('grid'), thead = grid.querySelector('thead'), tbody = grid.querySelector('tbody');

    const phone = (o) => o.client.phone || (o.source === 'street' ? tr('с бордюра', 'yo‘ldan') : '');
    /** Сколько заказ в нынешнем состоянии, а для предварительного — сколько до подачи. */
    const clock = (o) => {
      if (o.state === 'preliminary' && o.pickupAt) { const left = new Date(o.pickupAt) - Date.now(); return { text: LANG === 'uz' ? span(left) + ' dan keyin' : 'через ' + span(left), late: left < 15 * 60e3 }; }
      if (FIN.includes(o.state)) return { text: o.finishedAt ? hm(o.finishedAt) : '', late: false };
      const from = o.state === 'in_trip' || o.state === 'payment' ? o.startedAt : o.state === 'arrived' ? o.arrivedAt : o.state === 'assigned' ? o.assignedAt : o.createdAt;
      const ms = Date.now() - new Date(from || o.createdAt);
      return { text: span(ms), late: (o.state === 'searching' || o.state === 'new') && ms > 180e3 };
    };
    const COLS = () => {
      const S = STATE();
      const base = {
        id: { t: tr('ИД', 'ID'), w: 62, v: (o) => o.id, h: (o) => `<b>${o.id}</b>` },
        callsign: { t: tr('Позывной', 'Belgi'), w: 74, v: (o) => o.driver?.callsign || '', h: (o) => esc(o.driver?.callsign || '') },
        state: { t: tr('Состояние', 'Holati'), w: 128, v: (o) => S[o.state] || o.state, h: (o) => `<span class="st">${esc(S[o.state] || o.state)}</span>${o.needsReview ? ` <span class="flag" title="${esc((o.reviewReasons || []).join(', '))}">!</span>` : ''}` },
        phone: { t: tr('Телефон', 'Telefon'), w: 118, v: phone, h: (o) => esc(phone(o)) },
        contact: { t: tr('Звонить на', 'Qo‘ng‘iroq'), w: 112, v: (o) => o.contactPhone || '', h: (o) => esc(o.contactPhone || '') },
        from: { t: tr('Адрес подачи', 'Olib ketish manzili'), w: 210, v: (o) => o.pickup.text, h: (o) => esc(o.pickup.text) },
        to: { t: tr('Адрес назначения', 'Boradigan manzil'), w: 190, v: (o) => o.destination?.text || '', h: (o) => esc(o.destination?.text || '') },
        at: { t: tr('Дата и время подачи', 'Berish vaqti'), w: 112, v: (o) => new Date(o.pickupAt || o.createdAt).getTime(), h: (o) => dm(o.pickupAt || o.createdAt) },
        clock: { t: tab === 'pre' ? tr('До подачи', 'Berishgacha') : tab === 'done' ? tr('Завершён', 'Tugadi') : tr('В состоянии', 'Holatda'), w: 84, v: (o) => (tab === 'done' ? new Date(o.finishedAt || 0).getTime() : 0), h: (o) => { const c = clock(o); return `<span data-clock="${o.id}" class="${c.late ? 'late' : ''}">${esc(c.text)}</span>`; } },
        made: { t: tr('Создан', 'Yaratildi'), w: 58, v: (o) => new Date(o.createdAt).getTime(), h: (o) => hm(o.createdAt) },
        driver: { t: tr('Водитель', 'Haydovchi'), w: 150, v: (o) => o.driver?.name || '', h: (o) => esc(o.driver ? o.driver.name + (o.driver.car ? ' · ' + o.driver.car : '') : '') },
        note: { t: tr('Комментарий', 'Izoh'), w: 150, v: (o) => o.comment || '', h: (o) => esc(o.comment || '') },
        grp: { t: tr('Группа', 'Guruh'), w: 90, v: (o) => groupName(o.groupId), h: (o) => esc(groupName(o.groupId)) },
        sum: { t: tr('Сумма', 'Summa'), w: 84, r: true, v: (o) => o.total ?? o.estimate ?? 0, h: (o) => (o.total != null ? num(o.total) : o.estimate != null ? '≈ ' + num(o.estimate) : '') },
        why: { t: tr('Причина', 'Sabab'), w: 150, v: (o) => o.cancelReason || '', h: (o) => esc(o.cancelReason || (o.reviewReasons || []).join(', ')) },
      };
      const order = { live: ['id', 'callsign', 'state', 'phone', 'contact', 'from', 'to', 'at', 'clock', 'made', 'driver', 'note', 'grp', 'sum'], pre: ['id', 'state', 'phone', 'contact', 'from', 'to', 'at', 'clock', 'made', 'note', 'grp', 'sum'], done: ['state', 'phone', 'from', 'to', 'callsign', 'made', 'at', 'clock', 'driver', 'sum', 'why', 'id'], bad: ['id', 'callsign', 'state', 'phone', 'from', 'to', 'at', 'clock', 'why', 'sum'] }[tab];
      return order.map((k) => ({ k, ...base[k] }));
    };
    const lists = () => {
      const pre = orders.filter((o) => o.state === 'preliminary'), live = orders.filter((o) => !FIN.includes(o.state) && o.state !== 'preliminary'), done = orders.filter((o) => FIN.includes(o.state));
      const bad = orders.filter((o) => o.needsReview || ((o.state === 'searching' || o.state === 'new') && Date.now() - new Date(o.createdAt) > 180e3));
      return { live, pre, done, bad };
    };
    const current = () => orders.find((o) => o.id === sel) || null;

    function render() {
      const L = lists();
      for (const k of ['live', 'pre', 'done', 'bad']) win.body.querySelector(`[data-n="${k}"]`).textContent = L[k].length;
      const cols = COLS(), words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const hay = (o) => [o.id, o.client.phone, o.client.name, o.contactPhone, o.pickup.text, o.destination?.text, o.driver?.callsign, o.driver?.name, o.comment].filter(Boolean).join(' ').toLowerCase();
      let rows = L[tab].filter((o) => (!group || o.groupId === group) && (!words.length || words.every((x) => hay(o).includes(x))));
      const col = cols.find((c) => c.k === sort.key) || cols[0];
      rows = rows.slice().sort((a, b) => { const x = col.v(a), y = col.v(b); return (x > y ? 1 : x < y ? -1 : a.id - b.id) * sort.dir; });
      shown = rows;
      setHtml(thead, `<tr>${cols.map((c) => `<th data-k="${c.k}" style="width:${c.w}px" class="${c.r ? 'r' : ''}">${esc(c.t)}${sort.key === c.k ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr>`);
      const top = grid.scrollTop;
      const fresh = setHtml(tbody, rows.length
        ? rows.map((o) => `<tr data-id="${o.id}" class="s-${o.state}${o.id === sel ? ' sel' : ''}">${cols.map((c) => `<td class="${c.r ? 'r' : ''}">${c.h(o)}</td>`).join('')}</tr>`).join('')
        : `<tr class="none"><td colspan="${cols.length}">${esc(tab === 'live' ? tr('Заказов в работе нет. Новый заказ: кнопка «Новый заказ» или клавиша Insert.', 'Ishda buyurtma yo‘q. Yangi buyurtma: «Yangi buyurtma» tugmasi yoki Insert.') : tr('Пусто.', 'Bo‘sh.'))}</td></tr>`);
      if (fresh) grid.scrollTop = top; else ticks();
      setHtml($w('groups'), [{ id: 0, name: tr('Все', 'Hammasi') }, ...cat.groups].map((g) => `<button data-g="${g.id}" class="${g.id === group ? 'on' : ''}">${esc(g.name)}</button>`).join(''));
      status();
      $w('sort').textContent = tr('Сортировка: ', 'Saralash: ') + col.t + (sort.dir > 0 ? ' ▲' : ' ▼');
    }
    /** Строка выделена прямо в таблице: запомненное содержимое больше ей не равно, следующая отрисовка сверит заново. */
    const mark = (id) => { tbody.querySelectorAll('tr.sel').forEach((r) => r.classList.remove('sel')); const row = tbody.querySelector(`tr[data-id="${id}"]`); row?.classList.add('sel'); tbody.__sig = null; return row; };
    /** Внизу окна: какая по счёту строка выделена и сколько строк всего. */
    const status = () => { const pos = shown.findIndex((o) => o.id === sel); $w('count').textContent = `${pos >= 0 ? pos + 1 : 0}/${shown.length}`; };
    function pick(id, scroll) {
      sel = id;
      const row = mark(id);
      if (row && scroll) row.scrollIntoView({ block: 'nearest' });
      status();
      selectOrder(id, win.id);
    }
    const openSel = () => { const o = current(); if (o) openWin('order', { id: o.id }); };
    const setTab = (t) => { tab = t; sort = t === 'done' ? { key: 'clock', dir: -1 } : t === 'pre' ? { key: 'at', dir: 1 } : { key: 'id', dir: -1 }; win.body.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === t)); render(); };

    win.body.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
    thead.addEventListener('click', (e) => { const th = e.target.closest('th[data-k]'); if (th) { sort = { key: th.dataset.k, dir: sort.key === th.dataset.k ? -sort.dir : 1 }; render(); } });
    $w('groups').addEventListener('click', (e) => { const b = e.target.closest('button[data-g]'); if (b) { group = Number(b.dataset.g); render(); } });
    $w('q').addEventListener('input', (e) => { text = e.target.value; render(); });
    tbody.addEventListener('click', (e) => { const r = e.target.closest('tr[data-id]'); if (r) pick(Number(r.dataset.id)); });
    tbody.addEventListener('dblclick', (e) => { const r = e.target.closest('tr[data-id]'); if (r) { pick(Number(r.dataset.id)); openSel(); } });
    win.body.querySelectorAll('[data-do]').forEach((b) => b.addEventListener('click', () => {
      const o = current(), a = b.dataset.do;
      if (a === 'new') return void openWin('order');
      if (!o) return void toast(tr('Выберите заказ в таблице', 'Jadvaldan buyurtmani tanlang'), true);
      if (a === 'open') openSel();
      else if (a === 'map') { openWin('map'); selectOrder(o.id, null, true); }
      else if (a === 'repeat') openWin('order', { repeat: o });
    }));
    // раз в секунду идут только часы в строках: вся таблица перерисовывается с новыми данными
    function ticks() { for (const el of tbody.querySelectorAll('[data-clock]')) { const o = orders.find((x) => x.id === Number(el.dataset.clock)); if (o) { const c = clock(o); el.textContent = c.text; el.classList.toggle('late', c.late); } } }
    const tick = setInterval(ticks, 1000);

    render(); applyLang();
    return {
      render,
      close: () => clearInterval(tick),
      focus: () => grid.focus({ preventScroll: true }),
      select: (what, id) => { if (what === 'order' && id !== sel) { sel = id; mark(id)?.scrollIntoView({ block: 'nearest' }); status(); } },
      showTab: setTab,
      key(e) {
        if (e.target.tagName === 'INPUT' && e.key !== 'Escape') return;
        const i = shown.findIndex((o) => o.id === sel);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = shown[Math.min(Math.max((i < 0 ? -1 : i) + (e.key === 'ArrowDown' ? 1 : -1), 0), shown.length - 1)]; if (n) pick(n.id, true); }
        else if (e.key === 'Enter') { e.preventDefault(); openSel(); }
        else if (e.key === 'Escape' && e.target.tagName === 'INPUT') { e.target.value = ''; text = ''; render(); grid.focus(); }
        else if (e.altKey && ['1', '2', '3', '4'].includes(e.key)) { e.preventDefault(); setTab(['live', 'pre', 'done', 'bad'][Number(e.key) - 1]); }
      },
    };
  },
};
