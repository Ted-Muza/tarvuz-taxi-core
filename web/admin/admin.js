// Управление службой: сводка, заказы, водители, тарифы, атрибуты, клиенты, адреса, сотрудники, отчёты, журнал.
let cur = location.hash.slice(1) || 'sum', admin = false;
initLogin(['admin', 'partner'], () => { admin = me.role === 'admin'; section(cur); });
window.onLang = () => section(cur);
document.querySelectorAll('#adnav a').forEach((a) => a.addEventListener('click', () => section(a.dataset.s)));

const svcName = () => tr('Служба', 'Xizmat') + ': ' + (cat.services.find((x) => x.id === sid)?.name || '');
const head = (t, extra) => `<div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px"><h1>${t}</h1><div style="font-size:13px;color:var(--mute)">${extra ?? svcName()}</div></div>`;
const dateBar = (id) => `<div style="display:flex;gap:8px;max-width:320px"><input type="date" id="${id}" value="${today()}"><button class="btn sm" id="${id}-go">${tr('Показать', 'Ko‘rsatish')}</button></div>`;
const onlyAdmin = () => `<div class="box mute">${tr('Раздел доступен администратору.', 'Bo‘lim faqat administratorga ochiq.')}</div>`;
const f = (label, id, val = '', extra = '') => `<label class="f">${label}<input id="${id}" value="${esc(val ?? '')}" ${extra}></label>`;
const docState = (d) => { if (!d) return ''; const days = (new Date(d) - Date.now()) / 864e5; return days < 0 ? 'bad' : days < 30 ? 'warn' : 'go'; };
const docPill = (label, d) => (d ? `<span class="pill ${docState(d)}">${label} ${d.split('-').reverse().join('.')}</span> ` : '');

async function section(s) {
  cur = s; history.replaceState(null, '', '#' + s);
  document.querySelectorAll('#adnav a').forEach((a) => a.classList.toggle('on', a.dataset.s === s));
  const m = $('admain'); const S = STATE();
  if (s === 'sum') return secSum(m, S);
  if (s === 'ord') return secOrd(m, S);
  if (s === 'drv') return secDrv(m);
  if (s === 'tar') { const list = await api('tariffs-full?serviceId=' + sid).catch(() => []); m.innerHTML = head(tr('Тарифы', 'Tariflar')) + list.map((t) => tariffBox(t)).join(''); list.forEach((t) => tariffBind(t)); return; }
  if (s === 'atr') return secAtr(m);
  if (s === 'cli') return secCli(m);
  if (s === 'plc') return secPlc(m);
  if (s === 'stf') return secStf(m);
  if (s === 'rep') return secRep(m);
  if (s === 'log') return secLog(m);
}

// ---------- сводка ----------
function secSum(m, S) {
  m.innerHTML = head(tr('Сводка за день', 'Kunlik hisobot')) + dateBar('sd') + '<div id="sumBody"></div>';
  const load = async () => {
    const [d, drivers] = await Promise.all([api(`reports/daily?serviceId=${sid}&date=${$('sd').value}`).catch((e) => (toast(e.message, true), null)), api('drivers?serviceId=' + sid).catch(() => [])]); if (!d) return;
    const rides = d.orders.byState?.done || 0;
    $('sumBody').innerHTML = `<div class="cards" style="margin-bottom:16px">
      <div class="box"><span class="mute">${tr('Заказов', 'Buyurtmalar')}</span><b>${d.orders.created}</b><span style="font-size:12px;color:var(--g);font-weight:600">${tr('выполнено', 'bajarildi')} ${d.orders.donePercent}%</span></div>
      <div class="box"><span class="mute">${tr('Выручка водителей', 'Haydovchilar tushumi')}</span><b>${num(d.money.ridesTotal) || 0}</b><span class="mute">${tr('средний чек', 'o‘rtacha chek')} ${rides ? num(d.money.ridesTotal / rides) : '—'}</span></div>
      <div class="box"><span class="mute">${tr('Комиссия службы', 'Xizmat komissiyasi')}</span><b>${num(d.money.commission) || 0}</b><span class="mute">${tr('это выручка службы', 'bu xizmat tushumi')}</span></div>
      <div class="box"><span class="mute">${tr('Среднее время назначения', 'O‘rtacha tayinlash vaqti')}</span><b>${d.orders.avgAssignSeconds} ${tr('с', 's')}</b><span class="mute">${tr('на линии', 'liniyada')} ${drivers.filter((x) => x.status !== 'offline').length}</span></div>
      <div class="box"><span class="mute">${tr('На проверку', 'Tekshiruvga')}</span><b style="color:${d.orders.needsReview ? 'var(--redd)' : 'inherit'}">${d.orders.needsReview}</b><span class="mute">${tr('заказы с расхождением', 'farqli buyurtmalar')}</span></div></div>
      <div style="display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start">
      <div class="box" style="flex:1 1 320px"><div class="h" style="margin-bottom:8px">${tr('Деньги', 'Pul')}</div><table class="t"><tbody>
        <tr><th>${tr('Наличные', 'Naqd')}</th><td class="r">${sum(d.money.cash)}</td></tr><tr><th>${tr('Карта', 'Karta')}</th><td class="r">${sum(d.money.card)}</td></tr>
        <tr><th>${tr('Налог с водителей (удержан)', 'Haydovchilardan soliq (ushlangan)')}</th><td class="r">${sum(d.money.taxWithheld)}</td></tr><tr><th>${tr('Пополнения баланса', 'Balans to‘ldirishlar')}</th><td class="r">${sum(d.money.topups)}</td></tr><tr><th>${tr('Выплаты водителям', 'Haydovchilarga to‘lovlar')}</th><td class="r">${sum(d.money.payouts)}</td></tr></tbody></table></div>
      <div class="box" style="flex:1 1 320px"><div class="h" style="margin-bottom:8px">${tr('Заказы по состояниям', 'Buyurtmalar holati')}</div><table class="t"><tbody>${Object.entries(d.orders.byState || {}).map(([k, v]) => `<tr><th>${S[k] || k}</th><td class="r">${v}</td></tr>`).join('') || `<tr><td class="mute">${tr('Заказов нет', 'Buyurtma yo‘q')}</td></tr>`}</tbody></table>
        ${d.cancelReasons.length ? `<div class="h" style="margin:14px 0 8px">${tr('Причины отмен', 'Bekor qilish sabablari')}</div><table class="t"><tbody>${d.cancelReasons.map((r) => `<tr><th>${esc(r.reason)}</th><td>${esc(r.by)}</td><td class="r">${r.count}</td></tr>`).join('')}</tbody></table>` : ''}</div></div>`;
  };
  $('sd-go').addEventListener('click', load); load();
}

