// Окно «Положение экипажей»: карта, на которой каждый экипаж — стрелка по ходу движения с позывным.
// Цвет стрелки говорит, чем занят экипаж. Выбор позывного вверху находит экипаж на карте.
WIN.map = {
  title: () => tr('Положение экипажей', 'Ekipajlar joylashuvi'),
  geo: { x: 0.58, y: 0, w: 0.42, h: 1 },
  build(win) {
    let group = 0, sel = selDriver, follow = false, show = { free: true, busy: true, offline: false, orders: true };
    const marks = new Map(); // id водителя -> { marker, key }
    const heads = new Map(); // id водителя -> { lat, lon, deg }: куда смотрит стрелка
    win.body.innerHTML = `
      <div class="wtool">
        <label class="inl"><span data-uz="Chaqiruv belgisi:">Позывной:</span><select data-r="who"></select></label>
        <button data-r="center" title="${esc(tr('Показать экипаж на карте', 'Ekipajni xaritada ko‘rsatish'))}">◎</button>
        <label class="inl ck"><input type="checkbox" data-r="follow"><span data-uz="Kuzatish">Следить</span></label>
        <span class="sep"></span>
        <label class="inl ck"><input type="checkbox" data-s="free" checked><span data-uz="Bo‘sh">Свободные</span></label>
        <label class="inl ck"><input type="checkbox" data-s="busy" checked><span data-uz="Band">Занятые</span></label>
        <label class="inl ck"><input type="checkbox" data-s="offline"><span data-uz="Liniyada emas">Не на линии</span></label>
        <label class="inl ck"><input type="checkbox" data-s="orders" checked><span data-uz="Buyurtmalar">Заказы</span></label>
        <span class="mute" data-r="base" style="margin-left:auto"></span>
      </div>
      <div class="wmap" data-r="map"></div>
      <div class="wgroups" data-r="groups"></div>
      <div class="wstatus wrap" title="${esc(tr('Правая кнопка мыши на карте: новый заказ с этого места', 'Xaritada o‘ng tugma: shu joydan yangi buyurtma'))}"><b data-r="count"></b>${['free', 'offered', 'to_client', 'waiting', 'with_client'].map((m) => `<span class="lgi"><i class="dot" style="background:${MODE_COLOR[m]}"></i><span data-m="${m}"></span></span>`).join('')}</div>`;
    const $w = (r) => win.body.querySelector(`[data-r="${r}"]`);
    $w('map').id = 'map-' + win.id;
    const map = makeMap($w('map').id);
    const crews = map ? L.layerGroup().addTo(map) : null, extra = map ? L.layerGroup().addTo(map) : null;

    const bearing = (a, b) => { const r = Math.PI / 180, y = Math.sin((b.lon - a.lon) * r) * Math.cos(b.lat * r), x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lon - a.lon) * r); return (Math.atan2(y, x) / r + 360) % 360; };
    const icon = (d, deg) => L.divIcon({ className: '', iconSize: [64, 40], iconAnchor: [32, 12], html: `<div class="crew${d.id === sel ? ' sel' : ''}${d.mode === 'offline' ? ' off' : ''}" style="--c:${MODE_COLOR[d.mode] || '#555'}"><svg viewBox="0 0 24 24" style="transform:rotate(${Math.round(deg)}deg)"><path d="M12 1.5 20.5 22 12 17.2 3.5 22Z"/></svg><span>${esc(d.callsign || d.name)}</span></div>` });
    const visible = (d) => d.lat != null && (!group || d.groupId === group) && (d.mode === 'offline' ? show.offline : d.mode === 'free' || d.mode === 'break' ? show.free : show.busy);
    const info = (d) => {
      const o = d.orderId ? orders.find((x) => x.id === d.orderId) : null;
      return `<div class="cpop"><b>${esc(d.callsign || '')}</b> ${esc(d.name)}<div class="mute">${esc([d.car, d.carColor, d.carPlate].filter(Boolean).join(' · '))}</div>
        <div><i class="dot" style="background:${MODE_COLOR[d.mode]}"></i>${esc(MODES()[d.mode] || d.mode)}${d.since ? ' · ' + span(Date.now() - new Date(d.since)) : ''}</div>
        ${o ? `<div>${tr('Заказ № ', 'Buyurtma № ')}${o.id}: ${esc(o.pickup.text)}${o.destination ? ' → ' + esc(o.destination.text) : ''}</div>` : ''}
        <div class="mute">${d.speedKmh != null ? Math.round(d.speedKmh) + ' ' + tr('км/ч', 'km/soat') + ' · ' : ''}${tr('связь', 'aloqa')}: ${d.seenAt ? span(Date.now() - new Date(d.seenAt)) + tr(' назад', ' oldin') : '—'}${d.phone ? ' · ' + esc(d.phone) : ''}</div>
        <div class="orow">${o ? `<button class="btn sm" data-po="${o.id}">${tr('Заказ', 'Buyurtma')}</button>` : ''}<button class="btn line sm" data-pt="${d.id}">${tr('Трекинг', 'Treking')}</button></div></div>`;
    };

    function render() {
      // список позывных: только те, кого можно показать на карте
      const who = $w('who'), list = drivers.filter((d) => d.lat != null && (!group || d.groupId === group)).sort((a, b) => String(a.callsign || a.name).localeCompare(String(b.callsign || b.name), 'ru', { numeric: true }));
      const want = [`<option value="">${esc(tr('— все —', '— hammasi —'))}</option>`, ...list.map((d) => `<option value="${d.id}">${esc(d.callsign || '—')} · ${esc(d.name)}</option>`)].join('');
      if (who.dataset.html !== want && document.activeElement !== who) { who.innerHTML = want; who.dataset.html = want; }
      who.value = list.some((d) => d.id === sel) ? String(sel) : '';
      setHtml($w('groups'), [{ id: 0, name: tr('Все', 'Hammasi') }, ...cat.groups].map((g) => `<button data-g="${g.id}" class="${g.id === group ? 'on' : ''}">${esc(g.name)}</button>`).join(''));
      const on = drivers.filter((d) => d.mode !== 'offline' && (!group || d.groupId === group));
      $w('count').textContent = `${tr('На линии', 'Liniyada')}: ${on.length}`;
      const M = MODES();
      win.body.querySelectorAll('[data-m]').forEach((el) => { el.textContent = `${M[el.dataset.m]} ${on.filter((d) => d.mode === el.dataset.m).length}`; });
      if (!map) return;
      $w('base').textContent = { 'own-file': tr('Карта: своя', 'Xarita: o‘zimizniki'), 'own-server': tr('Карта: своя (сервер)', 'Xarita: o‘zimizniki (server)'), osm: tr('Карта: OpenStreetMap', 'Xarita: OpenStreetMap') }[map.baseName] || '';

      const seen = new Set();
      for (const d of drivers.filter(visible)) {
        seen.add(d.id);
        const h = heads.get(d.id);
        let deg = h?.deg ?? 0;
        if (!h) heads.set(d.id, { lat: d.lat, lon: d.lon, deg });
        else if (distM(h, d) > 8) { deg = bearing(h, d); heads.set(d.id, { lat: d.lat, lon: d.lon, deg }); }
        const key = `${d.mode}|${Math.round(deg / 10)}|${d.callsign}|${d.id === sel}`;
        let m = marks.get(d.id);
        if (!m) {
          const marker = L.marker([d.lat, d.lon], { icon: icon(d, deg), zIndexOffset: d.id === sel ? 1000 : 0 }).addTo(crews);
          marker.bindPopup(() => { const cur = drivers.find((x) => x.id === d.id); return cur ? info(cur) : ''; }, { minWidth: 220 });
          marker.on('click', () => { sel = d.id; selectDriver(d.id, win.id); render(); });
          m = { marker, key }; marks.set(d.id, m);
        } else {
          m.marker.setLatLng([d.lat, d.lon]);
          if (m.key !== key) { m.marker.setIcon(icon(d, deg)); m.marker.setZIndexOffset(d.id === sel ? 1000 : 0); m.key = key; }
          if (m.marker.isPopupOpen()) m.marker.setPopupContent(info(d));
        }
      }
      for (const [id, m] of marks) if (!seen.has(id)) { crews.removeLayer(m.marker); marks.delete(id); }

      extra.clearLayers();
      if (show.orders) orders.filter((o) => !FIN.includes(o.state) && o.pickup.lat != null && o.id !== selOrder && (!group || o.groupId === group)).forEach((o) => L.marker([o.pickup.lat, o.pickup.lon], { icon: mkIcon('ord') }).bindTooltip('№' + o.id + ' ' + o.pickup.text).on('click', () => selectOrder(o.id, null)).on('dblclick', () => openWin('order', { id: o.id })).addTo(extra));
      const o = orders.find((x) => x.id === selOrder);
      if (o?.pickup.lat != null) {
        L.marker([o.pickup.lat, o.pickup.lon], { icon: mkIcon('a') }).bindTooltip('№' + o.id + ' · A', { permanent: true, direction: 'top' }).on('dblclick', () => openWin('order', { id: o.id })).addTo(extra);
        if (o.destination?.lat != null) { L.marker([o.destination.lat, o.destination.lon], { icon: mkIcon('b') }).bindTooltip('B', { permanent: true, direction: 'top' }).addTo(extra); L.polyline([[o.pickup.lat, o.pickup.lon], [o.destination.lat, o.destination.lon]], { color: '#0F4D2E', weight: 3, dashArray: '8 6' }).addTo(extra); }
      }
      if (follow && sel) { const d = drivers.find((x) => x.id === sel); if (d?.lat != null) map.panTo([d.lat, d.lon], { animate: true }); }
    }
    const goTo = (id, open) => { const d = drivers.find((x) => x.id === id); if (!map || !d || d.lat == null) return; if (d.mode === 'offline' && !show.offline) { show.offline = true; win.body.querySelector('[data-s="offline"]').checked = true; } render(); map.setView([d.lat, d.lon], Math.max(map.getZoom(), 15)); if (open) marks.get(id)?.marker.openPopup(); };

    $w('who').addEventListener('change', (e) => { sel = Number(e.target.value) || null; selectDriver(sel, win.id); render(); if (sel) goTo(sel, true); });
    $w('center').addEventListener('click', () => { if (sel) goTo(sel, true); else toast(tr('Выберите позывной', 'Chaqiruv belgisini tanlang'), true); });
    $w('follow').addEventListener('change', (e) => { follow = e.target.checked; render(); });
    win.body.querySelectorAll('[data-s]').forEach((c) => c.addEventListener('change', () => { show[c.dataset.s] = c.checked; render(); }));
    $w('groups').addEventListener('click', (e) => { const b = e.target.closest('button[data-g]'); if (b) { group = Number(b.dataset.g); render(); } });
    // карточка экипажа на карте обновляется вместе с данными, поэтому её кнопки слушаются на самой карте
    $w('map').addEventListener('click', (e) => {
      const po = e.target.closest('[data-po]'), pt = e.target.closest('[data-pt]');
      if (po) openWin('order', { id: Number(po.dataset.po) }); else if (pt) openWin('track', { driverId: Number(pt.dataset.pt) });
    });
    if (map) map.on('contextmenu', (e) => openWin('order', { pickup: { lat: e.latlng.lat, lon: e.latlng.lng } }));
    render(); applyLang();
    return {
      render,
      resize: () => map?.invalidateSize(),
      close: () => map?.remove(),
      select(what, id, focusIt) {
        if (what === 'driver') { sel = id; render(); if (focusIt && id) goTo(id, true); }
        if (what === 'order') { render(); const o = orders.find((x) => x.id === id); if (focusIt && map && o?.pickup.lat != null) map.setView([o.pickup.lat, o.pickup.lon], Math.max(map.getZoom(), 15)); }
      },
    };
  },
};
