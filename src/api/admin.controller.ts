import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { Roles, Who } from '../auth/auth.guard';
import { AuthService, Principal, hashPassword } from '../auth/auth.service';
import { DbService } from '../db/db.service';
import { AuditService } from '../taxi/audit.service';
import { normPhone } from '../taxi/orders.service';
import { RoutingService } from '../taxi/routing.service';

const str = (v: unknown, max = 120): string | null => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, max) : null;
};
const date = (v: unknown, name: string): string | null => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new BadRequestException(`${name}: дата в виде ГГГГ-ММ-ДД`);
  return s;
};
/** Дата из базы приходит как полночь по часам сервера: берём день без пересчёта в UTC, иначе он съезжает на сутки. */
const D = (v: unknown) => {
  if (v == null) return null;
  const d = new Date(v as string);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

interface DriverBody {
  serviceId?: number; groupId?: number; fullName?: string; phone?: string; callsign?: string; password?: string; priority?: number; active?: boolean;
  licenceNo?: string; licenceUntil?: string; carBrand?: string; carModel?: string; carColor?: string; carPlate?: string; carYear?: number;
  techPassport?: string; insuranceUntil?: string; taxiLicenceNo?: string; taxiLicenceUntil?: string; note?: string; attributes?: string[]; extraGroupIds?: number[]; courierAccess?: boolean;
}

interface ImportDriver {
  row?: number; callsign?: string; fullName?: string; phone?: string; group?: string; priority?: number;
  carBrand?: string; carModel?: string; carColor?: string; carPlate?: string; note?: string;
}

/** Справочники и карточки: водители, атрибуты, клиенты, адреса, сотрудники, маршрут. */
@Controller()
export class AdminController {
  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly routing: RoutingService,
  ) {}

  private service(who: Principal, q?: string | number | null): number {
    const id = Number(q ?? who.serviceId ?? 1);
    if (!Number.isInteger(id) || id <= 0) throw new BadRequestException('неверная служба');
    if (who.serviceId != null && who.serviceId !== id) throw new BadRequestException('чужая служба');
    return id;
  }

  // ---------- водители ----------
  @Roles('operator', 'partner')
  @Get('drivers-full')
  async drivers(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    const id = this.service(who, serviceId);
    const rows = (
      await this.db.query(
        `SELECT d.*, g.name AS group_name,
                COALESCE((SELECT array_agg(group_id) FROM driver_groups x WHERE x.driver_id = d.id AND x.granted), '{}') AS extra_groups
         FROM drivers d JOIN crew_groups g ON g.id = d.group_id WHERE d.service_id=$1 ORDER BY d.active DESC, d.callsign NULLS LAST, d.id`,
        [id],
      )
    ).rows;
    return rows.map((d) => ({
      id: d.id, fullName: d.full_name, phone: d.phone, callsign: d.callsign, groupId: d.group_id, group: d.group_name, extraGroupIds: d.extra_groups, priority: d.priority, active: d.active,
      status: !d.active ? 'off' : !d.online ? 'offline' : d.busy_order_id != null ? 'busy' : 'free', balance: Number(d.balance), rating: Number(d.rating), car: d.car,
      licenceNo: d.drv_licence_no, licenceUntil: D(d.drv_licence_until), carBrand: d.car_brand, carModel: d.car_model, carColor: d.car_color, carPlate: d.car_plate, carYear: d.car_year,
      techPassport: d.tech_passport, insuranceUntil: D(d.insurance_until), taxiLicenceNo: d.licence_no, taxiLicenceUntil: D(d.licence_until), note: d.note,
      attributes: d.attributes, hasPassword: !!d.password_hash, courierAccess: d.courier_access, courierOn: d.courier_on, seenAt: d.seen_at, createdAt: d.created_at,
    }));
  }

  private async driverFields(b: DriverBody, serviceId: number) {
    const year = b.carYear == null || String(b.carYear) === '' ? null : Number(b.carYear);
    if (year != null && (!Number.isInteger(year) || year < 1980 || year > 2100)) throw new BadRequestException('год выпуска указан неверно');
    const attrs = Array.isArray(b.attributes) ? [...new Set(b.attributes.map(String))] : [];
    if (attrs.length) {
      const known = (await this.db.query('SELECT name FROM attributes WHERE service_id=$1 AND name = ANY($2)', [serviceId, attrs])).rows.map((r) => r.name);
      const bad = attrs.filter((a) => !known.includes(a));
      if (bad.length) throw new BadRequestException(`неизвестные атрибуты: ${bad.join(', ')}`);
    }
    const plate = str(b.carPlate, 20)?.toUpperCase() ?? null;
    const car = [str(b.carBrand), str(b.carModel), str(b.carColor), plate].filter(Boolean).join(' ') || null;
    return {
      callsign: str(b.callsign, 20), priority: Number.isInteger(Number(b.priority)) ? Number(b.priority) : 0, licence_no: str(b.licenceNo, 40), licence_until: date(b.licenceUntil, 'права до'),
      car_brand: str(b.carBrand, 40), car_model: str(b.carModel, 40), car_color: str(b.carColor, 40), car_plate: plate, car_year: year,
      tech_passport: str(b.techPassport, 40), insurance_until: date(b.insuranceUntil, 'страховка до'), taxi_licence_no: str(b.taxiLicenceNo, 40), taxi_licence_until: date(b.taxiLicenceUntil, 'лицензия до'),
      note: str(b.note, 500), attributes: attrs, car,
    };
  }

  /** Новый водитель с полной карточкой: только администратор. */
  @Roles()
  @Post('drivers-full')
  async createDriver(@Who() who: Principal, @Body() b: DriverBody) {
    const serviceId = this.service(who, b?.serviceId);
    if (!str(b?.fullName)) throw new BadRequestException('не указано имя');
    const group = (await this.db.query('SELECT id FROM crew_groups WHERE id=$1 AND service_id=$2', [Number(b?.groupId), serviceId])).rows[0];
    if (!group) throw new BadRequestException('не выбрана группа');
    if (String(b.password ?? '').length < 8) throw new BadRequestException('пароль не короче 8 символов');
    const f = await this.driverFields(b, serviceId);
    const phone = normPhone(b.phone ?? '');
    let id: number;
    try {
      id = (
        await this.db.query(
          `INSERT INTO drivers (service_id, group_id, full_name, phone, password_hash, callsign, priority, drv_licence_no, drv_licence_until, car_brand, car_model, car_color, car_plate, car_year,
                                tech_passport, insurance_until, licence_no, licence_until, note, attributes, car)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`,
          [serviceId, group.id, str(b.fullName), phone, hashPassword(String(b.password)), f.callsign, f.priority, f.licence_no, f.licence_until, f.car_brand, f.car_model, f.car_color, f.car_plate, f.car_year,
            f.tech_passport, f.insurance_until, f.taxi_licence_no, f.taxi_licence_until, f.note, f.attributes, f.car],
        )
      ).rows[0].id;
    } catch (e) {
      if ((e as { code?: string })?.code === '23505') throw new BadRequestException('водитель с таким телефоном уже есть');
      throw e;
    }
    await this.setExtraGroups(id, serviceId, group.id, b.extraGroupIds);
    await this.setCourierAccess(id, b.courierAccess);
    await this.audit.log(who, 'driver_create', 'driver', id, { name: str(b.fullName), callsign: f.callsign });
    return { id };
  }

  /** Изменить карточку водителя: только администратор. Пустой пароль не меняет пароль. */
  @Roles()
  @Post('drivers-full/:id')
  async updateDriver(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: DriverBody) {
    const cur = (await this.db.query('SELECT service_id, busy_order_id FROM drivers WHERE id=$1', [id])).rows[0];
    if (!cur) throw new BadRequestException('водитель не найден');
    const serviceId = this.service(who, cur.service_id);
    if (!str(b?.fullName)) throw new BadRequestException('не указано имя');
    const group = (await this.db.query('SELECT id FROM crew_groups WHERE id=$1 AND service_id=$2', [Number(b?.groupId), serviceId])).rows[0];
    if (!group) throw new BadRequestException('не выбрана группа');
    const active = b.active !== false;
    if (!active && cur.busy_order_id != null) throw new BadRequestException('водитель сейчас на заказе: отключить можно после завершения');
    const f = await this.driverFields(b, serviceId);
    try {
      await this.db.query(
        `UPDATE drivers SET group_id=$2, full_name=$3, phone=$4, callsign=$5, priority=$6, drv_licence_no=$7, drv_licence_until=$8, car_brand=$9, car_model=$10, car_color=$11, car_plate=$12, car_year=$13,
                tech_passport=$14, insurance_until=$15, licence_no=$16, licence_until=$17, note=$18, attributes=$19, car=$20, active=$21,
                online = CASE WHEN $21 THEN online ELSE false END, token_version = CASE WHEN $21 THEN token_version ELSE token_version + 1 END WHERE id=$1`,
        [id, group.id, str(b.fullName), normPhone(b.phone ?? ''), f.callsign, f.priority, f.licence_no, f.licence_until, f.car_brand, f.car_model, f.car_color, f.car_plate, f.car_year,
          f.tech_passport, f.insurance_until, f.taxi_licence_no, f.taxi_licence_until, f.note, f.attributes, f.car, active],
      );
    } catch (e) {
      if ((e as { code?: string })?.code === '23505') throw new BadRequestException('водитель с таким телефоном уже есть');
      throw e;
    }
    await this.setExtraGroups(id, serviceId, group.id, b.extraGroupIds);
    await this.setCourierAccess(id, b.courierAccess);
    if (b.password) await this.auth.setDriverPassword(id, String(b.password));
    await this.audit.log(who, 'driver_update', 'driver', id, { active, passwordChanged: !!b.password, courierAccess: b.courierAccess });
    return { ok: true };
  }

  /**
   * Загрузка водителей списком (выгрузка экипажей из Такси Мастер): только администратор.
   * Пароли не переносятся: водитель без пароля войти не может, пароль ему выдаёт администратор в карточке.
   * Водитель с таким телефоном, который уже есть, не трогается. С dryRun ничего не записывается: только отчёт, что будет.
   */
  @Roles()
  @Post('drivers-import')
  async importDrivers(@Who() who: Principal, @Body() b: { serviceId?: number; defaultGroupId?: number; dryRun?: boolean; items?: ImportDriver[] }) {
    const serviceId = this.service(who, b?.serviceId);
    if (!Array.isArray(b?.items) || !b.items.length || b.items.length > 2000) throw new BadRequestException('нужен список от 1 до 2000 водителей');
    const groups = (await this.db.query('SELECT id, name FROM crew_groups WHERE service_id=$1', [serviceId])).rows as { id: number; name: string }[];
    const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/[‘’ʻʼ`´']/g, "'").replace(/\s+/g, ' ').trim();
    const byName = new Map(groups.map((g) => [norm(g.name), g.id]));
    const fallback = groups.find((g) => g.id === Number(b.defaultGroupId))?.id ?? null;
    const have = (await this.db.query('SELECT phone, callsign, service_id FROM drivers')).rows as { phone: string; callsign: string | null; service_id: number }[];
    const phones = new Set(have.map((d) => d.phone));
    const callsigns = new Set(have.filter((d) => d.service_id === serviceId && d.callsign).map((d) => norm(d.callsign)));
    const seen = new Map<string, number>();
    const problems: { row: number; callsign: string | null; reason: string }[] = [];
    const ready: { row: number; groupId: number; fullName: string; phone: string; callsign: string | null; priority: number; brand: string | null; model: string | null; color: string | null; plate: string | null; note: string | null }[] = [];
    let exists = 0;
    b.items.forEach((it, i) => {
      const row = Number(it?.row) > 0 ? Number(it.row) : i + 1;
      const callsign = str(it?.callsign, 20);
      const bad = (reason: string) => problems.push({ row, callsign, reason });
      const fullName = str(it?.fullName, 120);
      if (!fullName) return bad('не указано имя');
      let phone: string;
      try {
        phone = normPhone(String(it?.phone ?? ''));
      } catch {
        return bad('неверный номер телефона');
      }
      if (!/^\+998\d{9}$/.test(phone)) return bad('телефон не похож на номер Узбекистана (+998 и 9 цифр)');
      if (seen.has(phone)) return bad(`телефон повторяется в файле (строка ${seen.get(phone)})`);
      seen.set(phone, row);
      if (phones.has(phone)) return void exists++;
      if (callsign && callsigns.has(norm(callsign))) return bad(`позывной ${callsign} уже у другого водителя`);
      const groupId = (it?.group ? byName.get(norm(it.group)) : undefined) ?? fallback;
      if (!groupId) return bad(it?.group ? `группы «${String(it.group).slice(0, 40)}» нет: выберите группу для таких водителей` : 'не указана группа');
      if (callsign) callsigns.add(norm(callsign));
      const priority = Number.isInteger(Number(it?.priority)) ? Math.max(-1000, Math.min(1000, Number(it.priority))) : 0;
      ready.push({ row, groupId, fullName, phone, callsign, priority, brand: str(it?.carBrand, 40), model: str(it?.carModel, 40), color: str(it?.carColor, 40), plate: str(it?.carPlate, 20)?.toUpperCase() ?? null, note: str(it?.note, 500) });
    });
    if (b.dryRun !== true && ready.length) {
      await this.db.tx(async (db) => {
        for (const d of ready) {
          await db.query(
            `INSERT INTO drivers (service_id, group_id, full_name, phone, callsign, priority, car_brand, car_model, car_color, car_plate, car, note)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [serviceId, d.groupId, d.fullName, d.phone, d.callsign, d.priority, d.brand, d.model, d.color, d.plate, [d.brand, d.model, d.color, d.plate].filter(Boolean).join(' ') || null, d.note],
          );
        }
      });
      await this.audit.log(who, 'drivers_import', 'driver', null, { sent: b.items.length, added: ready.length, exists, problems: problems.length });
    }
    const perGroup: Record<string, number> = {};
    for (const d of ready) { const n = groups.find((g) => g.id === d.groupId)!.name; perGroup[n] = (perGroup[n] ?? 0) + 1; }
    return { dryRun: b.dryRun === true, total: b.items.length, added: ready.length, exists, problems, perGroup };
  }

  /** Доступ к заказам доставки. Когда его снимают, доставка у водителя выключается сразу. */
  private async setCourierAccess(driverId: number, on?: boolean) {
    if (typeof on === 'boolean') await this.db.query('UPDATE drivers SET courier_access=$2, courier_on = courier_on AND $2 WHERE id=$1', [driverId, on]);
  }

  private async setExtraGroups(driverId: number, serviceId: number, mainGroup: number, ids?: number[]) {
    if (!Array.isArray(ids)) return;
    const ok = (await this.db.query('SELECT id FROM crew_groups WHERE service_id=$1 AND id = ANY($2)', [serviceId, ids.map(Number).filter(Number.isInteger)])).rows.map((r) => r.id as number).filter((g) => g !== mainGroup);
    await this.db.tx(async (db) => {
      // снятое администратором разрешение исчезает; то, что водитель сам включил из классов ниже своего, остаётся за ним
      await db.query('DELETE FROM driver_groups WHERE driver_id=$1 AND granted AND NOT (group_id = ANY($2))', [driverId, ok]);
      for (const g of ok) await db.query('INSERT INTO driver_groups (driver_id, group_id) VALUES ($1,$2) ON CONFLICT (driver_id, group_id) DO UPDATE SET granted=true', [driverId, g]);
    });
  }

  // ---------- атрибуты ----------
  @Roles('operator', 'partner')
  @Get('attributes-all')
  async attributes(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    return (await this.db.query('SELECT id, name, name_uz, amount, percent, requires_driver, active FROM attributes WHERE service_id=$1 ORDER BY active DESC, name', [this.service(who, serviceId)])).rows.map((a) => ({
      id: a.id, name: a.name, nameUz: a.name_uz, amount: Number(a.amount), percent: Number(a.percent), requiresDriver: a.requires_driver, active: a.active,
    }));
  }

  /** Новый атрибут или правка существующего (id в теле): только администратор. Название у существующего не меняется: оно записано в заказах. */
  @Roles()
  @Post('attributes-all')
  async saveAttribute(@Who() who: Principal, @Body() b: { id?: number; serviceId?: number; name?: string; nameUz?: string; amount?: number; percent?: number; requiresDriver?: boolean; active?: boolean }) {
    const serviceId = this.service(who, b?.serviceId);
    const amount = Math.round(Number(b?.amount) || 0), percent = Number(b?.percent) || 0;
    if (amount < 0 || amount > 10_000_000 || percent < 0 || percent > 300) throw new BadRequestException('сумма или процент указаны неверно');
    if (b.id) {
      const r = await this.db.query('UPDATE attributes SET name_uz=$3, amount=$4, percent=$5, requires_driver=$6, active=$7 WHERE id=$1 AND service_id=$2 RETURNING id', [Number(b.id), serviceId, str(b.nameUz, 60), amount, percent, b.requiresDriver === true, b.active !== false]);
      if (!r.rows[0]) throw new BadRequestException('атрибут не найден');
    } else {
      if (!str(b.name, 60)) throw new BadRequestException('не указано название');
      try {
        await this.db.query('INSERT INTO attributes (service_id, name, name_uz, amount, percent, requires_driver) VALUES ($1,$2,$3,$4,$5,$6)', [serviceId, str(b.name, 60), str(b.nameUz, 60), amount, percent, b.requiresDriver === true]);
      } catch (e) {
        if ((e as { code?: string })?.code === '23505') throw new BadRequestException('атрибут с таким названием уже есть');
        throw e;
      }
    }
    await this.audit.log(who, 'attribute_save', 'attribute', b.id ? Number(b.id) : null, { name: b.name, amount, percent, active: b.active !== false });
    return { ok: true };
  }

  // ---------- клиенты ----------
  @Roles('operator', 'partner')
  @Get('clients')
  async clients(@Who() who: Principal, @Query('q') q?: string, @Query('serviceId') serviceId?: string) {
    const sid = this.service(who, serviceId);
    const term = String(q ?? '').trim();
    const digits = term.replace(/\D/g, '');
    const rows = (
      await this.db.query(
        `SELECT c.id, c.phone, c.name, c.category, c.bonus, c.note, count(o.id) AS orders, count(o.id) FILTER (WHERE o.state='done') AS done,
                COALESCE(sum(o.total) FILTER (WHERE o.state='done'), 0) AS spent, max(o.created_at) AS last_at
         FROM clients c JOIN orders o ON o.client_id = c.id AND o.service_id = $1
         WHERE c.phone <> 'street' AND ($2 = '' OR c.name ILIKE '%' || $2 || '%' OR ($3 <> '' AND c.phone LIKE '%' || $3 || '%'))
         GROUP BY c.id ORDER BY max(o.created_at) DESC LIMIT 200`,
        [sid, term, digits],
      )
    ).rows;
    return rows.map((c) => ({ id: Number(c.id), phone: c.phone, name: c.name, category: c.category, bonus: Number(c.bonus), note: c.note, orders: Number(c.orders), done: Number(c.done), spent: Number(c.spent), lastAt: c.last_at }));
  }

  @Roles('operator')
  @Post('clients/:id')
  async saveClient(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { name?: string; category?: string; note?: string }) {
    if (!['normal', 'white', 'grey', 'black'].includes(String(b?.category))) throw new BadRequestException('список: normal, white, grey или black');
    const r = await this.db.query('UPDATE clients SET name=$2, category=$3, note=$4 WHERE id=$1 RETURNING id', [id, str(b.name, 80), b.category, str(b.note, 500)]);
    if (!r.rows[0]) throw new BadRequestException('клиент не найден');
    await this.audit.log(who, 'client_save', 'client', id, { category: b.category });
    return { ok: true };
  }

  // ---------- свой справочник адресов ----------
  /** Подсказка адресов по первым буквам: сначала те, что начинаются с набранного, затем частые. */
  @Roles('operator', 'partner', 'system')
  @Get('places')
  async places(@Who() who: Principal, @Query('q') q?: string, @Query('serviceId') serviceId?: string, @Query('all') all?: string) {
    const sid = this.service(who, serviceId);
    const term = String(q ?? '').trim();
    const rows = (
      await this.db.query(
        `SELECT id, name, alias, kind, lat, lon, uses FROM places
         WHERE service_id=$1 AND ($2 = '' OR name ILIKE '%' || $2 || '%' OR alias ILIKE '%' || $2 || '%')
         ORDER BY (name ILIKE $2 || '%') DESC, uses DESC, name LIMIT $3`,
        [sid, term, all ? 2000 : 12],
      )
    ).rows;
    const own = rows.map((p) => ({ id: p.id as number | null, name: p.name as string, alias: p.alias as string | null, kind: p.kind as string | null, city: null as string | null, lat: p.lat as number | null, lon: p.lon as number | null, uses: p.uses as number, source: 'own' }));
    if (all || term.length < 2 || own.length >= 12) return own;
    // затем свои геоданные (улицы, дома, места из карты), ближе к центру службы выше
    const like = term.toLowerCase().replace(/[‘’ʻʼ`´]/g, "'").replace(/ё/g, 'е').replace(/\s+/g, ' ').replace(/[%_\\]/g, (m) => '\\' + m);
    const center = ((await this.db.query('SELECT settings FROM services WHERE id=$1', [sid])).rows[0]?.settings?.center ?? { lat: 40.8087, lon: 69.1988 }) as { lat: number; lon: number };
    const geo = (
      await this.db.query(
        `SELECT kind, name, alt, city, lat, lon FROM geo_objects WHERE search LIKE '%' || $1 || '%'
         ORDER BY (search LIKE $1 || '%') DESC, round((((lat - $2) ^ 2 + ((lon - $3) * 0.76) ^ 2) * 400)::numeric, 0), (kind = 'place') DESC, length(name) LIMIT $4`,
        [like, center.lat, center.lon, 12 - own.length],
      )
    ).rows;
    const have = new Set(own.map((p) => p.name.toLowerCase()));
    return [...own, ...geo.filter((g) => !have.has(String(g.name).toLowerCase())).map((g) => ({ id: null, name: g.name, alias: g.alt, kind: g.kind, city: g.city, lat: g.lat, lon: g.lon, uses: 0, source: 'map' }))];
  }

  /**
   * Запомнить адрес: оператор выбрал название и поставил точку. Новое название добавляется, у известного
   * появляются координаты (если их не было или точку явно правят) и растёт счётчик выбора.
   */
  @Roles('operator')
  @Post('places')
  async savePlace(@Who() who: Principal, @Body() b: { serviceId?: number; name?: string; alias?: string; kind?: string; lat?: number; lon?: number; fix?: boolean }) {
    const sid = this.service(who, b?.serviceId);
    const name = str(b?.name, 120);
    if (!name) throw new BadRequestException('не указано название');
    const lat = b.lat == null ? null : Number(b.lat), lon = b.lon == null ? null : Number(b.lon);
    if ((lat != null && !(Math.abs(lat) <= 90)) || (lon != null && !(Math.abs(lon) <= 180))) throw new BadRequestException('координаты указаны неверно');
    const r = await this.db.query(
      `INSERT INTO places (service_id, name, alias, kind, lat, lon, uses) VALUES ($1,$2,$3,$4,$5,$6,1)
       ON CONFLICT (service_id, lower(name)) DO UPDATE SET uses = places.uses + 1,
         lat = CASE WHEN $7 OR places.lat IS NULL THEN COALESCE(EXCLUDED.lat, places.lat) ELSE places.lat END,
         lon = CASE WHEN $7 OR places.lon IS NULL THEN COALESCE(EXCLUDED.lon, places.lon) ELSE places.lon END,
         alias = COALESCE(EXCLUDED.alias, places.alias), kind = COALESCE(EXCLUDED.kind, places.kind)
       RETURNING id`,
      [sid, name, str(b.alias, 120), str(b.kind, 40), lat, lon, b.fix === true],
    );
    return { id: r.rows[0].id };
  }

  /** Загрузка списка адресов (например из Такси Мастер): только администратор. Известные названия не затираются. */
  @Roles()
  @Post('places-import')
  async importPlaces(@Who() who: Principal, @Body() b: { serviceId?: number; items?: { name?: string; alias?: string; kind?: string }[] }) {
    const sid = this.service(who, b?.serviceId);
    if (!Array.isArray(b?.items) || b.items.length > 5000) throw new BadRequestException('нужен список до 5000 адресов');
    let added = 0;
    for (const it of b.items) {
      const name = str(it?.name, 120);
      if (!name) continue;
      const r = await this.db.query('INSERT INTO places (service_id, name, alias, kind) VALUES ($1,$2,$3,$4) ON CONFLICT (service_id, lower(name)) DO NOTHING', [sid, name, str(it.alias, 120), str(it.kind, 40)]);
      added += r.rowCount ?? 0;
    }
    await this.audit.log(who, 'places_import', 'place', null, { sent: b.items.length, added });
    return { added, skipped: b.items.length - added };
  }

  @Roles()
  @Post('places-delete')
  async deletePlace(@Who() who: Principal, @Body() b: { id: number }) {
    await this.db.query('DELETE FROM places WHERE id=$1 AND ($2::int IS NULL OR service_id=$2)', [Number(b?.id), who.serviceId]);
    return { ok: true };
  }

  // ---------- сотрудники ----------
  /** Отключить или включить сотрудника, сменить ему пароль: только администратор. Себя отключить нельзя. */
  @Roles()
  @Post('staff/:id')
  async saveStaff(@Who() who: Principal, @Param('id', ParseIntPipe) id: number, @Body() b: { active?: boolean; password?: string; fullName?: string }) {
    const row = (await this.db.query('SELECT login, service_id FROM staff WHERE id=$1', [id])).rows[0];
    if (!row || (who.serviceId != null && row.service_id !== who.serviceId)) throw new BadRequestException('сотрудник не найден');
    if (b.active === false && who.kind === 'staff' && who.id === id) throw new BadRequestException('себя отключить нельзя');
    if (b.active != null) await this.db.query('UPDATE staff SET active=$2, token_version = token_version + 1 WHERE id=$1', [id, b.active === true]);
    if (b.fullName != null) await this.db.query('UPDATE staff SET full_name=$2 WHERE id=$1', [id, str(b.fullName, 80) ?? '']);
    if (b.password) {
      try {
        await this.auth.setStaffPassword(row.login, String(b.password));
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
    }
    await this.audit.log(who, 'staff_save', 'staff', id, { active: b.active, passwordChanged: !!b.password });
    return { ok: true };
  }

  // ---------- маршрут ----------
  /** Путь по дорогам между двумя точками: длина, время, линия и повороты. Для оператора и для навигатора водителя. */
  @Roles('operator', 'partner', 'driver', 'system')
  @Get('route')
  route(@Query('from') from: string, @Query('to') to: string, @Query('steps') steps?: string, @Query('lang') lang?: string) {
    const p = (v: string, n: string) => {
      const [lat, lon] = String(v ?? '').split(',').map(Number);
      if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) throw new BadRequestException(`${n}: нужны широта и долгота через запятую`);
      return { lat, lon };
    };
    return this.routing.route(p(from, 'from'), p(to, 'to'), steps === '1', lang === 'uz' ? 'uz' : 'ru');
  }
}