// ---------- заказы ----------
async function secOrd(m, S) {
  const list = await api('orders-recent?serviceId=' + sid).catch(() => []);
  m.innerHTML = head(tr('Заказы за двое суток', 'Ikki kunlik buyurtmalar')) + `<div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:760px"><thead><tr><th>№</th><th>${tr('Создан', 'Yaratilgan')}</th><th>${tr('Клиент', 'Mijoz')}</th><th>${tr('Маршрут', 'Yo‘nalish')}</th><th>${tr('Водитель', 'Haydovchi')}</th><th>${tr('Состояние', 'Holat')}</th><th class="r">${tr('Км', 'Km')}</th><th class="r">${tr('Сумма', 'Summa')}</th></tr></thead><tbody>${list.map((o) => `<tr><th>${o.id}</th><td>${dm(o.createdAt)}</td><td>${esc(o.client.name || '')}<div class="mute">${esc(o.client.phone)}</div></td><td>${esc(o.pickup.text)}${o.destination ? ' → ' + esc(o.destination.text) : ''}</td><td>${o.driver ? esc((o.driver.callsign || '') + ' ' + o.driver.name) : ''}</td><td><span class="pill ${CLS[o.state] || ''}">${S[o.state] || o.state}</span>${o.cancelReason ? `<div class="mute">${esc(o.cancelReason)}</div>` : ''}${o.needsReview ? `<div class="mute" style="color:var(--redd)">${esc((o.reviewReasons || []).join(', ') || tr('на проверку', 'tekshiruvga'))}</div>` : ''}</td><td class="r">${o.meter?.totalKm != null ? Number(o.meter.totalKm).toFixed(1) : ''}</td><td class="r">${num(o.total)}</td></tr>`).join('') || `<tr><td colspan="8" class="mute">${tr('Заказов нет.', 'Buyurtma yo‘q.')}</td></tr>`}</tbody></table></div></div>`;
}

