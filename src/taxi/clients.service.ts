import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { normPhone } from './orders.service';

@Injectable()
export class ClientsService {
  constructor(private readonly db: DbService) {}

  /**
   * Карточка звонящего: кто это, сколько заказывал, последний и самый частый маршрут, история.
   * Заказы Tarvuz Go сюда добавятся после объединения с сервером доставки.
   */
  async card(rawPhone: string) {
    const phone = normPhone(rawPhone);
    const c = (await this.db.query('SELECT id, phone, name, category, bonus, note FROM clients WHERE phone=$1', [phone])).rows[0];
    if (!c) return { known: false, phone };
    const stats = (
      await this.db.query(
        `SELECT count(*) FILTER (WHERE state='done') AS done, count(*) FILTER (WHERE state='cancelled') AS cancelled,
                count(*) FILTER (WHERE state='no_show') AS no_show, count(*) FILTER (WHERE source='app') AS from_app,
                count(*) FILTER (WHERE source IN ('phone','ivr')) AS from_phone
         FROM orders WHERE client_id=$1`,
        [c.id],
      )
    ).rows[0];
    const history = (
      await this.db.query(
        `SELECT id, created_at, state, pickup_text, dest_text, total, cancel_reason FROM orders WHERE client_id=$1 ORDER BY created_at DESC LIMIT 20`,
        [c.id],
      )
    ).rows.map((o) => ({ id: Number(o.id), at: o.created_at, state: o.state, pickup: o.pickup_text, destination: o.dest_text, total: o.total == null ? null : Number(o.total), cancelReason: o.cancel_reason }));
    const frequent = (
      await this.db.query(
        `SELECT pickup_text, dest_text, count(*) AS times FROM orders WHERE client_id=$1 AND state='done' AND dest_text IS NOT NULL
         GROUP BY pickup_text, dest_text ORDER BY count(*) DESC, max(created_at) DESC LIMIT 1`,
        [c.id],
      )
    ).rows[0];
    const addresses = (
      await this.db.query(
        `SELECT text FROM (SELECT pickup_text AS text, created_at FROM orders WHERE client_id=$1
                           UNION ALL SELECT dest_text, created_at FROM orders WHERE client_id=$1 AND dest_text IS NOT NULL) a
         GROUP BY text ORDER BY max(created_at) DESC LIMIT 3`,
        [c.id],
      )
    ).rows.map((r) => r.text);
    // те же адреса с последними известными координатами: оператор выбирает адрес и точка на карте ставится сама
    const points = (
      await this.db.query(
        `SELECT text, (array_agg(lat ORDER BY created_at DESC) FILTER (WHERE lat IS NOT NULL))[1] AS lat,
                (array_agg(lon ORDER BY created_at DESC) FILTER (WHERE lon IS NOT NULL))[1] AS lon
         FROM (SELECT pickup_text AS text, pickup_lat AS lat, pickup_lon AS lon, created_at FROM orders WHERE client_id=$1
               UNION ALL SELECT dest_text, dest_lat, dest_lon, created_at FROM orders WHERE client_id=$1 AND dest_text IS NOT NULL) a
         GROUP BY text ORDER BY max(created_at) DESC LIMIT 3`,
        [c.id],
      )
    ).rows.map((r) => ({ text: r.text as string, lat: r.lat as number | null, lon: r.lon as number | null }));
    const active = (await this.db.query(`SELECT id, state FROM orders WHERE client_id=$1 AND state NOT IN ('done','cancelled','no_show') ORDER BY created_at DESC LIMIT 1`, [c.id])).rows[0];
    return {
      known: true,
      phone: c.phone,
      name: c.name,
      category: c.category,
      bonus: Number(c.bonus),
      note: c.note,
      orders: { done: Number(stats.done), cancelled: Number(stats.cancelled), noShow: Number(stats.no_show), fromApp: Number(stats.from_app), fromPhone: Number(stats.from_phone) },
      activeOrder: active ? { id: Number(active.id), state: active.state } : null,
      frequentRoute: frequent ? { pickup: frequent.pickup_text, destination: frequent.dest_text, times: Number(frequent.times) } : null,
      lastAddresses: addresses,
      lastPoints: points,
      history,
    };
  }
}
