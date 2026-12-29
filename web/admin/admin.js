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
  if (s === 'tar') return secTar(m);
  if (s === 'grp') return secGrp(m);
  if (s === 'set') return secSet(m);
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
    const [d, drivers] = await Promise.all([api(`reports/daily?serviceId=${sid}&date=${$('sd').value}`).catch((e) => (toast(e.message, true), null)), api('drivers?serviceId=' + sid).catch(() => [])]); if (!d || !$('sumBody')) return;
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
  m.innerHTML = head(tr('Журнал заказов', 'Buyurtmalar jurnali')) + dateBar('od') + '<div id="ordBody"></div>';
  const load = async () => { const list = await api(`orders-by-date?serviceId=${sid}&date=${$('od').value}`).catch((e) => (toast(e.message, true), [])); if ($('ordBody')) ordTable($('ordBody'), list, S, load); };
  $('od-go').addEventListener('click', load); load();
}
function ordTable(box, list, S, reload) {
  const done = list.filter((o) => o.state === 'done');
  const src = { phone: tr('телефон', 'telefon'), app: tr('приложение', 'ilova'), street: tr('с бордюра', 'yo‘ldan'), partner: tr('партнёр', 'hamkor'), ivr: tr('автоответчик', 'avtojavob') };
  box.innerHTML = `<div class="mute" style="margin:4px 0 10px;font-size:13px">${tr('Всего', 'Jami')}: ${list.length} · ${tr('выполнено', 'bajarildi')}: ${done.length} · ${tr('на сумму', 'summasi')}: ${sum(done.reduce((a, o) => a + (o.total || 0), 0))} · ${tr('на проверку', 'tekshiruvga')}: ${list.filter((o) => o.needsReview).length}</div><div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:860px"><thead><tr><th>№</th><th>${tr('Создан', 'Yaratilgan')}</th><th>${tr('Клиент', 'Mijoz')}</th><th>${tr('Маршрут', 'Yo‘nalish')}</th><th>${tr('Водитель', 'Haydovchi')}</th><th>${tr('Состояние', 'Holat')}</th><th class="r">${tr('Км', 'Km')}</th><th class="r">${tr('Сумма', 'Summa')}</th></tr></thead><tbody>${list.map((o) => `<tr><th>${o.id}</th><td>${dm(o.createdAt)}</td><td>${esc(o.client.name || '')}<div class="mute">${esc(o.client.phone)}</div></td><td>${esc(o.pickup.text)}${o.destination ? ' → ' + esc(o.destination.text) : ''}</td><td>${o.driver ? esc((o.driver.callsign || '') + ' ' + o.driver.name) : ''}</td><td><span class="pill ${CLS[o.state] || ''}">${S[o.state] || o.state}</span><div class="mute">${src[o.source] || esc(o.source)}${o.continuesOrderId ? ' · ' + tr('продолжение №', 'davomi №') + o.continuesOrderId : ''}${o.pickupAt ? ' · ' + tr('ко времени', 'vaqtga') + ' ' + dm(o.pickupAt) : ''}</div>${o.cancelReason ? `<div class="mute">${esc(o.cancelReason)}</div>` : ''}${o.needsReview ? `<div class="mute" style="color:var(--redd)">${esc((o.reviewReasons || []).join(', ') || tr('на проверку', 'tekshiruvga'))}</div><button class="btn sm" data-rev="${o.id}" style="margin-top:4px">${tr('Проверено', 'Tekshirildi')}</button>` : ''}</td><td class="r">${o.meter?.totalKm != null ? Number(o.meter.totalKm).toFixed(1) : ''}</td><td class="r">${num(o.total)}</td></tr>`).join('') || `<tr><td colspan="8" class="mute">${tr('Заказов нет.', 'Buyurtma yo‘q.')}</td></tr>`}</tbody></table></div></div>`;
  box.querySelectorAll('[data-rev]').forEach((b) => b.addEventListener('click', async () => { if (await act(() => api(`orders/${b.dataset.rev}/review-done`, 'POST', {}), tr('Отметка снята', 'Belgi olindi'))) reload(); }));
}

