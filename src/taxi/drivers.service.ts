import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';

@Injectable()
export class DriversService {
  constructor(private readonly db: DbService) {}

  async setOnline(driverId: number, online: boolean) {
    const r = await this.db.query('UPDATE drivers SET online=$2, seen_at=now() WHERE id=$1 AND active RETURNING id, service_id, online', [driverId, online]);
    if (!r.rows[0]) throw new NotFoundException('водитель не найден');
    return r.rows[0] as { id: number; service_id: number; online: boolean };
  }

  async position(driverId: number, lat: number, lon: number) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new BadRequestException('неверные координаты');
    const r = await this.db.query('UPDATE drivers SET lat=$2, lon=$3, seen_at=now() WHERE id=$1 AND active', [driverId, lat, lon]);
    if (!r.rowCount) throw new NotFoundException('водитель не найден');
    return { ok: true };
  }

  /** Все группы, заказы которых водитель берёт: основная и включённые дополнительные. */
  async groupsOf(driverId: number): Promise<number[]> {
    const r = (await this.db.query('SELECT group_id FROM drivers WHERE id=$1 AND active', [driverId])).rows[0];
    if (!r) throw new NotFoundException('водитель не найден');
    const extra = (await this.db.query('SELECT group_id FROM driver_groups WHERE driver_id=$1 AND enabled', [driverId])).rows.map((x) => x.group_id as number);
    return [...new Set([r.group_id as number, ...extra])];
  }

  /** Оператор отмечает, заказы каких ещё групп согласился брать водитель. Группы только своей службы. */
  async setExtraGroups(driverId: number, groupIds: number[]) {
    const d = (await this.db.query('SELECT service_id, group_id FROM drivers WHERE id=$1 AND active', [driverId])).rows[0];
    if (!d) throw new NotFoundException('водитель не найден');
    const ids = [...new Set(groupIds.map(Number))].filter((g) => g !== d.group_id);
    const ok = (await this.db.query('SELECT id FROM crew_groups WHERE service_id=$1 AND id = ANY($2)', [d.service_id, ids])).rows.map((x) => x.id as number);
    if (ok.length !== ids.length) throw new BadRequestException('группа не найдена в службе водителя');
    await this.db.tx(async (db) => {
      await db.query('DELETE FROM driver_groups WHERE driver_id=$1', [driverId]);
      for (const g of ok) await db.query('INSERT INTO driver_groups (driver_id, group_id) VALUES ($1,$2)', [driverId, g]);
    });
    return { driverId, groups: await this.groupsOf(driverId) };
  }

  async positionOf(driverId: number): Promise<{ lat: number | null; lon: number | null }> {
    const r = (await this.db.query('SELECT lat, lon FROM drivers WHERE id=$1', [driverId])).rows[0];
    return { lat: r?.lat ?? null, lon: r?.lon ?? null };
  }

  async serviceOf(driverId: number): Promise<number> {
    const r = (await this.db.query('SELECT service_id FROM drivers WHERE id=$1', [driverId])).rows[0];
    if (!r) throw new NotFoundException('водитель не найден');
    return r.service_id;
  }

  /** Водители службы для карты и панели оператора. */
  async list(serviceId: number) {
    const rows = (
      await this.db.query(
        `SELECT id, full_name, callsign, car, group_id, online, on_break, busy_order_id, lat, lon, seen_at, balance, priority
         FROM drivers WHERE service_id=$1 AND active ORDER BY callsign NULLS LAST, id`,
        [serviceId],
      )
    ).rows;
    return rows.map((d) => ({
      id: d.id, name: d.full_name, callsign: d.callsign, car: d.car, groupId: d.group_id,
      status: !d.online ? 'offline' : d.on_break ? 'break' : d.busy_order_id != null ? 'busy' : 'free',
      orderId: d.busy_order_id == null ? null : Number(d.busy_order_id),
      lat: d.lat, lon: d.lon, seenAt: d.seen_at, balance: Number(d.balance), priority: d.priority,
    }));
  }

  /**
   * Оборот водителя за календарный месяц и с начала года: сумма выполненных поездок и комиссия службы.
   * Нужен водителю для его налога с оборота, службе для учёта своей выручки (комиссии).
   */
  async turnover(driverId: number, month: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new BadRequestException('месяц в виде ГГГГ-ММ');
    const from = `${month}-01`;
    const q = (where: string) =>
      this.db.query(
        `SELECT count(*) AS rides, COALESCE(sum(o.total), 0) AS total,
                COALESCE((SELECT -sum(l.amount) FROM driver_ledger l JOIN orders x ON x.id = l.order_id
                          WHERE l.driver_id = $1 AND l.kind = 'commission' AND ${where.replace(/o\./g, 'x.')}), 0) AS commission
         FROM orders o WHERE o.driver_id = $1 AND o.state = 'done' AND ${where}`,
        [driverId, from],
      );
    const tz = `AT TIME ZONE 'Asia/Tashkent'`;
    const m = (await q(`date_trunc('month', o.finished_at ${tz}) = $2::date`)).rows[0];
    const y = (await q(`date_trunc('year', o.finished_at ${tz}) = date_trunc('year', $2::date) AND o.finished_at ${tz} < ($2::date + interval '1 month')`)).rows[0];
    const n = (r: any) => ({ rides: Number(r.rides), total: Number(r.total), commission: Number(r.commission) });
    return { driverId, month, monthTotals: n(m), yearToDate: n(y) };
  }

  async cancelReasons(serviceId: number) {
    const rows = (await this.db.query('SELECT actor, text FROM cancel_reasons WHERE service_id=$1 AND active ORDER BY id', [serviceId])).rows;
    const out: Record<string, string[]> = { client: [], driver: [], operator: [] };
    for (const r of rows) out[r.actor].push(r.text);
    return out;
  }

  async ledger(driverId: number, limit = 50) {
    const rows = (await this.db.query('SELECT at, amount, kind, order_id, note FROM driver_ledger WHERE driver_id=$1 ORDER BY id DESC LIMIT $2', [driverId, Math.min(limit, 200)])).rows;
    return rows.map((r) => ({ at: r.at, amount: Number(r.amount), kind: r.kind, orderId: r.order_id == null ? null : Number(r.order_id), note: r.note }));
  }
}
