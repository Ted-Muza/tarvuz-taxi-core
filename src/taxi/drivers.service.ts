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

  async groupOf(driverId: number): Promise<number> {
    const r = (await this.db.query('SELECT group_id FROM drivers WHERE id=$1 AND active', [driverId])).rows[0];
    if (!r) throw new NotFoundException('водитель не найден');
    return r.group_id;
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

  async ledger(driverId: number, limit = 50) {
    const rows = (await this.db.query('SELECT at, amount, kind, order_id, note FROM driver_ledger WHERE driver_id=$1 ORDER BY id DESC LIMIT $2', [driverId, Math.min(limit, 200)])).rows;
    return rows.map((r) => ({ at: r.at, amount: Number(r.amount), kind: r.kind, orderId: r.order_id == null ? null : Number(r.order_id), note: r.note }));
  }
}