// ---------- водители ----------
let drvList = [], attrList = [];
async function secDrv(m, editId) {
  [drvList, attrList] = await Promise.all([api('drivers-full?serviceId=' + sid).catch(() => []), api('attributes-all?serviceId=' + sid).catch(() => [])]);
  if (cur !== 'drv') return;
  const lab = { free: tr('свободен', 'bo‘sh'), busy: tr('на заказе', 'buyurtmada'), offline: tr('не на линии', 'liniyada emas'), off: tr('отключён', 'o‘chirilgan') };
  m.innerHTML = head(tr('Водители и машины', 'Haydovchilar va mashinalar'), `${svcName()} · ${tr('всего', 'jami')} ${drvList.length}`) +
    (admin ? `<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="d-new">${tr('+ Новый водитель', '+ Yangi haydovchi')}</button><button class="btn line" id="d-imp">${tr('Загрузить из файла', 'Fayldan yuklash')}</button></div>` : '') + '<div id="d-form"></div>' +
    `<div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:820px"><thead><tr><th>${tr('Позывной', 'Chaqiruv')}</th><th>${tr('Водитель', 'Haydovchi')}</th><th>${tr('Машина', 'Mashina')}</th><th>${tr('Документы', 'Hujjatlar')}</th><th>${tr('Группа и атрибуты', 'Guruh va atributlar')}</th><th>${tr('Состояние', 'Holat')}</th><th class="r">${tr('Баланс', 'Balans')}</th><th></th></tr></thead><tbody>${drvList.map((d) => `<tr style="${d.active ? '' : 'opacity:.55'}"><th>${esc(d.callsign || '')}</th><td>${esc(d.fullName)}<div class="mute">${esc(d.phone)}</div></td>
      <td>${esc([d.carBrand, d.carModel].filter(Boolean).join(' ') || d.car || '')}<div class="mute">${esc([d.carColor, d.carPlate, d.carYear].filter(Boolean).join(' · '))}</div></td>
      <td>${docPill(tr('права', 'guvohnoma'), d.licenceUntil)}${docPill(tr('лицензия', 'litsenziya'), d.taxiLicenceUntil)}${docPill(tr('страховка', 'sug‘urta'), d.insuranceUntil)}${!d.licenceNo && !d.taxiLicenceNo ? `<span class="mute">${tr('не заполнены', 'to‘ldirilmagan')}</span>` : ''}</td>
      <td>${esc(d.group)}<div class="mute">${esc(d.attributes.join(', '))}</div></td><td><span class="pill ${d.status === 'free' ? 'go' : d.status === 'off' ? 'bad' : ''}">${lab[d.status]}</span>${d.active && !d.hasPassword ? ` <span class="pill warn" title="${tr('Пароль не выдан: войти в Tarvuz Pro водитель не может', 'Parol berilmagan: haydovchi Tarvuz Pro ga kira olmaydi')}">${tr('нет пароля', 'parol yo‘q')}</span>` : ''}</td>
      <td class="r" style="${d.balance < 0 ? 'color:var(--redd);font-weight:700' : ''}">${num(d.balance) || 0}</td>
      <td class="r" style="white-space:nowrap"><button class="btn line sm" data-money="${d.id}">${tr('Баланс', 'Balans')}</button>${admin ? ` <button class="btn line sm" data-edit="${d.id}">${tr('Карточка', 'Kartochka')}</button>` : ''}</td></tr>`).join('') || `<tr><td colspan="8" class="mute">${tr('Водителей пока нет.', 'Hali haydovchi yo‘q.')}</td></tr>`}</tbody></table></div></div>`;
  $('d-new')?.addEventListener('click', () => drvForm(null));
  $('d-imp')?.addEventListener('click', drvImport);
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
  api(`drivers/${d.id}/ledger`).then((l) => { if ($('m-led')) $('m-led').innerHTML = `<b>${tr('Последние операции', 'Oxirgi amallar')}:</b><br>` + (l || []).slice(0, 12).map((x) => `${dm(x.at)} · ${esc(x.kind)}${x.orderId ? ' №' + x.orderId : ''} · ${x.amount > 0 ? '+' : ''}${num(x.amount)}${x.note ? ' · ' + esc(x.note) : ''}`).join('<br>'); }).catch(() => {});
}
function drvForm(d) {
  const v = d || { attributes: [], extraGroupIds: [], active: true, groupId: cat.groups[0]?.id };
  const groups = cat.groups;
  $('d-form').innerHTML = `<div class="box" style="display:flex;flex-direction:column;gap:10px;border:2px solid var(--g)"><div class="h">${d ? tr('Карточка водителя', 'Haydovchi kartochkasi') + ': ' + esc(d.fullName) : tr('Новый водитель', 'Yangi haydovchi')}</div>
    <div class="sec">${tr('Водитель', 'Haydovchi')}</div>
    <div class="gridf">${f(tr('Фамилия, имя', 'Familiya, ism'), 'd-name', v.fullName)}${f(tr('Телефон (это логин в Tarvuz Pro)', 'Telefon (Tarvuz Pro uchun login)'), 'd-phone', v.phone || '+998', 'inputmode="tel"')}${f(tr('Позывной', 'Chaqiruv raqami'), 'd-call', v.callsign)}
      ${f(d ? tr('Новый пароль (пусто: не менять)', 'Yangi parol (bo‘sh: o‘zgarmaydi)') : tr('Пароль (от 8 символов)', 'Parol (8 belgidan)'), 'd-pass', '', 'autocomplete="off"')}
      <label class="f">${tr('Группа (тариф)', 'Guruh (tarif)')}<select id="d-group">${groups.map((g) => `<option value="${g.id}" ${g.id === v.groupId ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select></label>${f(tr('Приоритет (больше: заказы раньше)', 'Ustuvorlik (katta: buyurtma oldin)'), 'd-prio', v.priority ?? 0, 'inputmode="numeric"')}</div>
    ${groups.length > 1 ? `<div class="mute">${tr('Классы ниже своего водитель включает сам в приложении. Здесь открывают остальные', 'O‘z sinfidan pastini haydovchi ilovada o‘zi yoqadi. Bu yerda qolganlari ochiladi')}:</div><div style="display:flex;gap:8px;flex-wrap:wrap">${groups.map((g) => `<label class="chip" data-lv="${g.level}"><input type="checkbox" class="d-xg" value="${g.id}" ${v.extraGroupIds.includes(g.id) ? 'checked' : ''}> ${esc(g.name)}</label>`).join('')}</div>` : ''}
    <div class="sec">${tr('Доставка Tarvuz Go', 'Tarvuz Go yetkazib berish')}</div>
    <label class="chip" style="align-self:flex-start"><input type="checkbox" id="d-cour" ${v.courierAccess ? 'checked' : ''}> ${tr('Разрешить брать заказы доставки', 'Yetkazib berish buyurtmalarini olishga ruxsat')}</label>
    <div class="mute">${tr('Водитель сам включает и выключает доставку в профиле. Ещё ему нужна карточка курьера в админке доставки с тем же телефоном и паролем', 'Haydovchi yetkazib berishni profilda o‘zi yoqadi. Yana unga yetkazib berish adminkasida shu telefon va parol bilan kuryer kartochkasi kerak')}: <a href="https://admin.tarvuzgo.uz/couriers" target="_blank" rel="noopener">admin.tarvuzgo.uz</a>.${v.courierOn ? ' <b style="color:var(--g)">' + tr('Сейчас включена.', 'Hozir yoqilgan.') + '</b>' : ''}</div>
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
  // своя группа и классы ниже неё водителю открыты и так: показываются только те, что решает администратор
  const upper = () => { const own = groups.find((g) => g.id === Number($('d-group').value)); document.querySelectorAll('.d-xg').forEach((x) => { const show = Number(x.value) !== own?.id && (Number(x.closest('label').dataset.lv) >= (own?.level ?? 0) || v.extraGroupIds.includes(Number(x.value))); x.closest('label').style.display = show ? '' : 'none'; if (!show) x.checked = false; }); };
  $('d-group').addEventListener('change', upper); upper();
  $('d-x').addEventListener('click', () => ($('d-form').innerHTML = ''));
  $('d-save').addEventListener('click', async () => {
    const body = { serviceId: sid, fullName: $('d-name').value, phone: $('d-phone').value, callsign: $('d-call').value, password: $('d-pass').value || undefined, groupId: Number($('d-group').value), priority: Number($('d-prio').value) || 0,
      extraGroupIds: [...document.querySelectorAll('.d-xg:checked')].map((x) => Number(x.value)), courierAccess: $('d-cour').checked, licenceNo: $('d-lic').value, licenceUntil: $('d-licu').value, taxiLicenceNo: $('d-tl').value, taxiLicenceUntil: $('d-tlu').value,
      carBrand: $('d-brand').value, carModel: $('d-model').value, carColor: $('d-color').value, carPlate: $('d-plate').value, carYear: $('d-year').value, techPassport: $('d-tp').value, insuranceUntil: $('d-ins').value,
      attributes: [...document.querySelectorAll('.d-at:checked')].map((x) => x.value), note: $('d-note').value, active: d ? $('d-active').checked : true };
    if (await act(() => api(d ? 'drivers-full/' + d.id : 'drivers-full', 'POST', body), d ? tr('Карточка сохранена', 'Kartochka saqlandi') : tr('Водитель заведён: вход в Tarvuz Pro по телефону и паролю', 'Haydovchi qo‘shildi: Tarvuz Pro ga telefon va parol bilan kiradi'))) secDrv($('admain'));
  });
  // пароль из восьми случайных цифр: его видит только тот, кто сейчас за этим экраном, и сам сообщает водителю
  const gen = document.createElement('button');
  gen.className = 'btn line sm'; gen.type = 'button'; gen.style.marginTop = '4px'; gen.textContent = tr('Придумать пароль', 'Parol o‘ylab topish');
  gen.addEventListener('click', () => { const a = new Uint32Array(8); crypto.getRandomValues(a); $('d-pass').value = [...a].map((n) => n % 10).join(''); toast(tr('Пароль в поле. Сохраните карточку и сообщите его водителю.', 'Parol maydonda. Kartochkani saqlang va haydovchiga ayting.')); });
  $('d-pass').parentElement.appendChild(gen);
}

/** Разбор таблицы с разделителем «;» (так сохраняет Такси Мастер); кавычки и точки с запятой внутри них учитываются. */
function parseTable(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ';') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}
/** Водители из выгрузки справочника «Экипажи» Такси Мастер. Пароли и заметки с паролями в файл не входят и не читаются. */
function driversFromTable(rows) {
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...names) => { for (const n of names) { const i = head.findIndex((h) => h === n); if (i >= 0) return i; } return -1; };
  const c = { call: col('позывной'), name: col('водитель', 'фио', 'ф.и.о.'), car: col('автомобиль'), group: col('группа экипажа', 'группа'), phone: col('основной телефон водителя', 'телефон'), prio: col('статический приоритет'), did: col('ид водителя'), cid: col('ид автомобиля') };
  if (c.name < 0 || c.phone < 0) return null;
  const v = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
  return rows.slice(1).map((r, i) => {
    // машина в Такси Мастер записана как «код [марка модель] (цвет) госномер»
    const m = /^\s*(\S+)\s*\[(.*?)\]\s*\((.*?)\)\s*(.*)$/.exec(v(r, c.car));
    const mm = m ? m[2].trim().split(/\s+/) : [];
    const ids = [v(r, c.did) && `водитель ${v(r, c.did)}`, v(r, c.cid) && `машина ${v(r, c.cid)}`].filter(Boolean).join(', ');
    return { row: i + 2, callsign: v(r, c.call), fullName: v(r, c.name), phone: v(r, c.phone), group: v(r, c.group), priority: Number(v(r, c.prio)) || 0,
      carBrand: mm[0] || '', carModel: m ? mm.slice(1).join(' ') : v(r, c.car), carColor: m ? m[3].trim() : '', carPlate: m ? m[4].trim() : '', note: ids ? `Такси Мастер: ${ids}` : '' };
  }).filter((d) => d.fullName || d.phone);
}
function drvImport() {
  const groups = cat.groups;
  $('d-form').innerHTML = `<div class="box" style="display:flex;flex-direction:column;gap:10px;border:2px solid var(--g)"><div class="h">${tr('Загрузить водителей из файла', 'Haydovchilarni fayldan yuklash')}</div>
    <div class="mute" style="line-height:1.5">${tr('Подходит выгрузка справочника «Экипажи» из Такси Мастер (кнопка Excel, файл CSV) со столбцами: Позывной, Водитель, Автомобиль, Группа экипажа, Основной телефон водителя. Сначала показывается, что будет загружено; ничего не записывается, пока вы не нажмёте «Загрузить». Пароли не переносятся: каждому водителю пароль выдаётся в его карточке.', 'Taksi Masterdagi «Ekipajlar» ma’lumotnomasi yuklamasi (Excel tugmasi, CSV fayl) mos keladi. Ustunlar: Позывной, Водитель, Автомобиль, Группа экипажа, Основной телефон водителя. Avval nima yuklanishi ko‘rsatiladi; «Yuklash» bosilmaguncha hech narsa yozilmaydi. Parollar ko‘chirilmaydi: har bir haydovchiga parol uning kartochkasida beriladi.')}</div>
    <div class="gridf"><label class="f">${tr('Файл', 'Fayl')}<input type="file" id="di-file" accept=".csv,.txt"></label><label class="f">${tr('Группа для тех, чьей группы у нас нет', 'Guruhi bizda yo‘q bo‘lganlar uchun guruh')}<select id="di-group"><option value="">${tr('не загружать таких', 'bundaylarni yuklamaslik')}</option>${groups.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></label></div>
    <div id="di-out"></div>
    <div style="display:flex;gap:8px"><button class="btn" id="di-go" style="display:none"></button><button class="btn line" id="di-x">${tr('Закрыть', 'Yopish')}</button></div></div>`;
  $('d-form').scrollIntoView({ behavior: 'smooth' });
  $('di-x').addEventListener('click', () => ($('d-form').innerHTML = ''));
  let items = null;
  const send = (dryRun) => api('drivers-import', 'POST', { serviceId: sid, defaultGroupId: Number($('di-group').value) || undefined, dryRun, items });
  const check = async () => {
    if (!items) return;
    const r = await act(() => send(true)); if (!r) return;
    $('di-out').innerHTML = `<div style="display:flex;gap:18px;flex-wrap:wrap;font-size:14px;margin:4px 0 8px"><div>${tr('В файле', 'Faylda')}: <b>${r.total}</b></div><div>${tr('Будет добавлено', 'Qo‘shiladi')}: <b style="color:var(--g)">${r.added}</b>${Object.keys(r.perGroup).length ? ` (${Object.entries(r.perGroup).map(([k, n]) => `${esc(k)}: ${n}`).join(', ')})` : ''}</div><div>${tr('Уже есть', 'Allaqachon bor')}: <b>${r.exists}</b></div><div>${tr('Не пройдут', 'O‘tmaydi')}: <b style="color:${r.problems.length ? 'var(--redd)' : 'inherit'}">${r.problems.length}</b></div></div>` +
      (r.problems.length ? `<div style="max-height:260px;overflow:auto"><table class="t"><thead><tr><th>${tr('Строка файла', 'Fayl qatori')}</th><th>${tr('Позывной', 'Chaqiruv')}</th><th>${tr('Что не так', 'Muammo')}</th></tr></thead><tbody>${r.problems.map((p) => `<tr><td>${p.row}</td><td>${esc(p.callsign || '')}</td><td>${esc(p.reason)}</td></tr>`).join('')}</tbody></table></div>` : '');
    const go = $('di-go'); go.style.display = r.added ? '' : 'none'; go.textContent = `${tr('Загрузить', 'Yuklash')}: ${r.added}`;
  };
  $('di-group').addEventListener('change', check);
  $('di-file').addEventListener('change', async (e) => {
    const file = e.target.files[0]; items = null; $('di-go').style.display = 'none'; $('di-out').innerHTML = ''; if (!file) return;
    if (file.size > 3e6) return toast(tr('Файл слишком большой для списка водителей', 'Fayl haydovchilar ro‘yxati uchun juda katta'), true);
    const buf = await file.arrayBuffer(); let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1251').decode(buf); } // Такси Мастер сохраняет в кодировке Windows
    const rows = parseTable(text.replace(/^\uFEFF/, ''));
    const list = rows.length > 1 ? driversFromTable(rows) : null;
    if (!list) return toast(tr('В файле нет столбцов «Водитель» и «Основной телефон водителя»', 'Faylda «Водитель» va «Основной телефон водителя» ustunlari yo‘q'), true);
    if (!list.length) return toast(tr('В файле не нашлось водителей', 'Faylda haydovchi topilmadi'), true);
    if (list.length > 2000) return toast(tr('В файле больше 2000 строк: разделите его', 'Faylda 2000 dan ortiq qator: bo‘lib yuklang'), true);
    items = list; check();
  });
  $('di-go').addEventListener('click', async () => {
    if (!items || !confirm(tr('Загрузить водителей в службу? Пароли им потом выдаются в карточках.', 'Haydovchilar xizmatga yuklansinmi? Parollar keyin kartochkalarda beriladi.'))) return;
    const r = await act(() => send(false)); if (!r) return;
    toast(`${tr('Добавлено водителей', 'Qo‘shilgan haydovchilar')}: ${r.added}. ${tr('Выдайте пароли в карточках.', 'Kartochkalarda parol bering.')}`);
    secDrv($('admain'));
  });
}