// ---------- водители ----------
let drvList = [], attrList = [];
async function secDrv(m, editId) {
  [drvList, attrList] = await Promise.all([api('drivers-full?serviceId=' + sid).catch(() => []), api('attributes-all?serviceId=' + sid).catch(() => [])]);
  const lab = { free: tr('свободен', 'bo‘sh'), busy: tr('на заказе', 'buyurtmada'), offline: tr('не на линии', 'liniyada emas'), off: tr('отключён', 'o‘chirilgan') };
  m.innerHTML = head(tr('Водители и машины', 'Haydovchilar va mashinalar'), `${svcName()} · ${tr('всего', 'jami')} ${drvList.length}`) +
    (admin ? `<div><button class="btn" id="d-new">${tr('+ Новый водитель', '+ Yangi haydovchi')}</button></div>` : '') + '<div id="d-form"></div>' +
    `<div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:820px"><thead><tr><th>${tr('Позывной', 'Chaqiruv')}</th><th>${tr('Водитель', 'Haydovchi')}</th><th>${tr('Машина', 'Mashina')}</th><th>${tr('Документы', 'Hujjatlar')}</th><th>${tr('Группа и атрибуты', 'Guruh va atributlar')}</th><th>${tr('Состояние', 'Holat')}</th><th class="r">${tr('Баланс', 'Balans')}</th><th></th></tr></thead><tbody>${drvList.map((d) => `<tr style="${d.active ? '' : 'opacity:.55'}"><th>${esc(d.callsign || '')}</th><td>${esc(d.fullName)}<div class="mute">${esc(d.phone)}</div></td>
      <td>${esc([d.carBrand, d.carModel].filter(Boolean).join(' ') || d.car || '')}<div class="mute">${esc([d.carColor, d.carPlate, d.carYear].filter(Boolean).join(' · '))}</div></td>
      <td>${docPill(tr('права', 'guvohnoma'), d.licenceUntil)}${docPill(tr('лицензия', 'litsenziya'), d.taxiLicenceUntil)}${docPill(tr('страховка', 'sug‘urta'), d.insuranceUntil)}${!d.licenceNo && !d.taxiLicenceNo ? `<span class="mute">${tr('не заполнены', 'to‘ldirilmagan')}</span>` : ''}</td>
      <td>${esc(d.group)}<div class="mute">${esc(d.attributes.join(', '))}</div></td><td><span class="pill ${d.status === 'free' ? 'go' : d.status === 'off' ? 'bad' : ''}">${lab[d.status]}</span></td>
      <td class="r" style="${d.balance < 0 ? 'color:var(--redd);font-weight:700' : ''}">${num(d.balance) || 0}</td>
      <td class="r" style="white-space:nowrap"><button class="btn line sm" data-money="${d.id}">${tr('Баланс', 'Balans')}</button>${admin ? ` <button class="btn line sm" data-edit="${d.id}">${tr('Карточка', 'Kartochka')}</button>` : ''}</td></tr>`).join('') || `<tr><td colspan="8" class="mute">${tr('Водителей пока нет.', 'Hali haydovchi yo‘q.')}</td></tr>`}</tbody></table></div></div>`;
  $('d-new')?.addEventListener('click', () => drvForm(null));
  document.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => drvForm(drvList.find((d) => d.id === Number(b.dataset.edit)))));
  document.querySelectorAll('[data-money]').forEach((b) => b.addEventListener('click', () => moneyForm(drvList.find((d) => d.id === Number(b.dataset.money)))));
  if (editId) drvForm(drvList.find((d) => d.id === editId));
}
function moneyForm(d) {
  const kinds = admin ? [['topup', tr('Пополнение', 'To‘ldirish')], ['payout', tr('Выплата водителю', 'Haydovchiga to‘lov')], ['fine', tr('Штраф', 'Jarima')], ['bonus', tr('Премия', 'Mukofot')]] : [['topup', tr('Пополнение', 'To‘ldirish')]];
  $('d-form').innerHTML = `<div class="box" style="display:flex;flex-direction:column;gap:10px;border:2px solid var(--g)"><div class="h">${tr('Баланс', 'Balans')}: ${esc(d.callsign || '')} ${esc(d.fullName)} · ${sum(d.balance)}</div>
    <div class="gridf"><label class="f">${tr('Операция', 'Amal')}<select id="m-kind">${kinds.map((k) => `<option value="${k[0]}">${k[1]}</option>`).join('')}</select></label>${f(tr('Сумма, сум', 'Summa, so‘m'), 'm-sum', '', 'inputmode="numeric"')}${f(tr('Примечание', 'Izoh'), 'm-note')}</div>
    <div style="display:flex;gap:8px"><button class="btn" id="m-go">${tr('Провести', 'O‘tkazish')}</button><button class="btn line" id="m-x">${tr('Закрыть', 'Yopish')}</button></div><div id="m-led" class="mute"></div></div>`;
  $('d-form').scrollIntoView({ behavior: 'smooth' });
  $('m-x').addEventListener('click', () => ($('d-form').innerHTML = ''));
  $('m-go').addEventListener('click', async () => { if (await act(() => api(`drivers/${d.id}/balance`, 'POST', { kind: $('m-kind').value, amount: Number($('m-sum').value.replace(/\D/g, '')), note: $('m-note').value || undefined }), tr('Проведено', 'O‘tkazildi'))) secDrv($('admain')); });
  api(`drivers/${d.id}/ledger`).then((l) => { $('m-led').innerHTML = `<b>${tr('Последние операции', 'Oxirgi amallar')}:</b><br>` + (l || []).slice(0, 12).map((x) => `${dm(x.at)} · ${esc(x.kind)}${x.orderId ? ' №' + x.orderId : ''} · ${x.amount > 0 ? '+' : ''}${num(x.amount)}${x.note ? ' · ' + esc(x.note) : ''}`).join('<br>'); }).catch(() => {});
}
function drvForm(d) {
  const v = d || { attributes: [], extraGroupIds: [], active: true, groupId: cat.groups[0]?.id };
  const groups = cat.groups;
  $('d-form').innerHTML = `<div class="box" style="display:flex;flex-direction:column;gap:10px;border:2px solid var(--g)"><div class="h">${d ? tr('Карточка водителя', 'Haydovchi kartochkasi') + ': ' + esc(d.fullName) : tr('Новый водитель', 'Yangi haydovchi')}</div>
    <div class="sec">${tr('Водитель', 'Haydovchi')}</div>
    <div class="gridf">${f(tr('Фамилия, имя', 'Familiya, ism'), 'd-name', v.fullName)}${f(tr('Телефон (это логин в Tarvuz Pro)', 'Telefon (Tarvuz Pro uchun login)'), 'd-phone', v.phone || '+998', 'inputmode="tel"')}${f(tr('Позывной', 'Chaqiruv raqami'), 'd-call', v.callsign)}
      ${f(d ? tr('Новый пароль (пусто: не менять)', 'Yangi parol (bo‘sh: o‘zgarmaydi)') : tr('Пароль (от 8 символов)', 'Parol (8 belgidan)'), 'd-pass', '', 'autocomplete="off"')}
      <label class="f">${tr('Группа (тариф)', 'Guruh (tarif)')}<select id="d-group">${groups.map((g) => `<option value="${g.id}" ${g.id === v.groupId ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select></label>${f(tr('Приоритет (больше: заказы раньше)', 'Ustuvorlik (katta: buyurtma oldin)'), 'd-prio', v.priority ?? 0, 'inputmode="numeric"')}</div>
    ${groups.length > 1 ? `<div class="mute">${tr('Берёт также заказы групп', 'Shu guruhlar buyurtmasini ham oladi')}:</div><div style="display:flex;gap:8px;flex-wrap:wrap">${groups.map((g) => `<label class="chip"><input type="checkbox" class="d-xg" value="${g.id}" ${v.extraGroupIds.includes(g.id) ? 'checked' : ''}> ${esc(g.name)}</label>`).join('')}</div>` : ''}
    <div class="sec">${tr('Права и лицензия', 'Guvohnoma va litsenziya')}</div>
    <div class="gridf">${f(tr('Водительское удостоверение, номер', 'Haydovchilik guvohnomasi raqami'), 'd-lic', v.licenceNo)}${f(tr('Права действуют до', 'Guvohnoma muddati'), 'd-licu', v.licenceUntil, 'type="date"')}${f(tr('Лицензия на перевозку, номер', 'Tashish litsenziyasi raqami'), 'd-tl', v.taxiLicenceNo)}${f(tr('Лицензия действует до', 'Litsenziya muddati'), 'd-tlu', v.taxiLicenceUntil, 'type="date"')}</div>
    <div class="sec">${tr('Машина и её документы', 'Mashina va hujjatlari')}</div>
    <div class="gridf">${f(tr('Марка', 'Marka'), 'd-brand', v.carBrand, 'placeholder="Chevrolet"')}${f(tr('Модель', 'Model'), 'd-model', v.carModel, 'placeholder="Cobalt"')}${f(tr('Цвет', 'Rang'), 'd-color', v.carColor, 'list="colors"')}${f(tr('Госномер', 'Davlat raqami'), 'd-plate', v.carPlate, 'placeholder="01 A 123 AA"')}${f(tr('Год выпуска', 'Ishlab chiqarilgan yil'), 'd-year', v.carYear, 'inputmode="numeric"')}${f(tr('Техпаспорт, номер', 'Texpasport raqami'), 'd-tp', v.techPassport)}${f(tr('Страховка до', 'Sug‘urta muddati'), 'd-ins', v.insuranceUntil, 'type="date"')}</div>
    <datalist id="colors">${['Белый', 'Чёрный', 'Серый', 'Серебристый', 'Синий', 'Красный', 'Зелёный', 'Жёлтый', 'Коричневый', 'Бежевый', 'Oq', 'Qora', 'Kulrang', 'Kumushrang', 'Ko‘k', 'Qizil'].map((c) => `<option>${c}</option>`).join('')}</datalist>
    <div class="sec">${tr('Атрибуты машины и водителя', 'Mashina va haydovchi atributlari')}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">${attrList.filter((a) => a.active && a.requiresDriver).map((a) => `<label class="chip"><input type="checkbox" class="d-at" value="${esc(a.name)}" ${v.attributes.includes(a.name) ? 'checked' : ''}> ${esc(attrName(a))}</label>`).join('') || `<span class="mute">${tr('В справочнике нет атрибутов-требований. Добавьте их в разделе «Атрибуты».', 'Talab-atributlar yo‘q. «Atributlar» bo‘limida qo‘shing.')}</span>`}</div>
    <div class="mute">${tr('Заказ с требованием (например «Кондиционер») получит только водитель, у которого этот атрибут отмечен.', 'Talabli buyurtmani (masalan «Konditsioner») faqat shu atribut belgilangan haydovchi oladi.')}</div>
    <label class="f">${tr('Заметка', 'Eslatma')}<input id="d-note" value="${esc(v.note || '')}"></label>
    ${d ? `<label class="chip" style="align-self:flex-start"><input type="checkbox" id="d-active" ${v.active ? 'checked' : ''}> ${tr('Работает (снимите, чтобы отключить водителя)', 'Ishlaydi (o‘chirish uchun belgini oling)')}</label>` : ''}
    <div style="display:flex;gap:8px"><button class="btn" id="d-save">${tr('Сохранить', 'Saqlash')}</button><button class="btn line" id="d-x">${tr('Закрыть', 'Yopish')}</button></div></div>`;
  $('d-form').scrollIntoView({ behavior: 'smooth' });
  $('d-x').addEventListener('click', () => ($('d-form').innerHTML = ''));
  $('d-save').addEventListener('click', async () => {
    const body = { serviceId: sid, fullName: $('d-name').value, phone: $('d-phone').value, callsign: $('d-call').value, password: $('d-pass').value || undefined, groupId: Number($('d-group').value), priority: Number($('d-prio').value) || 0,
      extraGroupIds: [...document.querySelectorAll('.d-xg:checked')].map((x) => Number(x.value)), licenceNo: $('d-lic').value, licenceUntil: $('d-licu').value, taxiLicenceNo: $('d-tl').value, taxiLicenceUntil: $('d-tlu').value,
      carBrand: $('d-brand').value, carModel: $('d-model').value, carColor: $('d-color').value, carPlate: $('d-plate').value, carYear: $('d-year').value, techPassport: $('d-tp').value, insuranceUntil: $('d-ins').value,
      attributes: [...document.querySelectorAll('.d-at:checked')].map((x) => x.value), note: $('d-note').value, active: d ? $('d-active').checked : true };
    if (await act(() => api(d ? 'drivers-full/' + d.id : 'drivers-full', 'POST', body), d ? tr('Карточка сохранена', 'Kartochka saqlandi') : tr('Водитель заведён: вход в Tarvuz Pro по телефону и паролю', 'Haydovchi qo‘shildi: Tarvuz Pro ga telefon va parol bilan kiradi'))) secDrv($('admain'));
  });
}

// ---------- тарифы ----------
function tariffBox(t) {
  const p = t.params, ro = admin ? '' : 'disabled', st = (z, i, k) => (z.steps?.[i]?.[k] ?? '');
  const inp = (path, v) => `<input class="n" data-t="${t.id}" data-p="${path}" value="${v ?? ''}" inputmode="decimal" ${ro}>`;
  const two = (label, path) => `<tr><th>${label}</th><td>${inp('city.' + path, p.city[path])}</td><td>${inp('country.' + path, p.country[path])}</td></tr>`;
  const cell = (z, i) => `<div style="display:flex;gap:6px;align-items:center">${inp(`${z}.steps.${i}.price`, st(p[z], i, 'price'))}<span class="mute">${tr('до', 'gacha')}</span>${inp(`${z}.steps.${i}.up_to_km`, st(p[z], i, 'up_to_km'))}<span class="mute">${tr('км', 'km')}</span></div>`;
  const step = (i, label) => `<tr><th>${label}</th><td>${cell('city', i)}</td><td>${cell('country', i)}</td></tr>`;
  const ns = (p.time_surcharges || [])[0];
  const lf = (label, path, v) => `<label class="f">${label}${inp(path, v)}</label>`;
  return `<div class="box" style="display:flex;flex-direction:column;gap:14px;max-width:900px"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px"><div style="font-size:16px;font-weight:700">${tr('Тариф', 'Tarif')} «${esc(p.name || t.name)}»</div>${admin ? `<button class="btn" id="ts-${t.id}">${tr('Сохранить', 'Saqlash')}</button>` : `<span class="mute">${tr('менять тариф может администратор', 'tarifni administrator o‘zgartiradi')}</span>`}</div>
    <div style="overflow-x:auto"><table class="t" style="min-width:520px"><thead><tr><th style="width:34%">${tr('Параметр', 'Ko‘rsatkich')}</th><th style="width:33%">${tr('По городу', 'Shahar ichida')}</th><th style="width:33%">${tr('За городом', 'Shahar tashqarisida')}</th></tr></thead><tbody>
    ${two(tr('Минимальная стоимость', 'Eng kam narx'), 'min_cost')}${two(tr('Посадка', 'O‘tirish'), 'boarding')}${step(0, tr('Цена км, первая ступень', 'Km narxi, 1-bosqich'))}${step(1, tr('Цена км, вторая ступень', 'Km narxi, 2-bosqich'))}${two(tr('Цена км далее', 'Keyingi km narxi'), 'price_after')}</tbody></table></div>
    <div class="gridf">${lf(tr('Бесплатное ожидание, мин', 'Bepul kutish, daq'), 'free_wait_min', p.free_wait_min)}${lf(tr('Минута ожидания, сум', 'Kutish daqiqasi, so‘m'), 'wait_price_min', p.wait_price_min)}${lf(tr('Минута остановки, сум', 'To‘xtash daqiqasi, so‘m'), 'stop_price_min', p.stop_price_min)}${lf(tr('Округление вверх до, сум', 'Yuqoriga yaxlitlash, so‘m'), 'round_to', p.round_to)}
    ${ns ? lf(`${esc(ns.name)} ${esc(ns.from)}–${esc(ns.to)}, ${tr('сум', 'so‘m')}`, 'time_surcharges.0.amount', ns.amount) : ''}</div>
    <div style="background:var(--pale);border-radius:10px;padding:12px 14px;font-size:13px;line-height:1.6;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><b>${tr('Проверка тарифа', 'Tarifni tekshirish')}:</b> <input id="tk-${t.id}" value="3" style="width:64px;padding:6px 8px"> ${tr('км по городу, ожидание', 'km shahar ichida, kutish')} <input id="tw-${t.id}" value="5" style="width:64px;padding:6px 8px"> ${tr('мин', 'daq')} = <b id="tr-${t.id}">…</b></div></div>`;
}
function tariffRead(t) {
  const p = JSON.parse(JSON.stringify(t.params));
  document.querySelectorAll(`input[data-t="${t.id}"]`).forEach((i) => {
    const path = i.dataset.p.split('.'), raw = i.value.trim().replace(/\s/g, '').replace(',', '.');
    let o = p; for (let k = 0; k < path.length - 1; k++) { const key = path[k], next = /^\d+$/.test(path[k + 1]) ? [] : {}; if (o[key] == null) o[key] = next; o = o[key]; }
    if (raw === '') delete o[path[path.length - 1]]; else o[path[path.length - 1]] = Number(raw);
  });
  for (const z of [p.city, p.country]) z.steps = (z.steps || []).filter((s) => s && s.price != null && s.up_to_km != null).sort((a, b) => a.up_to_km - b.up_to_km);
  return p;
}
function tariffBind(t) {
  const check = async () => { const r = await api('tariffs-check', 'POST', { params: tariffRead(t), km: Number($('tk-' + t.id).value.replace(',', '.')), waitMin: Number($('tw-' + t.id).value) }).catch(() => null); $('tr-' + t.id).textContent = r ? [[tr('посадка', 'o‘tirish'), r.boarding], [tr('расстояние', 'masofa'), r.distance], [tr('ожидание', 'kutish'), r.waiting]].filter((x) => x[1]).map((x) => `${x[0]} ${num(x[1])}`).join(' + ') + ` = ${sum(r.total)}${r.minimumApplied ? tr(' (минимальная стоимость)', ' (eng kam narx)') : ''}` : tr('проверьте числа', 'raqamlarni tekshiring'); };
  let h; const later = () => { clearTimeout(h); h = setTimeout(check, 350); };
  document.querySelectorAll(`input[data-t="${t.id}"], #tk-${t.id}, #tw-${t.id}`).forEach((i) => i.addEventListener('input', later)); check();
  if (admin) $('ts-' + t.id).addEventListener('click', async () => { if (!confirm(tr('Сохранить тариф? Новые заказы сразу будут считаться по этим числам.', 'Tarif saqlansinmi? Yangi buyurtmalar darhol shu raqamlar bilan hisoblanadi.'))) return; if (await act(() => api('tariffs/' + t.id, 'POST', { params: tariffRead(t) }), tr('Тариф сохранён', 'Tarif saqlandi'))) section('tar'); });
}

// ---------- атрибуты ----------
async function secAtr(m) {
  const list = await api('attributes-all?serviceId=' + sid).catch(() => []);
  const row = (a) => `<tr data-id="${a.id}" style="${a.active ? '' : 'opacity:.5'}"><th>${esc(a.name)}</th><td><input class="a-uz" value="${esc(a.nameUz || '')}" ${admin ? '' : 'disabled'}></td><td><input class="n a-sum" value="${a.amount || ''}" inputmode="numeric" ${admin ? '' : 'disabled'}></td><td><input class="n a-pct" value="${a.percent || ''}" inputmode="decimal" ${admin ? '' : 'disabled'}></td>
    <td><select class="a-req" ${admin ? '' : 'disabled'}><option value="0" ${a.requiresDriver ? '' : 'selected'}>${tr('доплата: заказ получит любой', 'qo‘shimcha to‘lov: istalgan haydovchi')}</option><option value="1" ${a.requiresDriver ? 'selected' : ''}>${tr('требование: только водитель с этим атрибутом', 'talab: faqat shu atributli haydovchi')}</option></select></td>
    <td><label><input type="checkbox" class="a-act" ${a.active ? 'checked' : ''} ${admin ? '' : 'disabled'}> ${tr('действует', 'amalda')}</label></td><td class="r">${admin ? `<button class="btn line sm a-save">${tr('Сохранить', 'Saqlash')}</button>` : ''}</td></tr>`;
  m.innerHTML = head(tr('Атрибуты заказа', 'Buyurtma atributlari')) + (admin ? `<div class="box" style="display:flex;flex-direction:column;gap:10px"><div class="h">${tr('Новый атрибут', 'Yangi atribut')}</div><div class="gridf">${f(tr('Название (по-русски)', 'Nomi (ruscha)'), 'a-name')}${f(tr('Название по-узбекски', 'Nomi o‘zbekcha'), 'a-nameuz')}${f(tr('Доплата, сум', 'Qo‘shimcha to‘lov, so‘m'), 'a-amount', '', 'inputmode="numeric"')}${f(tr('Доплата, % от суммы', 'Qo‘shimcha to‘lov, %'), 'a-percent', '', 'inputmode="decimal"')}
    <label class="f">${tr('Вид', 'Turi')}<select id="a-kind"><option value="0">${tr('доплата: заказ получит любой водитель', 'qo‘shimcha to‘lov: istalgan haydovchi oladi')}</option><option value="1">${tr('требование: только водитель с этим атрибутом', 'talab: faqat shu atributli haydovchi')}</option></select></label></div><div><button class="btn" id="a-add">${tr('Добавить атрибут', 'Atribut qo‘shish')}</button></div></div>` : '') +
    `<div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:860px"><thead><tr><th>${tr('Название', 'Nomi')}</th><th>${tr('По-узбекски', 'O‘zbekcha')}</th><th style="width:110px">${tr('Сумма', 'Summa')}</th><th style="width:80px">%</th><th>${tr('Вид', 'Turi')}</th><th></th><th></th></tr></thead><tbody>${list.map(row).join('')}</tbody></table></div>
    <div class="mute" style="margin-top:10px">${tr('Название существующего атрибута не меняется: оно записано в заказах. Ненужный атрибут снимите с «действует».', 'Mavjud atribut nomi o‘zgarmaydi: u buyurtmalarda yozilgan. Keraksizini «amalda» belgisidan oling.')}</div></div>`;
  $('a-add')?.addEventListener('click', async () => { if (await act(() => api('attributes-all', 'POST', { serviceId: sid, name: $('a-name').value, nameUz: $('a-nameuz').value, amount: Number($('a-amount').value.replace(/\D/g, '')), percent: Number($('a-percent').value.replace(',', '.')) || 0, requiresDriver: $('a-kind').value === '1' }), tr('Атрибут добавлен', 'Atribut qo‘shildi'))) { cat = await api('catalog'); secAtr(m); } });
  document.querySelectorAll('.a-save').forEach((b) => b.addEventListener('click', async () => { const r = b.closest('tr'); await act(() => api('attributes-all', 'POST', { id: Number(r.dataset.id), serviceId: sid, nameUz: r.querySelector('.a-uz').value, amount: Number(r.querySelector('.a-sum').value.replace(/\D/g, '')), percent: Number(r.querySelector('.a-pct').value.replace(',', '.')) || 0, requiresDriver: r.querySelector('.a-req').value === '1', active: r.querySelector('.a-act').checked }), tr('Сохранено', 'Saqlandi')); cat = await api('catalog'); }));
}

// ---------- клиенты ----------
async function secCli(m) {
  m.innerHTML = head(tr('Клиенты', 'Mijozlar')) + `<div style="display:flex;gap:8px;max-width:420px"><input id="c-q" placeholder="${tr('Имя или телефон', 'Ism yoki telefon')}"><button class="btn sm" id="c-go">${tr('Найти', 'Topish')}</button></div><div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:820px"><thead><tr><th>${tr('Телефон', 'Telefon')}</th><th>${tr('Имя', 'Ism')}</th><th>${tr('Список', 'Ro‘yxat')}</th><th>${tr('Заметка для оператора', 'Operator uchun eslatma')}</th><th class="r">${tr('Заказов', 'Buyurtma')}</th><th class="r">${tr('Потратил', 'Sarflagan')}</th><th>${tr('Последний', 'Oxirgi')}</th><th></th></tr></thead><tbody id="c-body"></tbody></table></div></div>`;
  const cats = [['normal', tr('обычный', 'oddiy')], ['white', tr('белый', 'oq')], ['grey', tr('серый', 'kulrang')], ['black', tr('чёрный: заказы не принимаются', 'qora: buyurtma olinmaydi')]];
  const load = async () => {
    const list = await api(`clients?serviceId=${sid}&q=${encodeURIComponent($('c-q').value)}`).catch(() => []);
    $('c-body').innerHTML = list.map((c) => `<tr data-id="${c.id}"><th>${esc(c.phone)}</th><td><input class="c-name" value="${esc(c.name || '')}"></td><td><select class="c-cat">${cats.map((k) => `<option value="${k[0]}" ${k[0] === c.category ? 'selected' : ''}>${k[1]}</option>`).join('')}</select></td><td><input class="c-note" value="${esc(c.note || '')}"></td><td class="r">${c.done} / ${c.orders}</td><td class="r">${num(c.spent) || 0}</td><td>${c.lastAt ? dm(c.lastAt) : ''}</td><td><button class="btn line sm c-save">${tr('Сохранить', 'Saqlash')}</button></td></tr>`).join('') || `<tr><td colspan="8" class="mute">${tr('Клиентов нет: они появляются с первым заказом.', 'Mijoz yo‘q: ular birinchi buyurtma bilan paydo bo‘ladi.')}</td></tr>`;
    document.querySelectorAll('.c-save').forEach((b) => b.addEventListener('click', () => { const r = b.closest('tr'); act(() => api('clients/' + r.dataset.id, 'POST', { name: r.querySelector('.c-name').value, category: r.querySelector('.c-cat').value, note: r.querySelector('.c-note').value }), tr('Сохранено', 'Saqlandi')); }));
  };
  $('c-go').addEventListener('click', load); $('c-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') load(); }); load();
}

