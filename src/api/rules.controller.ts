import { BadRequestException, Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Roles, Who } from '../auth/auth.guard';
import { Principal } from '../auth/auth.service';
import { haversineM } from '../core';
import { DbService } from '../db/db.service';
import { AuditService } from '../taxi/audit.service';
import { DISPATCH_DEFAULTS } from '../taxi/orders.service';
import { RoutingService } from '../taxi/routing.service';
import tmTariffs from '../../seed/tm_tariffs.json';

/** Заготовки тарифов, снятые из Такси Мастер 26.12.2026: числа те же, что там; notCounted — чего свой таксометр пока не считает. */
interface TariffTemplate { code: string; name: string; params: Record<string, unknown>; not_counted: string[]; notes: string[] }
const TEMPLATES = tmTariffs as TariffTemplate[];

const LIMITS: Record<keyof typeof DISPATCH_DEFAULTS, [number, number]> = {
  radius_m: [50, 20000], offer_timeout_s: [5, 120], max_offers: [1, 20], min_balance: [-10_000_000, 10_000_000],
  prelim_lead_min: [1, 180], refuse_window_s: [0, 3600], air_radius_m: [100, 100000],
  next_radius_m: [0, 5000], next_from_m: [100, 20000],
};

/** Правила службы: группы экипажей с комиссией и правилами раздачи заказов, причины отмены, настройки, адрес по точке. */
@Controller()
export class RulesController {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly routing: RoutingService) {}

  private service(who: Principal, q?: string | number | null): number {
    const id = Number(q ?? who.serviceId ?? 1);
    if (!Number.isInteger(id) || id <= 0) throw new BadRequestException('неверная служба');
    if (who.serviceId != null && who.serviceId !== id) throw new BadRequestException('чужая служба');
    return id;
  }

  // ---------- группы экипажей ----------
  @Roles('operator', 'partner')
  @Get('groups-full')
  async groups(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    const rows = (
      await this.db.query(
        `SELECT g.id, g.name, g.kind, g.level, g.tariff_id, g.dispatch, t.name AS tariff_name, r.id AS rule_id, r.percent, r.fixed, r.credit,
                (SELECT count(*) FROM drivers d WHERE d.group_id = g.id AND d.active) AS drivers
         FROM crew_groups g JOIN tariffs t ON t.id = g.tariff_id JOIN settlement_rules r ON r.id = g.settlement_rule_id WHERE g.service_id=$1 ORDER BY g.level, g.id`,
        [this.service(who, serviceId)],
      )
    ).rows;
    return rows.map((g) => ({
      id: g.id, name: g.name, level: g.level, tariffId: g.tariff_id, tariffName: g.tariff_name, percent: Number(g.percent), fixed: Number(g.fixed), credit: g.credit,
      dispatch: { ...DISPATCH_DEFAULTS, ...(g.dispatch ?? {}) }, drivers: Number(g.drivers),
    }));
  }

  /** Новая группа или правка существующей (id в теле): название, тариф, комиссия службы, правила раздачи заказов. Только администратор. */
  @Roles()
  @Post('groups-full')
  async saveGroup(@Who() who: Principal, @Body() b: { id?: number; serviceId?: number; name?: string; tariffId?: number; percent?: number; fixed?: number; level?: number; dispatch?: Record<string, unknown> }) {
    const sid = this.service(who, b?.serviceId);
    const name = String(b?.name ?? '').trim().slice(0, 60);
    if (!name) throw new BadRequestException('не указано название группы');
    const tariff = (await this.db.query('SELECT id FROM tariffs WHERE id=$1 AND service_id=$2', [Number(b?.tariffId), sid])).rows[0];
    if (!tariff) throw new BadRequestException('не выбран тариф');
    const percent = Number(b?.percent ?? 0), fixed = Math.round(Number(b?.fixed ?? 0));
    if (!(percent >= 0 && percent <= 100) || !(fixed >= 0 && fixed <= 1_000_000)) throw new BadRequestException('комиссия: процент от 0 до 100, сумма от 0');
    const level = b?.level == null ? null : Number(b.level);
    if (level != null && ![1, 2, 3, 4].includes(level)) throw new BadRequestException('класс: от 1 (Старт) до 4 (Бизнес)');
    const dispatch: Record<string, number> = {};
    for (const [k, [min, max]] of Object.entries(LIMITS)) {
      const v = b?.dispatch?.[k];
      if (v == null || v === '') continue;
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < min || n > max) throw new BadRequestException(`правило ${k}: допустимо от ${min} до ${max}`);
      dispatch[k] = n;
    }
    try {
      const id = await this.db.tx(async (db) => {
        if (b.id) {
          const g = (await db.query('SELECT id, settlement_rule_id FROM crew_groups WHERE id=$1 AND service_id=$2 FOR UPDATE', [Number(b.id), sid])).rows[0];
          if (!g) throw new BadRequestException('группа не найдена');
          // правило расчётов может быть общим для нескольких групп: тогда этой группе заводится своё
          const shared = Number((await db.query('SELECT count(*) AS n FROM crew_groups WHERE settlement_rule_id=$1', [g.settlement_rule_id])).rows[0].n) > 1;
          let ruleId = g.settlement_rule_id as number;
          if (shared) ruleId = (await db.query('INSERT INTO settlement_rules (service_id, name, percent, fixed) VALUES ($1,$2,$3,$4) RETURNING id', [sid, `${name} #${g.id}`, percent, fixed])).rows[0].id;
          else await db.query('UPDATE settlement_rules SET percent=$2, fixed=$3 WHERE id=$1', [ruleId, percent, fixed]);
          await db.query('UPDATE crew_groups SET name=$2, tariff_id=$3, settlement_rule_id=$4, dispatch=$5, level=COALESCE($6, level) WHERE id=$1', [g.id, name, tariff.id, ruleId, JSON.stringify(dispatch), level]);
          return g.id as number;
        }
        const ruleId = (await db.query('INSERT INTO settlement_rules (service_id, name, percent, fixed) VALUES ($1,$2,$3,$4) RETURNING id', [sid, `${name} ${Date.now() % 100000}`, percent, fixed])).rows[0].id;
        return (await db.query('INSERT INTO crew_groups (service_id, name, tariff_id, settlement_rule_id, dispatch, level) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [sid, name, tariff.id, ruleId, JSON.stringify(dispatch), level ?? 2])).rows[0].id as number;
      });
      await this.audit.log(who, 'group_save', 'group', id, { name, level, percent, fixed, dispatch });
      return { id };
    } catch (e) {
      if ((e as { code?: string })?.code === '23505') throw new BadRequestException('группа с таким названием уже есть');
      throw e;
    }
  }

  /** Заготовки тарифов из Такси Мастер и отметка, какие из них уже добавлены в службу. */
  @Roles('operator', 'partner')
  @Get('tariff-templates')
  async templates(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    const have = new Set((await this.db.query('SELECT code FROM tariffs WHERE service_id=$1', [this.service(who, serviceId)])).rows.map((r) => r.code as string));
    return TEMPLATES.map((t) => ({ code: t.code, name: t.name, params: t.params, notCounted: t.not_counted, notes: t.notes, added: have.has(`tm-${t.code}`) }));
  }

  /**
   * Новый тариф: копией существующего (name + copyFrom) или из заготовки Такси Мастер (template).
   * Только администратор. Числа потом правятся в разделе «Тарифы». Черту города можно взять у другого тарифа (boundaryFrom).
   */
  @Roles()
  @Post('tariffs-new')
  async newTariff(@Who() who: Principal, @Body() b: { serviceId?: number; name?: string; copyFrom?: number; template?: string; boundaryFrom?: number }) {
    const sid = this.service(who, b?.serviceId);
    if (b?.template) {
      const tpl = TEMPLATES.find((t) => t.code === String(b.template));
      if (!tpl) throw new BadRequestException('заготовка не найдена');
      const params: Record<string, unknown> = { ...tpl.params, tm_unverified: true };
      if (tpl.not_counted.length) params.tm_not_counted = tpl.not_counted;
      if (tpl.notes.length) params.tm_notes = tpl.notes;
      if (b.boundaryFrom) {
        const from = (await this.db.query('SELECT params FROM tariffs WHERE id=$1 AND service_id=$2', [Number(b.boundaryFrom), sid])).rows[0];
        if (Array.isArray(from?.params?.city_polygon) && from.params.city_polygon.length >= 3) params.city_polygon = from.params.city_polygon;
      }
      try {
        const id = (await this.db.query('INSERT INTO tariffs (service_id, code, name, params) VALUES ($1,$2,$3,$4) RETURNING id', [sid, `tm-${tpl.code}`, tpl.name, JSON.stringify(params)])).rows[0].id;
        await this.audit.log(who, 'tariff_create', 'tariff', id, { name: tpl.name, template: tpl.code });
        return { id };
      } catch (e) {
        if ((e as { code?: string })?.code === '23505') throw new BadRequestException('этот тариф уже добавлен');
        throw e;
      }
    }
    const name = String(b?.name ?? '').trim().slice(0, 60);
    if (!name) throw new BadRequestException('не указано название тарифа');
    const src = (await this.db.query('SELECT params FROM tariffs WHERE id=$1 AND service_id=$2', [Number(b?.copyFrom), sid])).rows[0];
    if (!src) throw new BadRequestException('не выбран тариф для копии');
    const id = (await this.db.query('INSERT INTO tariffs (service_id, code, name, params) VALUES ($1,$2,$3,$4) RETURNING id', [sid, `t${Date.now().toString(36)}`, name, JSON.stringify({ ...src.params, name })])).rows[0].id;
    await this.audit.log(who, 'tariff_create', 'tariff', id, { name, copyFrom: b.copyFrom });
    return { id };
  }

  // ---------- причины отмены ----------
  @Roles('operator', 'partner')
  @Get('cancel-reasons-all')
  async reasons(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    return (await this.db.query('SELECT id, actor, text, active FROM cancel_reasons WHERE service_id=$1 ORDER BY actor, id', [this.service(who, serviceId)])).rows;
  }

  @Roles()
  @Post('cancel-reasons-all')
  async saveReason(@Who() who: Principal, @Body() b: { id?: number; serviceId?: number; actor?: string; text?: string; active?: boolean }) {
    const sid = this.service(who, b?.serviceId);
    if (b.id) {
      await this.db.query('UPDATE cancel_reasons SET active=$3 WHERE id=$1 AND service_id=$2', [Number(b.id), sid, b.active !== false]);
      return { ok: true };
    }
    const text = String(b?.text ?? '').trim().slice(0, 80);
    if (!['client', 'driver', 'operator'].includes(String(b?.actor)) || !text) throw new BadRequestException('нужны текст причины и чья она: client, driver или operator');
    await this.db.query('INSERT INTO cancel_reasons (service_id, actor, text) VALUES ($1,$2,$3) ON CONFLICT (service_id, actor, text) DO UPDATE SET active=true', [sid, b.actor, text]);
    return { ok: true };
  }

  // ---------- настройки службы ----------
  @Roles('operator', 'partner')
  @Get('service-settings')
  async settings(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    const s = (await this.db.query('SELECT name, settings FROM services WHERE id=$1', [this.service(who, serviceId)])).rows[0];
    const v = s?.settings ?? {};
    return { name: s?.name, enforceLicence: v.enforce_licence === true, taxPercent: Number(v.tax_percent ?? 0), center: v.center ?? null };
  }

  /** Настройки: проверять ли лицензию при выходе на линию, удерживать ли налог с оборота водителя, центр службы на карте. Только администратор. */
  @Roles()
  @Post('service-settings')
  async saveSettings(@Who() who: Principal, @Body() b: { serviceId?: number; enforceLicence?: boolean; taxPercent?: number; center?: { lat: number; lon: number } }) {
    const sid = this.service(who, b?.serviceId);
    const tax = Number(b?.taxPercent ?? 0);
    if (!(tax >= 0 && tax <= 20)) throw new BadRequestException('налог: от 0 до 20 процентов');
    const patch: Record<string, unknown> = { enforce_licence: b?.enforceLicence === true, tax_percent: tax };
    if (b?.center && Math.abs(Number(b.center.lat)) <= 90 && Math.abs(Number(b.center.lon)) <= 180) patch.center = { lat: Number(b.center.lat), lon: Number(b.center.lon) };
    await this.db.query('UPDATE services SET settings = settings || $2::jsonb WHERE id=$1', [sid, JSON.stringify(patch)]);
    await this.audit.log(who, 'settings_save', 'service', sid, patch);
    return { ok: true };
  }

  // ---------- адрес по точке ----------
  /**
   * Что находится в этой точке: сначала свой справочник адресов (в 60 м), затем объекты карты (в 50 м), затем название ближайшей улицы.
   * Нужен оператору, когда он ставит точку на карте, и водителю для заказа с бордюра.
   */
  @Roles('operator', 'partner', 'driver', 'system')
  @Get('geo/reverse')
  async reverse(@Who() who: Principal, @Query('lat') la: string, @Query('lon') lo: string) {
    const lat = Number(la), lon = Number(lo);
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) throw new BadRequestException('нужны широта и долгота');
    const nearest = (rows: { name: string; lat: number; lon: number }[], max: number) => {
      let best: { name: string; m: number } | null = null;
      for (const r of rows) {
        const m = haversineM(lat, lon, r.lat, r.lon);
        if (m <= max && (!best || m < best.m)) best = { name: r.name, m };
      }
      return best;
    };
    const box = [lat - 0.0008, lat + 0.0008, lon - 0.0011, lon + 0.0011];
    const own = nearest((await this.db.query('SELECT name, lat, lon FROM places WHERE lat BETWEEN $1 AND $2 AND lon BETWEEN $3 AND $4 AND ($5::int IS NULL OR service_id=$5)', [...box, who.serviceId])).rows, 60);
    if (own) return { text: own.name, source: 'own' };
    const obj = nearest((await this.db.query(`SELECT name, lat, lon FROM geo_objects WHERE lat BETWEEN $1 AND $2 AND lon BETWEEN $3 AND $4 AND kind IN ('poi', 'house')`, box)).rows, 50);
    const street = await this.routing.nearestStreet(lat, lon);
    if (obj) return { text: street && !obj.name.includes(street) ? `${obj.name}, ${street}` : obj.name, source: 'map' };
    if (street) return { text: street, source: 'street' };
    return { text: null, source: null };
  }
}