// ---------- тарифы ----------
const stepRows = {};
const kmPrices = (z) => [...(z.steps || []).map((x) => num(x.price)), num(z.price_after)].filter((x, i, a) => i === 0 || x !== a[i - 1]).join(' → ');
const zoneLine = (z) => `${tr('мин.', 'min.')} ${num(z.min_cost) || 0}, ${tr('посадка', 'o‘tirish')} ${num(z.boarding) || 0}, ${tr('км', 'km')} ${kmPrices(z) || 0}${z.included_km >= 0.1 ? `, ${tr('включено', 'kiritilgan')} ${String(z.included_km).replace('.', ',')} ${tr('км', 'km')}` : ''}`;
/** Предупреждение у тарифа, перенесённого из Такси Мастер: чего свой таксометр не считает и что расчёт не сверен. */
function tmWarn(p) {
  if (!p.tm_unverified && !p.tm_not_counted) return '';
  const nc = p.tm_not_counted || [];
  return `<div style="border:2px solid ${nc.length ? 'var(--redd)' : '#E0A800'};border-radius:10px;padding:10px 12px;font-size:13px;line-height:1.55">
    ${nc.length ? `<b style="color:var(--redd)">${tr('В Такси Мастер у этого тарифа есть то, чего свой таксометр пока не считает:', 'Taksi Masterda bu tarifda o‘z taksometrimiz hali hisoblamaydigan narsalar bor:')}</b><br>${nc.map((x) => '• ' + esc(x)).join('<br>')}<br>` : ''}
    ${tr('Числа перенесены из Такси Мастер как есть. Расчёт по этому тарифу с чеками Такси Мастер не сверялся: поездок по нему в декабре не было. Перед запуском сделайте одну контрольную поездку с TMDriver и Tarvuz Pro.', 'Raqamlar Taksi Masterdan o‘zgarishsiz ko‘chirildi. Bu tarif bo‘yicha hisob Taksi Master cheklari bilan solishtirilmagan: dekabrda u bo‘yicha safar bo‘lmagan. Ishga tushirishdan oldin TMDriver va Tarvuz Pro bilan bitta nazorat safarini qiling.')}
    ${(p.tm_notes || []).length ? `<div class="mute" style="margin-top:6px">${p.tm_notes.map((x) => esc(x)).join('<br>')}</div>` : ''}</div>`;
}
function tariffBox(t) {
  const p = t.params, ro = admin ? '' : 'disabled', st = (z, i, k) => (z.steps?.[i]?.[k] ?? '');
  const inp = (path, v) => `<input class="n" data-t="${t.id}" data-p="${path}" value="${v ?? ''}" inputmode="decimal" ${ro}>`;
  const two = (label, path) => `<tr><th>${label}</th><td>${inp('city.' + path, p.city[path])}</td><td>${inp('country.' + path, p.country[path])}</td></tr>`;
  const cell = (z, i) => `<div style="display:flex;gap:6px;align-items:center">${inp(`${z}.steps.${i}.price`, st(p[z], i, 'price'))}<span class="mute">${tr('до', 'gacha')}</span>${inp(`${z}.steps.${i}.up_to_km`, st(p[z], i, 'up_to_km'))}<span class="mute">${tr('км', 'km')}</span></div>`;
  const step = (i) => `<tr><th>${tr('Цена км, ступень', 'Km narxi, bosqich')} ${i + 1}</th><td>${cell('city', i)}</td><td>${cell('country', i)}</td></tr>`;
  // ступеней столько, сколько задано в тарифе (не меньше двух, не больше пяти, как в Такси Мастер)
  const rows = Math.min(5, Math.max(2, stepRows[t.id] || 0, (p.city.steps || []).length, (p.country.steps || []).length));
  stepRows[t.id] = rows;
  const ns = (p.time_surcharges || [])[0];
  const lf = (label, path, v) => `<label class="f">${label}${inp(path, v)}</label>`;
  const chk = (label, path, on) => `<label class="chip"><input type="checkbox" data-tb="${t.id}" data-p="${path}" ${on ? 'checked' : ''} ${ro}> ${label}</label>`;
  return `<div style="display:flex;flex-direction:column;gap:14px;padding:0 16px 16px"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px"><div style="font-size:16px;font-weight:700">${tr('Тариф', 'Tarif')} «${esc(p.name || t.name)}»</div>${admin ? `<button class="btn" id="ts-${t.id}">${tr('Сохранить', 'Saqlash')}</button>` : `<span class="mute">${tr('менять тариф может администратор', 'tarifni administrator o‘zgartiradi')}</span>`}</div>
    ${tmWarn(p)}
    <div style="overflow-x:auto"><table class="t" style="min-width:520px"><thead><tr><th style="width:34%">${tr('Параметр', 'Ko‘rsatkich')}</th><th style="width:33%">${tr('По городу', 'Shahar ichida')}</th><th style="width:33%">${tr('За городом', 'Shahar tashqarisida')}</th></tr></thead><tbody>
    ${two(tr('Минимальная стоимость', 'Eng kam narx'), 'min_cost')}${two(tr('Посадка', 'O‘tirish'), 'boarding')}${two(tr('Км включено в посадку', 'O‘tirishga kiritilgan km'), 'included_km')}${Array.from({ length: rows }, (_, i) => step(i)).join('')}${two(tr('Цена км далее', 'Keyingi km narxi'), 'price_after')}</tbody></table></div>
    ${admin && rows < 5 ? `<div><button class="btn line sm" id="tstep-${t.id}">${tr('+ ещё ступень цены км', '+ yana km narxi bosqichi')}</button></div>` : ''}
    <div class="gridf">${lf(tr('Бесплатное ожидание, мин', 'Bepul kutish, daq'), 'free_wait_min', p.free_wait_min)}${lf(tr('Минута ожидания, сум', 'Kutish daqiqasi, so‘m'), 'wait_price_min', p.wait_price_min)}${lf(tr('Минута остановки, сум', 'To‘xtash daqiqasi, so‘m'), 'stop_price_min', p.stop_price_min)}${lf(tr('Минута простоя, сум', 'Turish daqiqasi, so‘m'), 'idle_price_min', p.idle_price_min ?? 0)}${lf(tr('Округление до, сум', 'Yaxlitlash, so‘m'), 'round_to', p.round_to)}
    ${ns ? lf(`${esc(ns.name)} ${esc(ns.from)}–${esc(ns.to)}, ${tr('сум', 'so‘m')}`, 'time_surcharges.0.amount', ns.amount) : ''}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">${chk(tr('Округлять вверх (иначе до ближайшего)', 'Yuqoriga yaxlitlash (aks holda eng yaqiniga)'), 'round_up', p.round_up !== false)}${chk(tr('Ожидание входит в минимальную стоимость', 'Kutish eng kam narxga kiradi'), 'wait_in_minimum', p.wait_in_minimum !== false)}</div>
    <div class="sec">${tr('Черта города', 'Shahar chegarasi')}</div>
    <div class="mute" style="line-height:1.5">${tr('Нажимайте на карте по кругу вдоль границы города. Внутри границы действуют городские цены, снаружи загородные. Без границы вся поездка считается по городу. Граница сохраняется вместе с тарифом.', 'Xaritada shahar chegarasi bo‘ylab aylanib bosing. Chegara ichida shahar narxlari, tashqarisida shahar tashqarisi narxlari amal qiladi. Chegarasiz butun safar shahar ichida hisoblanadi. Chegara tarif bilan birga saqlanadi.')}</div>
    <div id="tb-map-${t.id}" class="map" style="height:400px"></div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="mute" id="tb-n-${t.id}" style="flex:1"></span>${admin ? `<button class="btn line sm" id="tb-edit-${t.id}">${tr('Править границу', 'Chegarani tahrirlash')}</button><button class="btn line sm" id="tb-undo-${t.id}">${tr('Убрать последнюю точку', 'Oxirgi nuqtani olib tashlash')}</button><button class="btn red sm" id="tb-clear-${t.id}">${tr('Убрать границу', 'Chegarani olib tashlash')}</button>` : ''}</div>
    <div style="background:var(--pale);border-radius:10px;padding:12px 14px;font-size:13px;line-height:1.6;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><b>${tr('Проверка тарифа', 'Tarifni tekshirish')}:</b> <input id="tk-${t.id}" value="3" style="width:64px;padding:6px 8px"> ${tr('км по городу, ожидание', 'km shahar ichida, kutish')} <input id="tw-${t.id}" value="5" style="width:64px;padding:6px 8px"> ${tr('мин', 'daq')} = <b id="tr-${t.id}">…</b></div></div>`;
}
function tariffRead(t) {
  const p = JSON.parse(JSON.stringify(t.params));
  document.querySelectorAll(`input[data-t="${t.id}"]`).forEach((i) => {
    const path = i.dataset.p.split('.'), raw = i.value.trim().replace(/\s/g, '').replace(',', '.');
    let o = p; for (let k = 0; k < path.length - 1; k++) { const key = path[k], next = /^\d+$/.test(path[k + 1]) ? [] : {}; if (o[key] == null) o[key] = next; o = o[key]; }
    if (raw === '') delete o[path[path.length - 1]]; else o[path[path.length - 1]] = Number(raw);
  });
  document.querySelectorAll(`input[data-tb="${t.id}"]`).forEach((i) => { p[i.dataset.p] = i.checked; });
  for (const z of [p.city, p.country]) z.steps = (z.steps || []).filter((s) => s && s.price != null && s.up_to_km != null).sort((a, b) => a.up_to_km - b.up_to_km);
  if (polys[t.id]) p.city_polygon = polys[t.id].length >= 3 ? polys[t.id] : [];
  return p;
}
function tariffBind(t) {
  const check = async () => { if (!$('tk-' + t.id)) return; const r = await api('tariffs-check', 'POST', { params: tariffRead(t), km: Number($('tk-' + t.id).value.replace(',', '.')), waitMin: Number($('tw-' + t.id).value) }).catch(() => null); if ($('tr-' + t.id)) $('tr-' + t.id).textContent = r ? [[tr('посадка', 'o‘tirish'), r.boarding], [tr('расстояние', 'masofa'), r.distance], [tr('ожидание', 'kutish'), r.waiting]].filter((x) => x[1]).map((x) => `${x[0]} ${num(x[1])}`).join(' + ') + ` = ${sum(r.total)}${r.minimumApplied ? tr(' (минимальная стоимость)', ' (eng kam narx)') : ''}` : tr('проверьте числа', 'raqamlarni tekshiring'); };
  let h; const later = () => { clearTimeout(h); h = setTimeout(check, 350); };
  document.querySelectorAll(`input[data-t="${t.id}"], input[data-tb="${t.id}"], #tk-${t.id}, #tw-${t.id}`).forEach((i) => i.addEventListener('input', later)); check();
  if (admin) $('ts-' + t.id).addEventListener('click', async () => { if (!confirm(tr('Сохранить тариф? Новые заказы сразу будут считаться по этим числам.', 'Tarif saqlansinmi? Yangi buyurtmalar darhol shu raqamlar bilan hisoblanadi.'))) return; if (await act(() => api('tariffs/' + t.id, 'POST', { params: tariffRead(t) }), tr('Тариф сохранён', 'Tarif saqlandi'))) secTar($('admain'), t.id); });
  // ещё одна строка ступеней: введённое не теряется, карточка рисуется заново с лишней строкой
  $('tstep-' + t.id)?.addEventListener('click', () => { t.params = tariffRead(t); stepRows[t.id] = (stepRows[t.id] || 2) + 1; $('tcard-' + t.id).innerHTML = tariffBox(t); tariffBind(t); boundaryInit(t); });
}