// ---------- адреса ----------
let plcMap, plcMark, plcPick = null;
async function secPlc(m) {
  m.innerHTML = head(tr('Свой справочник адресов', 'O‘z manzillar ma’lumotnomasi')) + `<div class="mute" style="font-size:13px;line-height:1.5;max-width:900px">${tr('Операторы выбирают адрес по первым буквам. Точка на карте запоминается сама, когда оператор первый раз ставит её для этого адреса. Здесь можно загрузить список из Такси Мастер, добавить адрес и поправить точку.', 'Operatorlar manzilni birinchi harflari bo‘yicha tanlaydi. Operator shu manzil uchun nuqtani birinchi marta qo‘yganda u o‘zi eslab qolinadi. Bu yerda Taksi Master ro‘yxatini yuklash, manzil qo‘shish va nuqtani to‘g‘rilash mumkin.')}</div>
    <div style="display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start"><div class="col" style="flex:1 1 420px">
    ${admin ? `<div class="box" style="display:flex;flex-direction:column;gap:10px"><div class="h">${tr('Загрузить список (CSV из Такси Мастер)', 'Ro‘yxat yuklash (Taksi Master CSV)')}</div><input type="file" id="p-file" accept=".csv,.txt"><div class="mute">${tr('Первый столбец: название, пятый: второе название. Уже известные названия не затираются.', 'Birinchi ustun: nomi, beshinchisi: ikkinchi nomi. Mavjud nomlar o‘zgarmaydi.')}</div></div>` : ''}
    <div class="box" style="display:flex;flex-direction:column;gap:10px"><div class="h">${tr('Добавить или поправить адрес', 'Manzil qo‘shish yoki to‘g‘rilash')}</div><div class="grid2">${f(tr('Название', 'Nomi'), 'p-name')}${f(tr('Второе название', 'Ikkinchi nomi'), 'p-alias')}</div><div class="mute" id="p-pt">${tr('Нажмите на карте, чтобы поставить точку', 'Nuqta qo‘yish uchun xaritani bosing')}</div><div><button class="btn" id="p-save">${tr('Сохранить адрес', 'Manzilni saqlash')}</button></div></div>
    <div class="box"><div style="display:flex;gap:8px;margin-bottom:8px"><input id="p-q" placeholder="${tr('Поиск', 'Qidiruv')}"><span class="mute" id="p-n" style="white-space:nowrap;align-self:center"></span></div><div style="max-height:520px;overflow:auto"><table class="t"><thead><tr><th>${tr('Название', 'Nomi')}</th><th>${tr('Точка', 'Nuqta')}</th><th class="r">${tr('Выбран', 'Tanlangan')}</th><th></th></tr></thead><tbody id="p-body"></tbody></table></div></div></div>
    <div class="box" style="flex:1 1 420px;position:sticky;top:10px"><div id="pmap" class="map" style="height:560px"></div></div></div>`;
  plcPick = null; plcMap = makeMap('pmap', (p) => { plcPick = p; if (plcMark) plcMap.removeLayer(plcMark); plcMark = L.marker([p.lat, p.lon], { icon: mkIcon('a') }).addTo(plcMap); $('p-pt').innerHTML = `<b style="color:var(--g)">${tr('Точка поставлена', 'Nuqta qo‘yildi')}</b>`; });
  const load = async () => {
    const list = await api(`places?serviceId=${sid}&all=1&q=${encodeURIComponent($('p-q').value)}`).catch(() => []);
    $('p-n').textContent = `${list.length} · ${tr('с точкой', 'nuqtali')} ${list.filter((p) => p.lat != null).length}`;
    $('p-body').innerHTML = list.map((p) => `<tr class="row" data-id="${p.id}"><th>${esc(p.name)}${p.alias ? `<div class="mute">${esc(p.alias)}</div>` : ''}</th><td>${p.lat != null ? `<span class="pill go">${tr('есть', 'bor')}</span>` : `<span class="pill">${tr('нет', 'yo‘q')}</span>`}</td><td class="r">${p.uses}</td><td class="r">${admin ? `<button class="btn red sm" data-del="${p.id}">×</button>` : ''}</td></tr>`).join('') || `<tr><td colspan="4" class="mute">${tr('Адресов пока нет.', 'Hali manzil yo‘q.')}</td></tr>`;
    document.querySelectorAll('#p-body tr.row').forEach((r) => r.addEventListener('click', (e) => { if (e.target.dataset.del) return; const p = list.find((x) => x.id === Number(r.dataset.id)); $('p-name').value = p.name; $('p-alias').value = p.alias || ''; plcPick = null; if (plcMark) { plcMap.removeLayer(plcMark); plcMark = null; } if (p.lat != null && plcMap) { plcMark = L.marker([p.lat, p.lon], { icon: mkIcon('a') }).addTo(plcMap); plcMap.setView([p.lat, p.lon], 16); } $('p-pt').textContent = tr('Нажмите на карте, чтобы поставить или поправить точку', 'Nuqtani qo‘yish yoki to‘g‘rilash uchun xaritani bosing'); }));
    document.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => { if (!confirm(tr('Удалить адрес из справочника?', 'Manzil o‘chirilsinmi?'))) return; await act(() => api('places-delete', 'POST', { id: Number(b.dataset.del) })); load(); }));
  };
  let h; $('p-q').addEventListener('input', () => { clearTimeout(h); h = setTimeout(load, 250); });
  $('p-save').addEventListener('click', async () => { if (await act(() => api('places', 'POST', { serviceId: sid, name: $('p-name').value, alias: $('p-alias').value || undefined, ...(plcPick || {}), fix: !!plcPick }), tr('Адрес сохранён', 'Manzil saqlandi'))) load(); });
  $('p-file')?.addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const buf = await file.arrayBuffer(); let text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
    if (text.includes('\uFFFD')) text = new TextDecoder('windows-1251').decode(buf); // Такси Мастер сохраняет в кодировке Windows
    const items = text.split(/\r?\n/).slice(1).map((l) => l.split(';')).filter((c) => c[0]?.trim()).map((c) => ({ name: c[0].trim(), kind: (c[1] || '').trim() || undefined, alias: (c[4] || '').trim() || undefined }));
    if (!items.length) return toast(tr('В файле не нашлось адресов', 'Faylda manzil topilmadi'), true);
    if (!confirm(`${tr('Загрузить адресов', 'Yuklanadigan manzillar')}: ${items.length}?`)) return;
    const r = await act(() => api('places-import', 'POST', { serviceId: sid, items })); if (r) { toast(`${tr('Добавлено', 'Qo‘shildi')}: ${r.added}, ${tr('уже были', 'oldin bor edi')}: ${r.skipped}`); load(); }
  });
  load();
}

