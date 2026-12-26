// Окна операторской. Как в привычной диспетчерской программе: у каждого дела своё окно, окна можно двигать,
// менять размер, разворачивать, сворачивать и выносить из программы на второй монитор.
// Место и размер окон запоминаются на этом компьютере.
const WIN = {}; // виды окон: WIN.orders, WIN.order, WIN.map, WIN.crews, WIN.track (файлы w-*.js)

const WM = (() => {
  const wins = new Map(); // id окна -> окно
  const KEY = 'op.wins.v2';
  const MIN_W = 340, MIN_H = 200;
  let z = 10, active = null, desk = null, strip = null, onChange = () => {};

  const stored = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { return {}; } };
  const remember = () => {
    const all = stored();
    for (const w of wins.values()) if (w.keep) all[w.kind] = { x: w.fx, y: w.fy, w: w.fw, h: w.fh, max: w.max, open: true };
    try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* хранилище недоступно: окна просто не запомнятся */ }
  };
  const forget = (kind) => { const all = stored(); if (all[kind]) { all[kind].open = false; try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* то же */ } } };
  /** Какие окна были открыты в прошлый раз (виды). */
  const lastOpen = () => Object.entries(stored()).filter(([, v]) => v && v.open).map(([k]) => k);

  const size = () => ({ W: Math.max(desk.clientWidth, 1), H: Math.max(desk.clientHeight, 1) });
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

  /** Место окна хранится долями рабочей области: при другом размере экрана окна остаются на своих местах. */
  function place(w) {
    const { W, H } = size();
    if (w.max) { w.el.classList.add('max'); Object.assign(w.el.style, { left: '0', top: '0', width: '100%', height: '100%' }); return; }
    w.el.classList.remove('max');
    const pw = clamp(Math.round(w.fw * W), Math.min(MIN_W, W), W), ph = clamp(Math.round(w.fh * H), Math.min(MIN_H, H), H);
    const px = clamp(Math.round(w.fx * W), 0, W - pw), py = clamp(Math.round(w.fy * H), 0, H - ph);
    Object.assign(w.el.style, { left: px + 'px', top: py + 'px', width: pw + 'px', height: ph + 'px' });
  }
  const resized = (w) => { try { w.api?.resize?.(); } catch { /* окно без карты */ } };

  function tabs() {
    if (!strip) return;
    strip.innerHTML = [...wins.values()].map((w) => `<button data-w="${esc(w.id)}" class="${w === active && !w.min ? 'on' : ''}${w.min ? ' min' : ''}" title="${esc(w.title)}">${esc(w.title)}</button>`).join('');
    strip.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { const w = wins.get(b.dataset.w); if (!w) return; if (w === active && !w.min) minimize(w); else focus(w.id); }));
  }

  function focus(id) {
    const w = wins.get(id); if (!w) return null;
    if (w.min) { w.min = false; w.el.style.display = ''; resized(w); }
    w.el.style.zIndex = String(++z);
    if (active !== w) { active?.el.classList.remove('act'); active = w; w.el.classList.add('act'); try { w.api?.focus?.(); } catch { /* нечего фокусировать */ } }
    tabs(); onChange();
    return w;
  }
  function minimize(w) {
    w.min = true; w.el.style.display = 'none';
    if (active === w) { active = null; const next = [...wins.values()].filter((x) => !x.min).sort((a, b) => Number(b.el.style.zIndex) - Number(a.el.style.zIndex))[0]; if (next) return void focus(next.id); }
    tabs(); onChange();
  }
  function toggleMax(w) { w.max = !w.max; place(w); resized(w); if (w.keep) remember(); tabs(); }
  /** silent: не спрашивать окно, можно ли закрыть. stay: окно закрывается вместе с программой и откроется в следующий раз. */
  function close(id, silent, stay) {
    const w = wins.get(id); if (!w) return;
    if (!silent && w.api?.canClose && w.api.canClose() === false) return;
    try { w.api?.close?.(); } catch { /* окно закрывается в любом случае */ }
    w.el.remove(); wins.delete(id);
    if (w.keep && !stay) forget(w.kind);
    if (active === w) { active = null; const next = [...wins.values()].filter((x) => !x.min).sort((a, b) => Number(b.el.style.zIndex) - Number(a.el.style.zIndex))[0]; if (next) focus(next.id); }
    tabs(); onChange();
  }
  function setTitle(id, title) { const w = wins.get(id); if (!w) return; w.title = title; w.el.querySelector('.wtt').textContent = title; tabs(); }

  /** Перетаскивание и изменение размера мышью. dir: '' — двигать, иначе стороны (n, s, e, w и их сочетания). */
  function drag(w, e, dir) {
    if (e.button !== 0 || w.max || w.solo) return;
    e.preventDefault();
    const { W, H } = size();
    const r = { x: w.el.offsetLeft, y: w.el.offsetTop, w: w.el.offsetWidth, h: w.el.offsetHeight };
    const sx = e.clientX, sy = e.clientY;
    document.body.classList.add('dragging');
    const move = (m) => {
      const dx = m.clientX - sx, dy = m.clientY - sy;
      let { x, y, w: ww, h: hh } = r;
      if (!dir) { x = clamp(r.x + dx, 0, W - ww); y = clamp(r.y + dy, 0, H - 28); }
      else {
        if (dir.includes('e')) ww = clamp(r.w + dx, MIN_W, W - r.x);
        if (dir.includes('s')) hh = clamp(r.h + dy, MIN_H, H - r.y);
        if (dir.includes('w')) { const nx = clamp(r.x + dx, 0, r.x + r.w - MIN_W); ww = r.w + (r.x - nx); x = nx; }
        if (dir.includes('n')) { const ny = clamp(r.y + dy, 0, r.y + r.h - MIN_H); hh = r.h + (r.y - ny); y = ny; }
      }
      Object.assign(w.el.style, { left: x + 'px', top: y + 'px', width: ww + 'px', height: hh + 'px' });
      if (dir) resized(w);
    };
    const up = () => {
      document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
      document.body.classList.remove('dragging');
      w.fx = w.el.offsetLeft / W; w.fy = w.el.offsetTop / H; w.fw = w.el.offsetWidth / W; w.fh = w.el.offsetHeight / H;
      resized(w); if (w.keep) remember();
    };
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  }

  /**
   * Открыть окно. o: { id, kind, title, geo: {x, y, w, h} долями области, keep: запоминать место по виду окна,
   * solo: окно одно на всю страницу (вынесено из программы), pop: () => адрес для выноса, build(win) -> api }.
   * api окна: render() — пришли новые данные; resize(); focus(); close(); canClose() -> false, чтобы не закрывать.
   */
  function open(o) {
    const had = wins.get(o.id);
    if (had) return focus(o.id);
    const el = document.createElement('div');
    el.className = 'win' + (o.solo ? ' solo' : '');
    el.dataset.kind = o.kind;
    el.innerHTML = `<div class="wt"><span class="wtt"></span><span class="wb">${o.pop && !o.solo ? `<button data-a="pop" title="${esc(tr('В отдельное окно (на второй монитор)', 'Alohida oynaga (ikkinchi monitorga)'))}">⧉</button>` : ''}${o.solo ? '' : `<button data-a="min" title="${esc(tr('Свернуть', 'Yig‘ish'))}">—</button><button data-a="max" title="${esc(tr('Развернуть', 'Yoyish'))}">▢</button><button data-a="x" title="${esc(tr('Закрыть', 'Yopish'))}">✕</button>`}</span></div><div class="wbody"></div>${o.solo ? '' : ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map((d) => `<i class="rs ${d}" data-d="${d}"></i>`).join('')}`;
    const mem = o.keep ? stored()[o.kind] : null;
    const g = mem && mem.w > 0 ? mem : { ...o.geo, max: !!o.max };
    const w = { id: o.id, kind: o.kind, title: o.title, el, body: el.querySelector('.wbody'), keep: !!o.keep, solo: !!o.solo, pop: o.pop, fx: g.x ?? 0.1, fy: g.y ?? 0.1, fw: g.w ?? 0.5, fh: g.h ?? 0.6, max: !!o.solo || !!g.max, min: false, api: null };
    el.querySelector('.wtt').textContent = o.title;
    desk.appendChild(el); wins.set(o.id, w); place(w);
    el.addEventListener('mousedown', () => { if (active !== w) focus(w.id); }, true);
    const bar = el.querySelector('.wt');
    bar.addEventListener('mousedown', (e) => { if (!e.target.closest('button')) drag(w, e, ''); });
    bar.addEventListener('dblclick', (e) => { if (!e.target.closest('button') && !w.solo) toggleMax(w); });
    el.querySelectorAll('.rs').forEach((h) => h.addEventListener('mousedown', (e) => drag(w, e, h.dataset.d)));
    el.querySelectorAll('.wb button').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.a;
      if (a === 'x') close(w.id); else if (a === 'min') minimize(w); else if (a === 'max') toggleMax(w);
      else if (a === 'pop') { const url = w.pop?.(); if (url && popup(url, w.kind)) close(w.id, true); }
    }));
    try { w.api = o.build(w) || {}; } catch (err) { w.body.innerHTML = `<div class="mute" style="padding:14px">${esc(tr('Окно не открылось: ', 'Oyna ochilmadi: ') + (err?.message || err))}</div>`; w.api = {}; }
    focus(w.id); if (w.keep) remember();
    return w;
  }

  /** Отдельное окно программы (или браузера): та же операторская, но с одним окном на весь экран. */
  function popup(url, name) {
    const wdt = Math.min(1200, screen.availWidth || 1200), hgt = Math.min(800, screen.availHeight || 800);
    const p = window.open(url, 'tarvuz-' + name + '-' + Date.now(), `popup=yes,width=${wdt},height=${hgt},left=${(screen.availLeft || 0) + 60},top=${(screen.availTop || 0) + 40}`);
    if (!p) { toast(tr('Браузер не дал открыть окно: разрешите всплывающие окна для этого сайта', 'Brauzer oynani ochmadi: bu sayt uchun qalqib chiquvchi oynalarga ruxsat bering'), true); return false; }
    return true;
  }

  /** Расставить окна: 'tile' — рядом, чтобы все были видны; 'cascade' — стопкой со сдвигом. */
  function arrange(how) {
    const list = [...wins.values()].filter((w) => !w.min && !w.solo);
    if (!list.length) return;
    if (how === 'cascade') list.forEach((w, i) => { w.max = false; w.fx = 0.03 * i; w.fy = 0.04 * i; w.fw = 0.62; w.fh = 0.7; place(w); resized(w); w.el.style.zIndex = String(++z); });
    else {
      // заказы слева на всю высоту, остальные делят правую часть
      const main = list.find((w) => w.kind === 'orders') || list[0], rest = list.filter((w) => w !== main);
      main.max = false; Object.assign(main, rest.length ? { fx: 0, fy: 0, fw: 0.58, fh: 1 } : { fx: 0, fy: 0, fw: 1, fh: 1 }); place(main); resized(main);
      rest.forEach((w, i) => { w.max = false; Object.assign(w, { fx: 0.58, fy: i / rest.length, fw: 0.42, fh: 1 / rest.length }); place(w); resized(w); });
    }
    remember(); tabs();
  }

  function init(deskEl, stripEl, changed) {
    desk = deskEl; strip = stripEl; onChange = changed || onChange;
    window.addEventListener('resize', () => { for (const w of wins.values()) { place(w); resized(w); } });
  }
  const each = (fn) => { for (const w of wins.values()) { try { fn(w); } catch (err) { console.error('окно ' + w.id, err); } } };
  const closeAll = () => { for (const id of [...wins.keys()]) close(id, true, true); };

  return { init, open, close, focus, setTitle, arrange, each, closeAll, lastOpen, popup, get: (id) => wins.get(id), has: (id) => wins.has(id), active: () => active, list: () => [...wins.values()] };
})();