/** Раздел «Тарифы»: список тарифов службы (карточка раскрывается по нажатию), новый тариф, заготовки из Такси Мастер. */
async function secTar(m, openId) {
  const [list, tpl, groups] = await Promise.all([api('tariffs-full?serviceId=' + sid).catch(() => []), api('tariff-templates?serviceId=' + sid).catch(() => []), api('groups-full?serviceId=' + sid).catch(() => [])]);
  if (cur !== 'tar') return;
  const used = (t) => groups.filter((g) => g.tariffId === t.id).map((g) => g.name);
  const bounded = list.filter((t) => (t.params.city_polygon || []).length >= 3);
  m.innerHTML = head(tr('Тарифы и черта города', 'Tariflar va shahar chegarasi')) +
    (admin ? `<div class="box" style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;max-width:900px"><label class="f" style="flex:1 1 200px">${tr('Новый тариф: название', 'Yangi tarif: nomi')}<input id="tn-name" placeholder="${tr('Комфорт', 'Komfort')}"></label><label class="f" style="flex:1 1 200px">${tr('Скопировать числа из', 'Raqamlarni nusxalash')}<select id="tn-from">${list.map((t) => `<option value="${t.id}">${esc(t.params.name || t.name)}</option>`).join('')}</select></label><button class="btn" id="tn-go">${tr('Создать тариф', 'Tarif yaratish')}</button></div>` : '') +
    (tpl.length ? `<div class="box" style="max-width:900px;display:flex;flex-direction:column;gap:10px"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap"><div><div class="h">${tr('Заготовки из Такси Мастер', 'Taksi Masterdan tayyor tariflar')}: ${tpl.length}</div><div class="mute">${tr('Тарифы других классов и районов с теми же числами, что в Такси Мастер. Добавляйте тот, который запускаете.', 'Boshqa sinf va tumanlar tariflari, raqamlari Taksi Masterdagidek. Ishga tushirayotganingizni qo‘shing.')}</div></div><button class="btn line sm" id="tpl-show">${tr('Показать', 'Ko‘rsatish')}</button></div><div id="tpl-body" style="display:none"></div></div>` : '') +
    list.map((t) => { const u = used(t), nc = (t.params.tm_not_counted || []).length; return `<div class="box" style="max-width:900px;padding:0;overflow:hidden"><div data-tar="${t.id}" style="display:flex;gap:12px;align-items:center;cursor:pointer;padding:14px 16px"><div style="flex:1;min-width:0"><div style="font-size:16px;font-weight:700">${esc(t.params.name || t.name)}${nc ? ` <span class="pill bad">${tr('считается не всё', 'hammasi hisoblanmaydi')}</span>` : t.params.tm_unverified ? ` <span class="pill warn">${tr('не сверен', 'solishtirilmagan')}</span>` : ''}</div><div class="mute" style="font-size:13px">${tr('город', 'shahar')}: ${zoneLine(t.params.city)} · ${tr('за городом', 'tashqarida')}: ${zoneLine(t.params.country)}</div><div class="mute" style="font-size:13px">${u.length ? tr('Группы', 'Guruhlar') + ': ' + esc(u.join(', ')) : tr('Ни одна группа по нему не работает', 'Hech bir guruh bu tarifda ishlamaydi')}${(t.params.city_polygon || []).length >= 3 ? '' : ' · ' + tr('черта города не задана', 'shahar chegarasi belgilanmagan')}</div></div><span class="btn line sm">${tr('Открыть', 'Ochish')}</span></div><div id="tcard-${t.id}"></div></div>`; }).join('');
  const toggle = (t) => { const el = $('tcard-' + t.id); if (el.innerHTML) { el.innerHTML = ''; return; } el.innerHTML = tariffBox(t); tariffBind(t); boundaryInit(t); };
  document.querySelectorAll('[data-tar]').forEach((r) => r.addEventListener('click', () => toggle(list.find((t) => t.id === Number(r.dataset.tar)))));
  // один-два тарифа раскрыты сразу; после сохранения или добавления раскрыт тот, с которым работали
  for (const t of list) if (openId ? t.id === openId : list.length <= 2) toggle(t);
  if (openId) $('tcard-' + openId)?.parentElement.scrollIntoView({ behavior: 'smooth' });
  $('tn-go')?.addEventListener('click', async () => { const r = await act(() => api('tariffs-new', 'POST', { serviceId: sid, name: $('tn-name').value, copyFrom: Number($('tn-from').value) }), tr('Тариф создан. Привяжите его к группе в разделе «Группы и правила».', 'Tarif yaratildi. Uni «Guruhlar va qoidalar» bo‘limida guruhga biriktiring.')); if (r) secTar(m, r.id); });
  $('tpl-show')?.addEventListener('click', () => {
    const body = $('tpl-body'); if (body.style.display !== 'none') { body.style.display = 'none'; $('tpl-show').textContent = tr('Показать', 'Ko‘rsatish'); return; }
    $('tpl-show').textContent = tr('Скрыть', 'Yashirish'); body.style.display = '';
    body.innerHTML = (admin ? `<label class="f" style="max-width:420px">${tr('Черта города для добавляемого тарифа', 'Qo‘shilayotgan tarif uchun shahar chegarasi')}<select id="tpl-bound"><option value="">${tr('— выберите —', '— tanlang —')}</option><option value="0">${tr('без черты: вся поездка по городу', 'chegarasiz: butun safar shahar ichida')}</option>${bounded.map((t) => `<option value="${t.id}">${tr('как у тарифа', 'shu tarifdagidek')} «${esc(t.params.name || t.name)}»</option>`).join('')}</select><span>${tr('Тарифу другого района дайте его собственную черту позже, на карте в карточке тарифа.', 'Boshqa tuman tarifiga o‘z chegarasini keyinroq, tarif kartochkasidagi xaritada bering.')}</span></label>` : '') +
      `<div style="overflow-x:auto"><table class="t" style="min-width:820px"><thead><tr><th>${tr('Тариф', 'Tarif')}</th><th>${tr('По городу', 'Shahar ichida')}</th><th>${tr('За городом', 'Shahar tashqarisida')}</th><th>${tr('Ожидание, остановка', 'Kutish, to‘xtash')}</th><th>${tr('Округление', 'Yaxlitlash')}</th><th>${tr('Чего свой таксометр не считает', 'O‘z taksometrimiz nimani hisoblamaydi')}</th><th></th></tr></thead><tbody>${tpl.map((x) => { const p = x.params; return `<tr><th>${esc(x.name)}</th><td>${zoneLine(p.city)}</td><td>${zoneLine(p.country)}</td><td>${p.free_wait_min} ${tr('мин бесплатно', 'daq bepul')}, ${num(p.wait_price_min) || 0}/${tr('мин', 'daq')}${p.wait_in_minimum ? '' : ', ' + tr('сверх минималки', 'eng kam narxdan tashqari')}; ${tr('остановка', 'to‘xtash')} ${num(p.stop_price_min) || 0}</td><td>${p.round_to}${p.round_up ? ' ↑' : ''}</td><td>${x.notCounted.length ? `<span style="color:var(--redd)">${x.notCounted.map((n) => esc(n)).join('; ')}</span>` : `<span class="mute">${tr('всё считается', 'hammasi hisoblanadi')}</span>`}</td><td class="r">${x.added ? `<span class="pill go">${tr('добавлен', 'qo‘shilgan')}</span>` : admin ? `<button class="btn sm" data-tpl="${esc(x.code)}">${tr('Добавить', 'Qo‘shish')}</button>` : ''}</td></tr>`; }).join('')}</tbody></table></div>`;
    document.querySelectorAll('[data-tpl]').forEach((b) => b.addEventListener('click', async () => {
      const v = $('tpl-bound').value; if (v === '') return toast(tr('Сначала выберите, какую черту города дать тарифу', 'Avval tarifga qaysi shahar chegarasini berishni tanlang'), true);
      const r = await act(() => api('tariffs-new', 'POST', { serviceId: sid, template: b.dataset.tpl, boundaryFrom: Number(v) || undefined }), tr('Тариф добавлен. Проверьте числа и привяжите его к группе в «Группы и правила».', 'Tarif qo‘shildi. Raqamlarni tekshiring va «Guruhlar va qoidalar»da guruhga biriktiring.'));
      if (r) secTar(m, r.id);
    }));
  });
}