// ---------- сотрудники ----------
async function secStf(m) {
  if (!admin) { m.innerHTML = head(tr('Операторы и роли', 'Operatorlar va rollar')) + onlyAdmin(); return; }
  const st = await api('staff').catch(() => []);
  const roles = { admin: tr('Администратор', 'Administrator'), operator: tr('Оператор', 'Operator'), partner: tr('Партнёр', 'Hamkor') };
  m.innerHTML = head(tr('Операторы и роли', 'Operatorlar va rollar')) + `<div class="box" style="display:flex;flex-direction:column;gap:10px"><div class="h">${tr('Новый сотрудник', 'Yangi xodim')}</div><div class="gridf">${f(tr('Логин', 'Login'), 's-login', '', 'autocapitalize="off"')}${f(tr('Имя', 'Ism'), 's-name')}<label class="f">${tr('Роль', 'Rol')}<select id="s-role"><option value="operator">${tr('Оператор: принимает заказы', 'Operator: buyurtma qabul qiladi')}</option><option value="partner">${tr('Партнёр: только смотрит свою службу', 'Hamkor: faqat o‘z xizmatini ko‘radi')}</option><option value="admin">${tr('Администратор: всё', 'Administrator: hammasi')}</option></select></label>${f(tr('Пароль (от 8 символов)', 'Parol (8 belgidan)'), 's-pass', '', 'autocomplete="off"')}</div><div><button class="btn" id="s-go">${tr('Завести сотрудника', 'Xodim qo‘shish')}</button></div></div>
    <div class="box"><table class="t"><thead><tr><th>${tr('Логин', 'Login')}</th><th>${tr('Имя', 'Ism')}</th><th>${tr('Роль', 'Rol')}</th><th>${tr('Состояние', 'Holat')}</th><th></th></tr></thead><tbody>${st.map((x) => `<tr><th>${esc(x.login)}</th><td>${esc(x.full_name)}</td><td>${roles[x.role] || esc(x.role)}</td><td><span class="pill ${x.active ? 'go' : 'bad'}">${x.active ? tr('работает', 'ishlaydi') : tr('отключён', 'o‘chirilgan')}</span></td><td class="r" style="white-space:nowrap"><button class="btn line sm" data-spw="${x.id}">${tr('Новый пароль', 'Yangi parol')}</button> ${x.id === me.id ? '' : `<button class="btn ${x.active ? 'red' : 'line'} sm" data-sact="${x.id}" data-on="${x.active ? 0 : 1}">${x.active ? tr('Отключить', 'O‘chirish') : tr('Включить', 'Yoqish')}</button>`}</td></tr>`).join('')}</tbody></table></div>`;
  $('s-go').addEventListener('click', async () => { if (await act(() => api('staff', 'POST', { login: $('s-login').value, role: $('s-role').value, fullName: $('s-name').value, password: $('s-pass').value, serviceId: sid }), tr('Сотрудник заведён', 'Xodim qo‘shildi'))) secStf(m); });
  document.querySelectorAll('[data-spw]').forEach((b) => b.addEventListener('click', async () => { const v = prompt(tr('Новый пароль (от 8 символов)', 'Yangi parol (8 belgidan)')); if (v) await act(() => api('staff/' + b.dataset.spw, 'POST', { password: v }), tr('Пароль изменён, прежние входы закрыты', 'Parol o‘zgardi, avvalgi kirishlar yopildi')); }));
  document.querySelectorAll('[data-sact]').forEach((b) => b.addEventListener('click', async () => { if (await act(() => api('staff/' + b.dataset.sact, 'POST', { active: b.dataset.on === '1' }), tr('Сохранено', 'Saqlandi'))) secStf(m); }));
}

