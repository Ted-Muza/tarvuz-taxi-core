// Навигатор Tarvuz: ведение по маршруту на своей карте (плитки и маршруты со своего сервера).
// Страница живёт внутри Tarvuz Pro. Приложение сообщает ей положение машины и маршрут, страница рисует карту,
// считает путь до манёвра и остаток пути, а обратно сообщает: что сказать голосом, что водитель ушёл с маршрута,
// что он приехал. Открытая в обычном браузере с ?demo=1, страница сама едет по образцу маршрута: так её проверяют.
(function () {
  'use strict';
  var Q = new URLSearchParams(location.search);
  var LANG = Q.get('lang') === 'uz' ? 'uz' : 'ru';
  // на каком языке говорить: решает приложение (есть ли в телефоне такой голос); none — молчать
  var VOICE = Q.get('voice') === 'uz' ? 'uz' : Q.get('voice') === 'none' ? null : 'ru';
  var DEMO = Q.get('demo') === '1';
  var store = { get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };
  var SOUND = store.get('nav.sound') !== '0';
  var hour = new Date().getHours();
  var NIGHT = store.get('nav.night') ? store.get('nav.night') === '1' : hour >= 19 || hour < 6;
  var $ = function (id) { return document.getElementById(id); };
  var T = function (ru, uz) { return LANG === 'uz' ? uz : ru; };
  var post = function (m) {
    try {
      if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(m));
      else if (DEMO) console.log('nav > ' + JSON.stringify(m));
    } catch (e) {}
  };

  // ---------- геометрия ----------
  var R = 6371000, rad = Math.PI / 180;
  function dist(a, b) {
    var dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function bearing(a, b) {
    var y = Math.sin((b[1] - a[1]) * rad) * Math.cos(b[0] * rad);
    var x = Math.cos(a[0] * rad) * Math.sin(b[0] * rad) - Math.sin(a[0] * rad) * Math.cos(b[0] * rad) * Math.cos((b[1] - a[1]) * rad);
    return (Math.atan2(y, x) / rad + 360) % 360;
  }
  /** Ближайшая к p точка отрезка a-b: доля отрезка, расстояние в метрах, сама точка. */
  function project(p, a, b) {
    var k = Math.cos(p[0] * rad);
    var ax = (a[1] - p[1]) * k, ay = a[0] - p[0], bx = (b[1] - p[1]) * k, by = b[0] - p[0];
    var dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    var t = len2 ? -(ax * dx + ay * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    var x = ax + dx * t, y = ay + dy * t;
    return { t: t, d: Math.sqrt(x * x + y * y) * rad * R, pt: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] };
  }

  // ---------- маршрут ----------
  var route = null; // {line, cum, total, steps, seconds, approx, seg}
  function setRoute(r, why) {
    if (!r || !Array.isArray(r.line) || r.line.length < 2) {
      route = null;
      drawRoute();
      paint();
      return;
    }
    var line = r.line.map(function (p) { return [Number(p[0]), Number(p[1])]; });
    var cum = [0];
    for (var i = 1; i < line.length; i++) cum[i] = cum[i - 1] + dist(line[i - 1], line[i]);
    var total = cum[cum.length - 1] || 1;
    var scale = r.meters > 0 ? total / r.meters : 1;
    var steps = (r.steps || []).map(function (s) {
      // манёвр ставится на вершину линии рядом с ожидаемым местом: так расстояние до поворота считается по той же линии, что и путь
      var want = Math.min(total, Number(s.at || 0) * scale), at = want, best = 30;
      for (var j = 0; j < line.length; j++) {
        if (cum[j] < want - 250) continue;
        if (cum[j] > want + 250) break;
        var d = dist(line[j], [s.lat, s.lon]);
        if (d < best) { best = d; at = cum[j]; }
      }
      return { at: at, turn: s.turn || 'straight', exit: s.exit, name: s.name || '', lat: s.lat, lon: s.lon, said: 0 };
    });
    if (!steps.length || steps[steps.length - 1].turn !== 'arrive') steps.push({ at: total, turn: 'arrive', name: '', lat: line[line.length - 1][0], lon: line[line.length - 1][1], said: 0 });
    var first = !route;
    route = { line: line, cum: cum, total: total, steps: steps, seconds: Number(r.seconds) || (Number(r.minutes) || 0) * 60, approx: !!r.approx, seg: 0 };
    offCount = 0;
    arrived = false;
    rerouting = false;
    hideMsg();
    drawRoute();
    if (last) onPos(last.raw, true);
    else paint();
    if (!r.approx && why !== 'silent') say(first ? P().built : P().rebuilt);
    if (overview) showOverview();
  }
  /** Точка линии на расстоянии s метров от начала. */
  function pointAt(s) {
    var c = route.cum, L = route.line, lo = 0, hi = c.length - 2;
    s = Math.max(0, Math.min(route.total, s));
    while (lo < hi) { var mid = (lo + hi) >> 1; if (c[mid + 1] < s) lo = mid + 1; else hi = mid; }
    var len = c[lo + 1] - c[lo] || 1, t = Math.max(0, Math.min(1, (s - c[lo]) / len));
    return [L[lo][0] + (L[lo + 1][0] - L[lo][0]) * t, L[lo][1] + (L[lo + 1][1] - L[lo][1]) * t];
  }
  /** Привязка к линии: сначала ищем рядом с прошлым местом (маршрут может проходить по одной улице дважды), потом везде. */
  function snap(p) {
    var L = route.line, n = L.length, best = null, i, q;
    var from = Math.max(0, route.seg - 8), to = Math.min(n - 2, route.seg + 80);
    for (i = from; i <= to; i++) { q = project(p, L[i], L[i + 1]); if (!best || q.d < best.d) best = { i: i, d: q.d, pt: q.pt }; }
    if (!best || best.d > 60) for (i = 0; i < n - 1; i++) { q = project(p, L[i], L[i + 1]); if (!best || q.d < best.d) best = { i: i, d: q.d, pt: q.pt }; }
    best.s = route.cum[best.i] + dist(L[best.i], best.pt);
    return best;
  }

  // ---------- положение ----------
  var last = null; // {raw, show, brg, s, speed, at}
  var follow = true, overview = false, offCount = 0, lastReroute = 0, rerouting = false, arrived = false, target = null;
  function onPos(p, again) {
    if (!p || !isFinite(p.lat) || !isFinite(p.lon)) return;
    var now = Date.now(), cur = [Number(p.lat), Number(p.lon)];
    var dt = last && !again ? Math.max(400, Math.min(1500, now - last.at)) : 0;
    var speed = p.speed >= 0 ? Number(p.speed) : 0;
    var brg = last ? last.brg : 0;
    if (speed > 1.2 && p.heading >= 0) brg = Number(p.heading);
    else if (last && !again && dist([last.raw.lat, last.raw.lon], cur) > 5) brg = bearing([last.raw.lat, last.raw.lon], cur);
    var show = cur, s = null;
    if (route) {
      var sn = snap(cur);
      var tol = Math.max(40, (Number(p.acc) || 0) * 1.5);
      if (sn.d <= tol) {
        route.seg = sn.i;
        show = sn.pt;
        s = sn.s;
        // карта смотрит туда, куда уходит дорога через 25 м: в повороте она поворачивается плавно, а не рывком по GPS
        if (route.total - s > 3) brg = bearing(pointAt(s), pointAt(Math.min(route.total, s + 25)));
        offCount = 0;
      } else if (!again) {
        s = last && last.s != null ? last.s : sn.s;
        // стоящую машину (двор, обочина) с маршрута не «снимаем»: перестраивать нечего
        if (speed > 2) offCount++;
        if ((offCount >= 4 || sn.d > 120) && speed > 2 && now - lastReroute > 8000) {
          lastReroute = now;
          rerouting = true;
          offCount = 0;
          showMsg(T('Маршрут перестраивается…', 'Yo‘nalish yangilanmoqda…'));
          post({ type: 'reroute' });
          if (DEMO && demoRoute) setTimeout(function () { setRoute(demoRoute); }, 1500); // в пробе «новый маршрут» приходит сам
        }
      } else s = sn.s;
    }
    last = { raw: p, show: show, brg: brg, s: s, speed: speed, at: now };
    paint();
    camera(dt);
  }

  // ---------- что показать и сказать ----------
  var ICON = {
    straight: '<path d="M24 42V12"/><path d="M13 22 24 10l11 12"/>',
    left: '<path d="M32 42V26c0-5-3-8-8-8H11"/><path d="M20 9 10 18l10 9"/>',
    'slight-left': '<path d="M30 42V30L15 13"/><path d="M14 26V12h14"/>',
    'sharp-left': '<path d="M32 42V16L13 31"/><path d="M12 19v13h13"/>',
    uturn: '<path d="M34 42V20c0-6-4-10-10-10s-10 4-10 10v12"/><path d="M6 24l8 9 8-9"/>',
    roundabout: '<circle cx="24" cy="25" r="9"/><path d="M24 44V34"/><path d="M31 19 40 9"/><path d="M31 9h9v9"/>',
    arrive: '<path d="M15 43V7"/><path d="M15 9h21l-6 7 6 7H15"/>',
  };
  function iconOf(turn) {
    var flip = /right$/.test(turn), key = turn.replace('right', 'left');
    return { svg: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">' + (ICON[key] || ICON.straight) + '</svg>', flip: flip };
  }
  var WORD = {
    ru: { left: 'налево', right: 'направо', 'slight-left': 'левее', 'slight-right': 'правее', 'sharp-left': 'резко налево', 'sharp-right': 'резко направо', uturn: 'разворот', straight: 'прямо', roundabout: 'кольцо', arrive: 'прибытие' },
    uz: { left: 'chapga', right: 'o‘ngga', 'slight-left': 'chaproqqa', 'slight-right': 'o‘ngroqqa', 'sharp-left': 'keskin chapga', 'sharp-right': 'keskin o‘ngga', uturn: 'orqaga qayrilish', straight: 'to‘g‘riga', roundabout: 'aylana', arrive: 'yetib kelish' },
  };
  function fmtDist(m) {
    if (m >= 9950) return Math.round(m / 1000) + ' ' + T('км', 'km');
    if (m >= 950) return (Math.round(m / 100) / 10).toFixed(1).replace('.', ',') + ' ' + T('км', 'km');
    var v = m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50;
    return v + ' ' + T('м', 'm');
  }
  function nextStep(s) {
    for (var i = 0; i < route.steps.length; i++) if (route.steps[i].at > s + 8) return i;
    return route.steps.length - 1;
  }
  var nextD = null;
  function paint() {
    var top = $('top'), kmh = last ? Math.round(last.speed * 3.6) : 0;
    $('speed').style.display = last && last.speed > 0.8 ? 'flex' : 'none';
    $('speed').firstChild.textContent = kmh;
    if (!route) {
      nextD = null;
      top.className = 'soft';
      $('ic').innerHTML = iconOf('arrive').svg;
      $('ic').className = '';
      $('dist').textContent = last ? T('Строим маршрут…', 'Yo‘nalish tuzilmoqda…') : T('Ждём GPS…', 'GPS kutilmoqda…');
      $('dist').style.fontSize = '20px';
      $('street').textContent = target && target.text ? target.text : '';
      $('then').style.display = 'none';
      $('eta').firstChild.textContent = '…';
      $('eta').lastChild.textContent = '';
      turnPoint(null);
      return;
    }
    var s = last && last.s != null ? last.s : 0, rem = Math.max(0, route.total - s);
    var i = nextStep(s), st = route.steps[i], d = Math.max(0, st.at - s);
    nextD = d;
    var ic = iconOf(st.turn);
    top.className = route.approx ? 'soft' : '';
    $('ic').innerHTML = ic.svg;
    $('ic').className = ic.flip ? 'flip' : '';
    $('dist').style.fontSize = '';
    $('dist').textContent = arrived ? T('Вы на месте', 'Yetib keldingiz') : fmtDist(d);
    var label = st.turn === 'arrive' ? (target && target.text) || T('прибытие', 'yetib kelish') : st.turn === 'roundabout' ? T('кольцо', 'aylana') + (st.exit ? ', ' + st.exit + T('-й съезд', '-chiqish') : '') + (st.name ? ' · ' + st.name : '') : st.name || WORD[LANG][st.turn] || '';
    $('street').textContent = route.approx ? T('по прямой: сервер маршрутов не ответил', 'to‘g‘ri chiziq: yo‘l xizmati javob bermadi') : label;
    // «затем»: следующий манёвр сразу за этим
    var nx = route.steps[i + 1], th = $('then');
    if (nx && nx.at - st.at < 130 && st.turn !== 'arrive' && !arrived) {
      var ni = iconOf(nx.turn);
      th.style.display = 'block';
      th.children[0].textContent = T('затем', 'keyin');
      th.children[1].innerHTML = ni.svg;
      th.children[1].className = 'i' + (ni.flip ? ' flip' : '');
      th.children[2].textContent = fmtDist(nx.at - st.at);
    } else th.style.display = 'none';
    // остаток пути и время прибытия
    var sec = route.seconds * (rem / route.total), min = Math.max(1, Math.round(sec / 60)), eta = new Date(Date.now() + sec * 1000);
    $('eta').firstChild.textContent = arrived ? T('Приехали', 'Yetib keldik') : min >= 60 ? Math.floor(min / 60) + ' ' + T('ч', 'soat') + ' ' + (min % 60) + ' ' + T('мин', 'daq') : min + ' ' + T('мин', 'daq');
    $('eta').lastChild.textContent = fmtDist(rem) + ' · ' + T('прибытие', 'yetib kelish') + ' ' + ('0' + eta.getHours()).slice(-2) + ':' + ('0' + eta.getMinutes()).slice(-2);
    turnPoint(st.turn === 'arrive' ? null : st);
    progress(s / route.total);
    if (!last || last.s == null) return;
    // прибытие
    if (!arrived && rem < 30) {
      arrived = true;
      say(P().arrived);
      post({ type: 'arrive' });
      $('dist').textContent = T('Вы на месте', 'Yetib keldingiz');
      return;
    }
    if (!arrived) speak(st, d, kmh);
  }

  // ---------- голос ----------
  function P() {
    return VOICE === 'uz'
      ? { built: 'Yo‘nalish tuzildi', rebuilt: 'Yo‘nalish yangilandi', arrived: 'Yetib keldingiz' }
      : { built: 'Маршрут построен', rebuilt: 'Маршрут перестроен', arrived: 'Вы прибыли' };
  }
  var ORD = { ru: ['', 'первый', 'второй', 'третий', 'четвёртый', 'пятый', 'шестой'], uz: ['', 'birinchi', 'ikkinchi', 'uchinchi', 'to‘rtinchi', 'beshinchi', 'oltinchi'] };
  var ACT = {
    ru: { left: 'поверните налево', right: 'поверните направо', 'slight-left': 'держитесь левее', 'slight-right': 'держитесь правее', 'sharp-left': 'поверните резко налево', 'sharp-right': 'поверните резко направо', uturn: 'развернитесь', straight: 'продолжайте прямо' },
    uz: { left: 'chapga buriling', right: 'o‘ngga buriling', 'slight-left': 'chap tomonda yuring', 'slight-right': 'o‘ng tomonda yuring', 'sharp-left': 'keskin chapga buriling', 'sharp-right': 'keskin o‘ngga buriling', uturn: 'orqaga qayriling', straight: 'to‘g‘riga yuring' },
  };
  function action(st) {
    var v = VOICE || 'ru';
    if (st.turn === 'roundabout') return v === 'uz' ? (st.exit && ORD.uz[st.exit] ? 'aylanada ' + ORD.uz[st.exit] + ' chiqishga buriling' : 'aylanaga kiring') : st.exit && ORD.ru[st.exit] ? 'на кольце ' + ORD.ru[st.exit] + ' съезд' : 'въезжайте на кольцо';
    return ACT[v][st.turn] || ACT[v].straight;
  }
  function spoken(m) {
    var v = VOICE || 'ru';
    if (m >= 950) {
      var k = Math.round(m / 1000);
      if (v === 'uz') return k + ' kilometr';
      return k === 1 ? 'один километр' : k + (k % 10 >= 2 && k % 10 <= 4 && (k < 10 || k > 20) ? ' километра' : ' километров');
    }
    var r = m >= 350 ? Math.round(m / 100) * 100 : Math.round(m / 50) * 50;
    return r + (v === 'uz' ? ' metr' : ' метров');
  }
  var cap = function (t) { return t.charAt(0).toUpperCase() + t.slice(1); };
  function speak(st, d, kmh) {
    var far = kmh >= 70 ? 800 : kmh >= 45 ? 400 : 200;
    var near = Math.max(25, Math.min(80, (kmh / 3.6) * 4)); // примерно за четыре секунды до манёвра
    var v = VOICE || 'ru';
    if (st.turn === 'arrive') {
      if (d <= 160 && d > 60 && st.said < 2) { st.said = 2; say(v === 'uz' ? spoken(d) + 'dan keyin yetib kelasiz' : 'Через ' + spoken(d) + ' вы прибудете'); }
      return;
    }
    if (d <= near && st.said < 3) { st.said = 3; say(cap(action(st))); }
    else if (d <= far && d > near * 1.8 && st.said < 2) { st.said = 2; say(v === 'uz' ? spoken(d) + 'dan keyin ' + action(st) : 'Через ' + spoken(d) + ' ' + action(st)); }
  }
  var lastSay = '';
  function say(text) {
    lastSay = text;
    if (DEMO) { var el = $('msg'); el.textContent = '🔊 ' + text; el.style.display = 'block'; clearTimeout(say.t); say.t = setTimeout(hideMsg, 2600); }
    if (SOUND && VOICE) post({ type: 'say', text: text, lang: VOICE });
  }
  function showMsg(t) { var el = $('msg'); el.textContent = t; el.style.display = 'block'; }
  function hideMsg() { if (!rerouting) $('msg').style.display = 'none'; }

  // ---------- карта ----------
  var map = null, ready = false, pin = null, freePuck = null;
  var origin = location.origin;
  function style(night) {
    var c = night
      ? { bg: '#172027', res: '#1B252C', green: '#1D3229', water: '#0E2A40', bld: '#222E36', bldLine: '#2C3A44', road: '#3A4852', major: '#58636B', moto: '#6B5E3A', cas: '#0F171D', casM: '#0F171D', rail: '#4A545B', path: '#33414A', text: '#D6E0DA', halo: '#172027', place: '#EEF3F0' }
      : { bg: '#E6EAE1', res: '#DEE3D8', green: '#C4DEB7', water: '#9CCBF0', bld: '#D5CEC1', bldLine: '#B9B09F', road: '#FFFFFF', major: '#FFE08A', moto: '#FFC861', cas: '#A3AEA3', casM: '#CFA23F', rail: '#A9A9A9', path: '#BFC7BC', text: '#26342D', halo: '#FFFFFF', place: '#18221D' };
    // подписи: по-русски, когда выбран русский; иначе латиницей, если она есть в данных карты
    var name = ['coalesce', ['get', LANG === 'uz' ? 'name:latin' : 'name:ru'], ['get', 'name']];
    var w = function (stops) { var a = ['interpolate', ['exponential', 1.5], ['zoom']]; stops.forEach(function (s) { a.push(s[0], s[1]); }); return a; };
    var isLine = ['==', ['geometry-type'], 'LineString'];
    var cls = function () { return ['all', isLine, ['in', ['get', 'class'], ['literal', Array.prototype.slice.call(arguments)]]]; };
    var road = function (id, filter, width, color, cas, casColor, minzoom) {
      return [
        { id: id + '-case', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: filter, minzoom: minzoom || 0, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': casColor, 'line-width': w(width.map(function (s) { return [s[0], s[1] + cas]; })) } },
        { id: id, type: 'line', source: 'omt', 'source-layer': 'transportation', filter: filter, minzoom: minzoom || 0, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': w(width) } },
      ];
    };
    var svc = road('r-service', cls('service', 'track'), [[14, 0.6], [16, 3], [18, 10]], c.road, 1.5, c.cas, 14);
    var minor = road('r-minor', cls('minor'), [[12, 0.6], [14, 2.2], [16, 7], [18, 18]], c.road, 2, c.cas, 12);
    var sec = road('r-sec', cls('secondary', 'tertiary'), [[9, 0.6], [12, 2], [14, 4.5], [16, 10], [18, 24]], c.road, 2.2, c.cas, 8);
    var pri = road('r-pri', cls('primary', 'trunk'), [[6, 0.8], [10, 2.2], [14, 6], [16, 13], [18, 28]], c.major, 2.4, c.casM, 5);
    var moto = road('r-moto', cls('motorway'), [[5, 0.8], [10, 2.6], [14, 7], [16, 14], [18, 30]], c.moto, 2.6, c.casM, 4);
    return {
      version: 8,
      glyphs: origin + '/tiles/fonts/{fontstack}/{range}.pbf',
      sources: { omt: { type: 'vector', url: origin + '/tiles/data/v3.json' } },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': c.bg } },
        { id: 'res', type: 'fill', source: 'omt', 'source-layer': 'landuse', filter: ['in', ['get', 'class'], ['literal', ['residential', 'suburb', 'neighbourhood', 'commercial', 'industrial', 'retail']]], paint: { 'fill-color': c.res } },
        { id: 'green', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['in', ['get', 'class'], ['literal', ['grass', 'wood', 'farmland']]], paint: { 'fill-color': c.green, 'fill-opacity': 0.7 } },
        { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': c.green, 'fill-opacity': 0.6 } },
        { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': c.water } },
        { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', paint: { 'line-color': c.water, 'line-width': w([[10, 0.8], [16, 4], [18, 8]]) } },
        { id: 'bld', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 14.5, paint: { 'fill-color': c.bld, 'fill-outline-color': c.bldLine, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14.5, 0, 15.5, 1] } },
        { id: 'r-path', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 15, filter: cls('path'), paint: { 'line-color': c.path, 'line-width': 1.5, 'line-dasharray': [2, 1.5] } },
        svc[0], minor[0], sec[0], pri[0], moto[0],
        svc[1], minor[1], sec[1], pri[1], moto[1],
        { id: 'rail', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['==', ['get', 'class'], 'rail'], minzoom: 11, paint: { 'line-color': c.rail, 'line-width': 1.6, 'line-dasharray': [4, 3] } },
        { id: 'l-road', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 13, filter: isLine, layout: { 'symbol-placement': 'line', 'symbol-spacing': 320, 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 13, 11, 16, 14, 18, 17], 'text-rotation-alignment': 'map', 'text-pitch-alignment': 'viewport', 'text-letter-spacing': 0.02 }, paint: { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 2 } },
        { id: 'l-house', type: 'symbol', source: 'omt', 'source-layer': 'housenumber', minzoom: 17, layout: { 'text-field': ['get', 'housenumber'], 'text-font': ['Noto Sans Regular'], 'text-size': 11 }, paint: { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 1, 'text-opacity': 0.75 } },
        { id: 'l-poi', type: 'symbol', source: 'omt', 'source-layer': 'poi', minzoom: 15.5, filter: ['<=', ['coalesce', ['get', 'rank'], 99], 12], layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-max-width': 8, 'text-anchor': 'top', 'text-offset': [0, 0.4] }, paint: { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 1.5, 'text-opacity': 0.9 } },
        { id: 'l-place', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 4, filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'suburb', 'hamlet', 'neighbourhood', 'quarter']]], layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 6, 11, 12, 15, 16, 17], 'text-max-width': 8 }, paint: { 'text-color': c.place, 'text-halo-color': c.halo, 'text-halo-width': 2 } },
      ],
    };
  }
  var PUCK = '<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="29" fill="#fff"/><circle cx="32" cy="32" r="24" fill="#1A73E8"/><path d="M32 15 44 44 32 38 20 44Z" fill="#fff"/></svg>';
  var PIN = '<svg viewBox="0 0 36 46"><path d="M18 45C18 45 3 27 3 17a15 15 0 0 1 30 0c0 10-15 28-15 28Z" fill="#D62839" stroke="#fff" stroke-width="2.5"/><circle cx="18" cy="17" r="6" fill="#fff"/></svg>';
  function el(cls, html) { var d = document.createElement('div'); d.className = cls; d.innerHTML = html; return d; }
  function initMap() {
    if (!window.maplibregl) return fail('maplibre');
    try {
      map = new maplibregl.Map({ container: 'map', style: style(NIGHT), center: [69.1988, 40.8087], zoom: 14, attributionControl: false, maxPitch: 60, dragRotate: false, pitchWithRotate: false, touchPitch: false, fadeDuration: 120 });
    } catch (e) {
      return fail(e && e.message);
    }
    map.touchZoomRotate.disableRotation();
    map.on('style.load', function () { ready = true; overlays(); drawRoute(); if (last) { paint(); camera(0); } });
    // водитель сам двинул карту: ведение отпускает её, пока он не нажмёт «вернуться»
    map.on('movestart', function (e) { if (e.originalEvent && (follow || overview)) { overview = false; setFollow(false); } });
    var failed = 0;
    map.on('error', function (e) { if (!ready && ++failed > 2) fail(e && e.error && e.error.message); });
    freePuck = new maplibregl.Marker({ element: el('mk-puck', PUCK), rotationAlignment: 'map', pitchAlignment: 'map' });
    pin = new maplibregl.Marker({ element: el('mk-pin', PIN), anchor: 'bottom' });
    $('puck').innerHTML = PUCK;
  }
  function overlays() {
    var before = 'l-road';
    var routeColor = NIGHT ? '#4DA3FF' : '#1A73E8';
    map.addSource('route', { type: 'geojson', lineMetrics: true, data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: {} } });
    map.addSource('turn', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'route-case', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': NIGHT ? '#0B1116' : '#FFFFFF', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 6, 15, 12, 18, 20] } }, before);
    map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': routeColor, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.5, 15, 8, 18, 14] } }, before);
    map.addLayer({ id: 'turn', type: 'circle', source: 'turn', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 4, 17, 9], 'circle-color': '#FFFFFF', 'circle-stroke-color': routeColor, 'circle-stroke-width': 4 } });
  }
  var drawn = '';
  function drawRoute() {
    if (!ready) return;
    var src = map.getSource('route');
    if (!src) return;
    src.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: route ? route.line.map(function (p) { return [p[1], p[0]]; }) : [] } });
    drawn = '';
    var end = route ? route.line[route.line.length - 1] : target ? [target.lat, target.lon] : null;
    if (target && isFinite(target.lat)) end = [target.lat, target.lon];
    if (end) pin.setLngLat([end[1], end[0]]).addTo(map);
    else pin.remove();
  }
  function progress(p) {
    if (!ready || !map.getLayer('route')) return;
    var v = Math.max(0, Math.min(0.999, p)), key = v.toFixed(4);
    if (key === drawn) return;
    drawn = key;
    var col = NIGHT ? '#4DA3FF' : '#1A73E8', done = NIGHT ? 'rgba(90,105,118,.9)' : 'rgba(146,164,184,.95)';
    map.setPaintProperty('route', 'line-gradient', v <= 0.0001 ? ['interpolate', ['linear'], ['line-progress'], 0, col, 1, col] : ['step', ['line-progress'], done, v, col]);
  }
  var turnKey = '';
  function turnPoint(st) {
    if (!ready || !map.getSource('turn')) return;
    var key = st ? st.lat + ',' + st.lon : '';
    if (key === turnKey) return;
    turnKey = key;
    map.getSource('turn').setData({ type: 'FeatureCollection', features: st ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [st.lon, st.lat] } }] : [] });
  }
  var zoomNow = 16.8;
  function camera(dt) {
    if (!ready || !last) return;
    var c = [last.show[1], last.show[0]];
    if (!follow) {
      $('puck').style.display = 'none';
      freePuck.setLngLat(c).setRotation(last.brg).addTo(map);
      return;
    }
    freePuck.remove();
    $('puck').style.display = 'block';
    var kmh = last.speed * 3.6;
    var want = kmh > 85 ? 15.3 : kmh > 55 ? 15.9 : kmh > 30 ? 16.5 : 17;
    if (nextD != null && nextD < 200) want = Math.max(want, 17.2); // у манёвра ближе: видно, куда поворачивать
    if (Math.abs(want - zoomNow) >= 0.3) zoomNow = want;
    var H = map.getContainer().clientHeight;
    map.easeTo({ center: c, bearing: last.brg, pitch: 52, zoom: zoomNow, duration: dt, easing: function (t) { return t; }, padding: { top: Math.round(H * 0.38), bottom: 0, left: 0, right: 0 }, essential: true });
  }
  function setFollow(on) {
    follow = on;
    if (on) overview = false;
    $('b-center').style.display = on ? 'none' : 'flex';
    $('b-over').style.background = overview ? 'var(--route)' : '';
    $('b-over').style.color = overview ? '#fff' : '';
    if (on && last) camera(500);
    else if (last) camera(0);
  }
  function showOverview() {
    overview = true;
    follow = false;
    $('b-center').style.display = 'flex';
    $('b-over').style.background = 'var(--route)';
    $('b-over').style.color = '#fff';
    $('puck').style.display = 'none';
    if (!ready) return;
    var pts = [];
    if (route) { var s = last && last.s != null ? last.s : 0; for (var i = 0; i < route.line.length; i++) if (route.cum[i] >= s) pts.push(route.line[i]); }
    if (last) pts.push(last.show);
    if (target && isFinite(target.lat)) pts.push([target.lat, target.lon]);
    if (!pts.length) return;
    var b = new maplibregl.LngLatBounds();
    pts.forEach(function (p) { b.extend([p[1], p[0]]); });
    map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    map.fitBounds(b, { padding: { top: 120, bottom: 110, left: 50, right: 70 }, pitch: 0, bearing: 0, duration: 600, maxZoom: 16.5 });
    if (last) freePuck.setLngLat([last.show[1], last.show[0]]).setRotation(last.brg).addTo(map);
  }
  function fail(why) {
    $('fail').style.display = 'flex';
    $('fail-t').textContent = T('Карта на этом телефоне не открылась. Откройте маршрут в другом навигаторе.', 'Bu telefonda xarita ochilmadi. Yo‘nalishni boshqa navigatorda oching.') + (DEMO && why ? ' [' + String(why).slice(0, 300) + ']' : '');
    $('fail-b').textContent = T('Другой навигатор', 'Boshqa navigator');
    post({ type: 'fail', why: why ? String(why).slice(0, 200) : '' });
  }

  // ---------- кнопки ----------
  var SVG = {
    center: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3 20 20 12 16.5 4 20Z"/></svg>',
    over: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19c0-6 3-7 7-7s7-1 7-7"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/></svg>',
    sound: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9Z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/></svg>',
    mute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9Z"/><path d="m17 9 5 6M22 9l-5 6"/></svg>',
    // открыть маршрут в другой программе
    ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  };
  function buttons() {
    $('b-center').innerHTML = SVG.center;
    $('b-over').innerHTML = SVG.over;
    $('b-sound').innerHTML = SOUND ? SVG.sound : SVG.mute;
    $('b-sound').classList.toggle('off', !SOUND);
    $('b-close').innerHTML = SVG.close;
    $('b-close').setAttribute('aria-label', T('Закрыть', 'Yopish'));
    $('b-ext').innerHTML = SVG.ext;
    $('b-ext').setAttribute('aria-label', T('Другой навигатор', 'Boshqa navigator'));
    $('speed').lastChild.textContent = T('км/ч', 'km/s');
    var embed = !!window.ReactNativeWebView;
    $('b-close').style.display = embed ? '' : 'none';
    $('b-ext').style.display = embed ? '' : 'none';
    if (!VOICE) $('b-sound').style.display = 'none';
    document.body.classList.toggle('night', NIGHT);
  }
  $('b-center').onclick = function () { setFollow(true); };
  $('b-over').onclick = function () { if (overview) setFollow(true); else showOverview(); };
  $('b-sound').onclick = function () { SOUND = !SOUND; store.set('nav.sound', SOUND ? '1' : '0'); buttons(); if (SOUND && lastSay) post({ type: 'say', text: lastSay, lang: VOICE }); };
  $('b-close').onclick = function () { post({ type: 'close' }); };
  $('b-ext').onclick = function () { post({ type: 'external' }); };
  $('fail-b').onclick = function () { post({ type: 'external' }); };
  // долгое нажатие на остаток пути переключает день и ночь (сама карта выбирает по часам)
  var hold = null;
  $('eta').addEventListener('touchstart', function () { hold = setTimeout(toggleNight, 700); }, { passive: true });
  $('eta').addEventListener('touchend', function () { clearTimeout(hold); }, { passive: true });
  $('eta').addEventListener('dblclick', toggleNight);
  function toggleNight() {
    NIGHT = !NIGHT;
    store.set('nav.night', NIGHT ? '1' : '0');
    document.body.classList.toggle('night', NIGHT);
    if (map) { ready = false; drawn = ''; turnKey = ''; map.setStyle(style(NIGHT)); }
  }

  // ---------- что слышит страница от приложения ----------
  window.nav = {
    pos: function (p) { onPos(p); },
    route: function (r, why) { setRoute(r, why); },
    target: function (t) { target = t && isFinite(t.lat) && isFinite(t.lon) ? { lat: Number(t.lat), lon: Number(t.lon), text: t.text ? String(t.text) : '' } : null; drawRoute(); paint(); },
    set: function (o) {
      if (!o) return;
      if (o.lang === 'ru' || o.lang === 'uz') LANG = o.lang;
      if ('voice' in o) VOICE = o.voice === 'uz' ? 'uz' : o.voice === 'ru' ? 'ru' : null;
      buttons();
      paint();
    },
    state: function () { return { route: !!route, follow: follow, arrived: arrived, s: last ? last.s : null, total: route ? route.total : null, nextD: nextD, said: lastSay, ready: ready }; },
  };

  // ---------- проба без приложения: страница сама едет по образцу маршрута ----------
  var demoRoute = null;
  function demo() {
    fetch('demo.json?v=' + Date.now()).then(function (r) { return r.json(); }).then(function (j) {
      var r = j[LANG] || j.ru;
      demoRoute = r;
      window.nav.target({ lat: r.line[r.line.length - 1][0], lon: r.line[r.line.length - 1][1], text: T('Образец маршрута', 'Namuna yo‘nalish') });
      setRoute(r);
      var s = Number(Q.get('at')) || 0, v = 0, x = Math.max(1, Number(Q.get('x')) || 1), off = Q.get('off') === '1', drift = 0;
      setInterval(function () {
        if (!route) return;
        var i = nextStep(s), dTurn = route.steps[i].at - s;
        var wantV = dTurn < 40 ? 5 : dTurn < 120 ? 9 : 15;
        v += Math.max(-3, Math.min(2, wantV - v));
        s = Math.min(route.total, s + v);
        var p = pointAt(s), q = pointAt(Math.min(route.total, s + 5));
        // с ?off=1 машина после 600 м уходит в сторону: проверка «маршрут перестраивается»
        if (off && s > 600 && s < 1100) drift = Math.min(0.0016, drift + 0.00016); else drift = Math.max(0, drift - 0.0003);
        var jit = function () { return (Math.random() - 0.5) * 0.00004; };
        onPos({ lat: p[0] + jit() + drift, lon: p[1] + jit(), heading: bearing(p, q), speed: s >= route.total ? 0 : v, acc: 5 });
      }, 1000 / x);
    }).catch(function () { showMsg('demo.json?'); });
  }

  buttons();
  initMap();
  paint();
  post({ type: 'ready' });
  if (DEMO) demo();
})();