/** Черта города на карте: каждое нажатие добавляет точку границы. */
const polys = {};
function boundaryInit(t) {
  polys[t.id] = (t.params.city_polygon || []).map((p) => [Number(p[0]), Number(p[1])]);
  let layer = null;
  const draw = () => {
    const pts = polys[t.id];
    if (layer) { layer.clearLayers(); if (pts.length) { L.polygon(pts, { color: '#0F4D2E', weight: 3, fillOpacity: 0.08 }).addTo(layer); pts.forEach((p) => L.circleMarker(p, { radius: 5, color: '#0F4D2E', fillColor: '#fff', fillOpacity: 1 }).addTo(layer)); } }
    $('tb-n-' + t.id).textContent = pts.length >= 3 ? `${tr('Граница задана, точек', 'Chegara belgilangan, nuqtalar')}: ${pts.length}` : pts.length ? `${tr('Точек', 'Nuqtalar')}: ${pts.length}. ${tr('Нужно не меньше трёх.', 'Kamida uchta kerak.')}` : tr('Граница не задана: вся поездка считается по городу.', 'Chegara belgilanmagan: butun safar shahar ichida hisoblanadi.');
  };
  // пока граница не задана, точки ставятся сразу; готовую границу сначала надо открыть для правки, чтобы случайное нажатие её не испортило
  let editing = polys[t.id].length < 3;
  const buttons = () => { for (const [id, on] of [['tb-edit-', !editing], ['tb-undo-', editing], ['tb-clear-', editing]]) { const b = $(id + t.id); if (b) b.style.display = on ? '' : 'none'; } };
  const map = makeMap('tb-map-' + t.id, admin ? (p) => { if (!editing) return toast(tr('Чтобы менять границу, нажмите «Править границу»', 'Chegarani o‘zgartirish uchun «Chegarani tahrirlash» tugmasini bosing')); polys[t.id].push([p.lat, p.lon]); draw(); } : null);
  if (map) { layer = L.layerGroup().addTo(map); if (polys[t.id].length > 2) setTimeout(() => map.fitBounds(polys[t.id], { padding: [20, 20] }), 150); }
  $('tb-edit-' + t.id)?.addEventListener('click', () => { editing = true; buttons(); toast(tr('Нажатие на карту добавляет точку в конец границы. Чтобы нарисовать заново, нажмите «Убрать границу».', 'Xaritaga bosish chegara oxiriga nuqta qo‘shadi. Qaytadan chizish uchun «Chegarani olib tashlash»ni bosing.')); });
  $('tb-undo-' + t.id)?.addEventListener('click', () => { polys[t.id].pop(); draw(); });
  $('tb-clear-' + t.id)?.addEventListener('click', () => { polys[t.id] = []; draw(); });
  buttons();
  draw();
}