// ---------- отчёты ----------
function secRep(m) {
  m.innerHTML = head(tr('Отчёт по водителям за день', 'Haydovchilar bo‘yicha kunlik hisobot')) + dateBar('rd') + `<div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:680px"><thead><tr><th>${tr('Позывной', 'Chaqiruv')}</th><th>${tr('Водитель', 'Haydovchi')}</th><th class="r">${tr('Часов на линии', 'Liniyada soat')}</th><th class="r">${tr('Выполнил', 'Bajardi')}</th><th class="r">${tr('Оборот', 'Aylanma')}</th><th class="r">${tr('Предложено', 'Taklif')}</th><th class="r">${tr('Принял', 'Qabul')}</th><th class="r">${tr('Отказался', 'Rad')}</th><th class="r">${tr('Пропустил', 'O‘tkazdi')}</th></tr></thead><tbody id="repBody"></tbody></table></div></div>`;
  const load = async () => { const d = await api(`reports/drivers?serviceId=${sid}&date=${$('rd').value}`).catch((e) => (toast(e.message, true), null)); if (!d) return; $('repBody').innerHTML = d.drivers.map((r) => `<tr><th>${esc(r.callsign || '')}</th><td>${esc(r.name)}</td><td class="r">${String(r.onlineHours).replace('.', ',')}</td><td class="r">${r.done}</td><td class="r">${num(r.total) || 0}</td><td class="r">${r.offered}</td><td class="r">${r.accepted}</td><td class="r">${r.refused}</td><td class="r">${r.missed}</td></tr>`).join('') || `<tr><td colspan="9" class="mute">${tr('Нет данных.', 'Ma’lumot yo‘q.')}</td></tr>`; };
  $('rd-go').addEventListener('click', load); load();
}