// ---------- группы экипажей и правила раздачи заказов ----------
const RULES = () => [
  ['radius_m', tr('Радиус автоназначения, м', 'Avtomatik tayinlash radiusi, m'), tr('дальше этого заказ водителю не предлагается, а уходит в эфир', 'bundan uzoqdagi haydovchiga taklif qilinmaydi, buyurtma efirga chiqadi')],
  ['offer_timeout_s', tr('Время на ответ водителя, с', 'Haydovchining javob vaqti, s'), ''],
  ['max_offers', tr('Скольким водителям предлагать по очереди', 'Navbat bilan nechta haydovchiga taklif qilinadi'), tr('потом заказ остаётся в эфире', 'keyin buyurtma efirda qoladi')],
  ['air_radius_m', tr('Радиус эфира, м', 'Efir radiusi, m'), tr('водитель видит и берёт свободные заказы не дальше этого', 'haydovchi bo‘sh buyurtmalarni shu masofagacha ko‘radi')],
  ['min_balance', tr('Минимальный баланс водителя, сум', 'Haydovchining eng kam balansi, so‘m'), tr('ниже этого заказы не приходят', 'bundan pastda buyurtma kelmaydi')],
  ['refuse_window_s', tr('Отказ от принятого заказа возможен, с', 'Qabul qilingan buyurtmadan voz kechish muddati, s'), ''],
  ['next_radius_m', tr('Следующий заказ: не дальше от точки Б, м', 'Keyingi buyurtma: B nuqtadan uzog‘i, m'), tr('0 — выключено', '0 — o‘chirilgan')],
  ['next_from_m', tr('Предлагать следующий, когда до точки Б осталось, м', 'B nuqtagacha qolganda taklif qilish, m'), ''],
  ['prelim_lead_min', tr('Предварительный заказ уходит водителям за, мин', 'Oldindan buyurtma haydovchilarga necha daqiqa oldin chiqadi'), ''],
];
/** Классы по порядку: водитель берёт свой и, если захочет, любые ниже. */
const LEVELS = () => ({ 1: tr('1 · Старт', '1 · Start'), 2: tr('2 · Эконом', '2 · Ekonom'), 3: tr('3 · Комфорт', '3 · Komfort'), 4: tr('4 · Бизнес', '4 · Biznes') });
async function secGrp(m) {
  const [groups, tariffs] = await Promise.all([api('groups-full?serviceId=' + sid).catch(() => []), api('tariffs-full?serviceId=' + sid).catch(() => [])]);
  if (cur !== 'grp') return;
  m.innerHTML = head(tr('Группы экипажей и правила', 'Ekipaj guruhlari va qoidalar')) + `<div class="mute" style="font-size:13px;line-height:1.5;max-width:900px">${tr('Группа — это вид услуги: у неё свой тариф, своя комиссия службы и свои правила раздачи заказов. Оператор выбирает группу в заказе, водитель состоит в группе.', 'Guruh — xizmat turi: uning o‘z tarifi, xizmat komissiyasi va buyurtma tarqatish qoidalari bor. Operator buyurtmada guruhni tanlaydi, haydovchi guruhga biriktiriladi.')}</div>` +
    (admin ? `<div><button class="btn" id="g-new">${tr('+ Новая группа', '+ Yangi guruh')}</button></div>` : '') + '<div id="g-form"></div>' +
    `<div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:820px"><thead><tr><th>${tr('Группа', 'Guruh')}</th><th>${tr('Класс', 'Sinf')}</th><th>${tr('Тариф', 'Tarif')}</th><th class="r">${tr('Комиссия', 'Komissiya')}</th><th class="r">${tr('Радиус, м', 'Radius, m')}</th><th class="r">${tr('Ответ, с', 'Javob, s')}</th><th class="r">${tr('Предложений', 'Takliflar')}</th><th class="r">${tr('Мин. баланс', 'Min. balans')}</th><th class="r">${tr('Водителей', 'Haydovchilar')}</th><th></th></tr></thead><tbody>${groups.map((g) => `<tr><th>${esc(g.name)}</th><td>${LEVELS()[g.level]}</td><td>${esc(g.tariffName)}</td><td class="r">${g.percent}%${g.fixed ? ' + ' + num(g.fixed) : ''}</td><td class="r">${g.dispatch.radius_m}</td><td class="r">${g.dispatch.offer_timeout_s}</td><td class="r">${g.dispatch.max_offers}</td><td class="r">${num(g.dispatch.min_balance)}</td><td class="r">${g.drivers}</td><td class="r">${admin ? `<button class="btn line sm" data-g="${g.id}">${tr('Изменить', 'O‘zgartirish')}</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
  const form = (g) => {
    const v = g || { name: '', tariffId: tariffs[0]?.id, percent: 10, fixed: 0, level: 2, dispatch: groups[0]?.dispatch || {} };
    $('g-form').innerHTML = `<div class="box" style="display:flex;flex-direction:column;gap:10px;border:2px solid var(--g)"><div class="h">${g ? tr('Группа', 'Guruh') + ': ' + esc(g.name) : tr('Новая группа', 'Yangi guruh')}</div>
      <div class="gridf">${f(tr('Название', 'Nomi'), 'g-name', v.name)}<label class="f">${tr('Класс', 'Sinf')}<select id="g-level">${Object.entries(LEVELS()).map(([k, t]) => `<option value="${k}" ${Number(k) === v.level ? 'selected' : ''}>${t}</option>`).join('')}</select><span>${tr('Водитель может включить себе классы ниже своего', 'Haydovchi o‘zinikidan past sinflarni yoqishi mumkin')}</span></label><label class="f">${tr('Тариф', 'Tarif')}<select id="g-tariff">${tariffs.map((t) => `<option value="${t.id}" ${t.id === v.tariffId ? 'selected' : ''}>${esc(t.params.name || t.name)}</option>`).join('')}</select></label>${f(tr('Комиссия службы, % с заказа', 'Xizmat komissiyasi, buyurtmadan %'), 'g-pct', v.percent, 'inputmode="decimal"')}${f(tr('Плюс сумма с заказа, сум', 'Qo‘shimcha summa, so‘m'), 'g-fix', v.fixed, 'inputmode="numeric"')}</div>
      <div id="g-warn" style="color:var(--redd);font-size:13px;line-height:1.5"></div>
      <div class="sec">${tr('Правила раздачи заказов', 'Buyurtma tarqatish qoidalari')}</div>
      <div class="gridf">${RULES().map(([k, label, hint]) => `<label class="f">${label}<input id="g-${k}" value="${v.dispatch[k] ?? ''}" inputmode="numeric">${hint ? `<span>${hint}</span>` : ''}</label>`).join('')}</div>
      <div style="display:flex;gap:8px"><button class="btn" id="g-save">${tr('Сохранить', 'Saqlash')}</button><button class="btn line" id="g-x">${tr('Закрыть', 'Yopish')}</button></div></div>`;
    $('g-form').scrollIntoView({ behavior: 'smooth' });
    // тариф, перенесённый из Такси Мастер, может считаться не полностью: об этом сказано прямо у выбора тарифа
    const warn = () => { const t = tariffs.find((x) => x.id === Number($('g-tariff').value)), nc = t?.params.tm_not_counted || []; $('g-warn').textContent = nc.length ? `${tr('По этому тарифу свой таксометр пока считает не всё', 'Bu tarif bo‘yicha o‘z taksometrimiz hali hammasini hisoblamaydi')}: ${nc.join('; ')}.` : ''; };
    $('g-tariff').addEventListener('change', warn); warn();
    $('g-x').addEventListener('click', () => ($('g-form').innerHTML = ''));
    $('g-save').addEventListener('click', async () => {
      const dispatch = Object.fromEntries(RULES().map(([k]) => [k, $('g-' + k).value.trim().replace(/\s/g, '')]).filter(([, x]) => x !== ''));
      if (await act(() => api('groups-full', 'POST', { id: g?.id, serviceId: sid, name: $('g-name').value, level: Number($('g-level').value), tariffId: Number($('g-tariff').value), percent: Number($('g-pct').value.replace(',', '.')), fixed: Number($('g-fix').value.replace(/\D/g, '')) || 0, dispatch }), tr('Группа сохранена', 'Guruh saqlandi'))) { cat = await api('catalog'); secGrp(m); }
    });
  };
  $('g-new')?.addEventListener('click', () => form(null));
  document.querySelectorAll('[data-g]').forEach((b) => b.addEventListener('click', () => form(groups.find((g) => g.id === Number(b.dataset.g)))));
}

// ---------- настройки службы и причины отмены ----------
async function secSet(m) {
  const [s, reasons] = await Promise.all([api('service-settings?serviceId=' + sid).catch(() => ({})), api('cancel-reasons-all?serviceId=' + sid).catch(() => [])]);
  if (cur !== 'set') return;
  const who = { operator: tr('Оператор', 'Operator'), driver: tr('Водитель', 'Haydovchi'), client: tr('Клиент', 'Mijoz') };
  let center = s.center || null;
  m.innerHTML = head(tr('Настройки службы', 'Xizmat sozlamalari')) + `<div style="display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start">
    <div class="box" style="flex:1 1 380px;display:flex;flex-direction:column;gap:12px"><div class="h">${tr('Правила', 'Qoidalar')}</div>
      <label class="chip" style="align-self:flex-start"><input type="checkbox" id="st-lic" ${s.enforceLicence ? 'checked' : ''} ${admin ? '' : 'disabled'}> ${tr('Не выпускать на линию водителя без действующей лицензии', 'Amaldagi litsenziyasiz haydovchini liniyaga chiqarmaslik')}</label>
      <label class="f" style="max-width:320px">${tr('Удерживать с водителя налог с оборота, % (0: не удерживать)', 'Haydovchidan aylanma solig‘ini ushlash, % (0: ushlanmaydi)')}<input id="st-tax" value="${s.taxPercent ?? 0}" inputmode="decimal" ${admin ? '' : 'disabled'}></label>
      <div class="sec">${tr('Центр службы на карте', 'Xizmat markazi xaritada')}</div>
      <div class="mute">${tr('Отсюда открывается карта и считается, какие адреса ближе при поиске. Нажмите на карте, чтобы поменять.', 'Xarita shu yerdan ochiladi va qidiruvda yaqin manzillar shundan hisoblanadi. O‘zgartirish uchun xaritani bosing.')}</div>
      <div id="st-map" class="map" style="height:300px"></div>
      ${admin ? `<div><button class="btn" id="st-save">${tr('Сохранить настройки', 'Sozlamalarni saqlash')}</button></div>` : ''}</div>
    <div class="box" style="flex:1 1 380px;display:flex;flex-direction:column;gap:10px"><div class="h">${tr('Причины отмены и отказа', 'Bekor qilish va rad etish sabablari')}</div>
      ${admin ? `<div style="display:flex;gap:8px;flex-wrap:wrap"><select id="cr-who" style="flex:0 0 150px">${Object.entries(who).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select><input id="cr-text" style="flex:1 1 160px" placeholder="${tr('Текст причины', 'Sabab matni')}"><button class="btn sm" id="cr-add">${tr('Добавить', 'Qo‘shish')}</button></div>` : ''}
      <table class="t"><thead><tr><th>${tr('Чья', 'Kimniki')}</th><th>${tr('Причина', 'Sabab')}</th><th></th></tr></thead><tbody>${reasons.map((r) => `<tr style="${r.active ? '' : 'opacity:.5'}"><td>${who[r.actor]}</td><th>${esc(r.text)}</th><td class="r">${admin ? `<button class="btn line sm" data-cr="${r.id}" data-on="${r.active ? 0 : 1}">${r.active ? tr('Скрыть', 'Yashirish') : tr('Вернуть', 'Qaytarish')}</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
  const map = makeMap('st-map', admin ? (p) => { center = p; mark(); } : null); let mk = null;
  const mark = () => { if (!map || !center) return; if (mk) map.removeLayer(mk); mk = L.marker([center.lat, center.lon], { icon: mkIcon('a') }).addTo(map); };
  mark();
  $('st-save')?.addEventListener('click', async () => { if (await act(() => api('service-settings', 'POST', { serviceId: sid, enforceLicence: $('st-lic').checked, taxPercent: Number($('st-tax').value.replace(',', '.')) || 0, center: center || undefined }), tr('Настройки сохранены', 'Sozlamalar saqlandi'))) cat = await api('catalog'); });
  $('cr-add')?.addEventListener('click', async () => { if (await act(() => api('cancel-reasons-all', 'POST', { serviceId: sid, actor: $('cr-who').value, text: $('cr-text').value }), tr('Причина добавлена', 'Sabab qo‘shildi'))) secSet(m); });
  document.querySelectorAll('[data-cr]').forEach((b) => b.addEventListener('click', async () => { if (await act(() => api('cancel-reasons-all', 'POST', { id: Number(b.dataset.cr), serviceId: sid, active: b.dataset.on === '1' }))) secSet(m); }));
}

// ---------- атрибуты ----------
async function secAtr(m) {
  const list = await api('attributes-all?serviceId=' + sid).catch(() => []);
  if (cur !== 'atr') return;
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
    if (!$('c-body')) return;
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
    if (!$('p-body')) return;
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
  if (cur !== 'stf') return;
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
  const load = async () => { const d = await api(`reports/drivers?serviceId=${sid}&date=${$('rd').value}`).catch((e) => (toast(e.message, true), null)); if (!d || !$('repBody')) return; $('repBody').innerHTML = d.drivers.map((r) => `<tr><th>${esc(r.callsign || '')}</th><td>${esc(r.name)}</td><td class="r">${String(r.onlineHours).replace('.', ',')}</td><td class="r">${r.done}</td><td class="r">${num(r.total) || 0}</td><td class="r">${r.offered}</td><td class="r">${r.accepted}</td><td class="r">${r.refused}</td><td class="r">${r.missed}</td></tr>`).join('') || `<tr><td colspan="9" class="mute">${tr('Нет данных.', 'Ma’lumot yo‘q.')}</td></tr>`; };
  $('rd-go').addEventListener('click', load); load();
}

// ---------- журнал ----------
async function secLog(m) {
  if (!admin) { m.innerHTML = head(tr('Журнал действий', 'Amallar jurnali')) + onlyAdmin(); return; }
  const a = await api('audit?limit=300').catch(() => []);
  if (cur !== 'log') return;
  const ACT = { tariff_boundary: tr('Черта города', 'Shahar chegarasi'), order_cancel: tr('Отмена заказа', 'Buyurtmani bekor qilish'), order_review_done: tr('Заказ проверен', 'Buyurtma tekshirildi'), order_edit: tr('Правка заказа', 'Buyurtma tahriri'), group_save: tr('Правка группы', 'Guruh tahriri'), tariff_create: tr('Новый тариф', 'Yangi tarif'), settings_save: tr('Настройки службы', 'Xizmat sozlamalari'), order_assign: tr('Ручное назначение', 'Qo‘lda tayinlash'), balance_topup: tr('Пополнение баланса', 'Balans to‘ldirish'), balance_payout: tr('Выплата', 'To‘lov'), balance_fine: tr('Штраф', 'Jarima'), balance_bonus: tr('Премия', 'Mukofot'), balance_manual: tr('Ручная правка баланса', 'Balansni qo‘lda tuzatish'), driver_groups: tr('Группы водителя', 'Haydovchi guruhlari'), tariff_save: tr('Изменение тарифа', 'Tarif o‘zgarishi'), payment_confirmed: tr('Оплата картой подтверждена', 'Karta to‘lovi tasdiqlandi'), driver_create: tr('Новый водитель', 'Yangi haydovchi'), driver_update: tr('Правка карточки водителя', 'Haydovchi kartochkasi tahriri'), attribute_save: tr('Правка атрибута', 'Atribut tahriri'), client_save: tr('Правка клиента', 'Mijoz tahriri'), places_import: tr('Загрузка адресов', 'Manzillar yuklandi'), staff_save: tr('Правка сотрудника', 'Xodim tahriri') };
  const ENT = { order: tr('заказ', 'buyurtma'), driver: tr('водитель', 'haydovchi'), tariff: tr('тариф', 'tarif'), client: tr('клиент', 'mijoz'), staff: tr('сотрудник', 'xodim'), attribute: tr('атрибут', 'atribut'), place: tr('адреса', 'manzillar') };
  m.innerHTML = head(tr('Журнал действий', 'Amallar jurnali')) + `<div class="box"><div style="overflow-x:auto"><table class="t" style="min-width:560px"><thead><tr><th>${tr('Когда', 'Qachon')}</th><th>${tr('Кто', 'Kim')}</th><th>${tr('Действие', 'Amal')}</th><th>${tr('Над чем', 'Nima ustida')}</th><th>${tr('Подробности', 'Tafsilot')}</th></tr></thead><tbody>${a.map((r) => `<tr><th>${dm(r.at)}</th><td>${r.actorKind === 'staff' ? tr('сотрудник ', 'xodim ') + r.actorId : r.actorKind === 'system' ? tr('система', 'tizim') : esc(r.actorKind)}</td><td>${ACT[r.action] || esc(r.action)}</td><td>${ENT[r.entity] || esc(r.entity)} ${r.entityId ?? ''}</td><td class="mute">${esc(r.action === 'tariff_save' ? tr('прежние и новые числа сохранены', 'eski va yangi raqamlar saqlangan') : Object.entries(r.details || {}).map(([k, v]) => k + ': ' + (typeof v === 'object' ? JSON.stringify(v) : v)).join(', '))}</td></tr>`).join('') || `<tr><td colspan="5" class="mute">${tr('Записей пока нет.', 'Hali yozuv yo‘q.')}</td></tr>`}</tbody></table></div></div>`;
}