// ---------- журнал ----------
async function secLog(m) {
  if (!admin) { m.innerHTML = head(tr('Журнал действий', 'Amallar jurnali')) + onlyAdmin(); return; }
  const a = await api('audit?limit=300').catch(() => []);
  const ACT = { order_cancel: tr('Отмена заказа', 'Buyurtmani bekor qilish'), order_assign: tr('Ручное назначение', 'Qo‘lda tayinlash'), balance_topup: tr('Пополнение баланса', 'Balans to‘ldirish'), balance_payout: tr('Выплата', 'To‘lov'), balance_fine: tr('Штраф', 'Jarima'), balance_bonus: tr('Премия', 'Mukofot'), balance_manual: tr('Ручная правка баланса', 'Balansni qo‘lda tuzatish'), driver_groups: tr('Группы водителя', 'Haydovchi guruhlari'), tariff_save: tr('Изменение тарифа', 'Tarif o‘zgarishi'), payment_confirmed: tr('Оплата картой подтверждена', 'Karta to‘lovi tasdiqlandi'), driver_create: tr('Новый водитель', 'Yangi haydovchi'), driver_update: tr('Правка карточки водителя', 'Haydovchi kartochkasi tahriri'), attribute_save: tr('Правка атрибута', 'Atribut tahriri'), client_save: tr('Правка клиента', 'Mijoz tahriri'), places_import: tr('Загрузка адресов', 'Manzillar yuklandi'), staff_save: tr('Правка сотрудника', 'Xodim tahriri') };
  const ENT = { order: tr('заказ', 'buyurtma'), driver: tr('водитель', 'haydovchi'), tariff: tr('тариф', 'tarif'), client: tr('клиент', 'mijoz'), staff: tr('сотрудник', 'xodim'), attribute: tr('атрибут', 'atribut'), place: tr('адреса', 'manzillar') };
  m.innerHTML = head(tr('Журнал действий', 'Amallar jurnali')) + `<div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:560px"><thead><tr><th>${tr('Когда', 'Qachon')}</th><th>${tr('Кто', 'Kim')}</th><th>${tr('Действие', 'Amal')}</th><th>${tr('Над чем', 'Nima ustida')}</th><th>${tr('Подробности', 'Tafsilot')}</th></tr></thead><tbody>${a.map((r) => `<tr><th>${dm(r.at)}</th><td>${r.actorKind === 'staff' ? tr('сотрудник ', 'xodim ') + r.actorId : esc(r.actorKind)}</td><td>${ACT[r.action] || esc(r.action)}</td><td>${ENT[r.entity] || esc(r.entity)} ${r.entityId ?? ''}</td><td class="mute">${esc(r.action === 'tariff_save' ? tr('прежние и новые числа сохранены', 'eski va yangi raqamlar saqlangan') : Object.entries(r.details || {}).map(([k, v]) => k + ': ' + (typeof v === 'object' ? JSON.stringify(v) : v)).join(', '))}</td></tr>`).join('') || `<tr><td colspan="5" class="mute">${tr('Записей пока нет.', 'Hali yozuv yo‘q.')}</td></tr>`}</tbody></table></div></div>`;
}
