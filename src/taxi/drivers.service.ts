import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { modeOf, savePositions } from './positions';

@Injectable()
export class DriversService {
  constructor(private readonly db: DbService) {}

  /**
   * Выход на линию и уход с неё. Каждый выход открывает смену, уход закрывает: по сменам считаются часы на линии.
   * Лицензия проверяется, только если это включено в настройках службы (enforce_licence): тогда
   * без номера лицензии или с истёкшим сроком на линию не выйти. По умолчанию проверка только в отчёте.
   */
  async setOnline(driverId: number, online: boolean) {
    if (online) {
      const d = (
        await this.db.query(
          `SELECT d.licence_no, d.licence_until < (now() AT TIME ZONE 'Asia/Tashkent')::date AS expired, s.settings
           FROM drivers d JOIN services s ON s.id = d.service_id WHERE d.id=$1 AND d.active`,
          [driverId],
        )
      ).rows[0];
      if (d?.settings?.enforce_licence) {
        if (d.expired) throw new ConflictException('срок лицензии истёк: обновите лицензию и сообщите оператору');
        if (!d.licence_no) throw new ConflictException('в карточке водителя не указана лицензия');
      }
    }
    const r = await this.db.query('UPDATE drivers SET online=$2, on_break=false, break_reason=NULL, seen_at=now() WHERE id=$1 AND active RETURNING id, service_id, online', [driverId, online]);
    if (!r.rows[0]) throw new NotFoundException('водитель не найден');
    if (online) await this.db.query('INSERT INTO driver_sessions (driver_id) VALUES ($1) ON CONFLICT (driver_id) WHERE ended_at IS NULL DO NOTHING', [driverId]);
    else await this.db.query(`UPDATE driver_sessions SET ended_at = now(), end_reason = 'driver' WHERE driver_id=$1 AND ended_at IS NULL`, [driverId]);
    return r.rows[0] as { id: number; service_id: number; online: boolean };
  }

  /**
   * Свободный водитель, от которого давно нет связи, снимается с линии, а его смена закрывается временем
   * последней связи. Иначе в отчёте он «работал» бы всю ночь с выключенным телефоном.
   */
  async closeLostSessions(minutes = 30): Promise<number> {
    const r = await this.db.query(
      `WITH lost AS (UPDATE drivers SET online = false, on_break = false, break_reason = NULL WHERE online AND busy_order_id IS NULL AND seen_at < now() - make_interval(mins => $1) RETURNING id, seen_at)
       UPDATE driver_sessions s SET ended_at = GREATEST(lost.seen_at, s.started_at), end_reason = 'lost' FROM lost WHERE s.driver_id = lost.id AND s.ended_at IS NULL`,
      [minutes],
    );
    return r.rowCount ?? 0;
  }

  /**
   * Текущее положение водителя. Оно же дописывается в историю дня с отметкой, чем он занят.
   * t — время точки на телефоне (секунды): нужно, когда точки досылаются после обрыва связи.
   */
  async position(driverId: number, lat: number, lon: number, t?: number) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new BadRequestException('неверные координаты');
    const d = (await this.db.query('SELECT d.busy_order_id, o.state FROM drivers d LEFT JOIN orders o ON o.id = d.busy_order_id WHERE d.id=$1 AND d.active', [driverId])).rows[0];
    if (!d) throw new NotFoundException('водитель не найден');
    const now = Date.now() / 1000;
    const at = typeof t === 'number' && Number.isFinite(t) && t > now - 86400 && t < now + 300 ? t : now;
    if (at >= now - 60) await this.db.query('UPDATE drivers SET lat=$2, lon=$3, seen_at=now() WHERE id=$1', [driverId, lat, lon]);
    else await this.db.query('UPDATE drivers SET seen_at=now() WHERE id=$1', [driverId]); // досланная старая точка не двигает машину на карте
    const mode = modeOf(d.state);
    await savePositions(this.db, driverId, [{ t: at, lat, lon }], mode, mode === 'free' ? null : Number(d.busy_order_id));
    return { ok: true };
  }

  /** Все группы, заказы которых водитель берёт: своя и включённые, на которые у него есть право. */
  async groupsOf(driverId: number): Promise<number[]> {
    if (!(await this.db.query('SELECT 1 FROM drivers WHERE id=$1 AND active', [driverId])).rowCount) throw new NotFoundException('водитель не найден');
    return (await this.db.query('SELECT group_id FROM driver_takes WHERE driver_id=$1 ORDER BY group_id', [driverId])).rows.map((x) => x.group_id as number);
  }

  /**
   * Что водитель берёт и что мог бы брать: своя группа (выключить нельзя), все классы ниже неё и то, что разрешил
   * администратор. У каждой своя комиссия: с чужой группы удерживается её правило, а не правило группы водителя.
   */
  async takes(driverId: number) {
    const rows = (
      await this.db.query(
        `SELECT g.id, g.name, g.level, r.percent, r.fixed, (g.id = d.group_id) AS main, (t.group_id IS NOT NULL) AS taken
         FROM drivers d JOIN crew_groups mine ON mine.id = d.group_id JOIN crew_groups g ON g.service_id = d.service_id
         JOIN settlement_rules r ON r.id = g.settlement_rule_id
         LEFT JOIN driver_groups x ON x.driver_id = d.id AND x.group_id = g.id
         LEFT JOIN driver_takes t ON t.driver_id = d.id AND t.group_id = g.id
         WHERE d.id=$1 AND (g.id = d.group_id OR g.level < mine.level OR x.granted) ORDER BY g.level DESC, g.id`,
        [driverId],
      )
    ).rows;
    return rows.map((g) => ({ id: g.id as number, name: g.name as string, level: g.level as number, percent: Number(g.percent), fixed: Number(g.fixed), main: g.main as boolean, on: g.taken as boolean }));
  }

  /** Водитель сам выбирает, что брать: классы ниже своего, разрешённые группы и доставку, если к ней есть доступ. */
  async choose(driverId: number, b: { groupIds?: unknown; courier?: unknown }) {
    const d = (await this.db.query('SELECT courier_access FROM drivers WHERE id=$1 AND active', [driverId])).rows[0];
    if (!d) throw new NotFoundException('водитель не найден');
    if (b?.courier === true && !d.courier_access) throw new ConflictException('доступ к доставке даёт администратор');
    if (b?.groupIds !== undefined) {
      if (!Array.isArray(b.groupIds)) throw new BadRequestException('нужен список groupIds');
      const want = new Set(b.groupIds.map(Number));
      const may = (await this.takes(driverId)).filter((g) => !g.main);
      const bad = [...want].filter((id) => !may.some((g) => g.id === id));
      const own = (await this.db.query('SELECT group_id FROM drivers WHERE id=$1', [driverId])).rows[0].group_id;
      if (bad.some((id) => id !== own)) throw new ConflictException('этот класс вам не открыт');
      await this.db.tx(async (db) => {
        for (const g of may)
          await db.query(
            `INSERT INTO driver_groups (driver_id, group_id, enabled, granted) VALUES ($1,$2,$3,false)
             ON CONFLICT (driver_id, group_id) DO UPDATE SET enabled = EXCLUDED.enabled`,
            [driverId, g.id, want.has(g.id)],
          );
      });
    }
    if (typeof b?.courier === 'boolean') await this.db.query('UPDATE drivers SET courier_on=$2 WHERE id=$1', [driverId, b.courier]);
    return { groups: await this.takes(driverId) };
  }

  /**
   * Перерыв: такси водителю не предлагается, но он остаётся на линии. reason 'delivery': везёт заказ доставки.
   * Начать перерыв с заказом такси на руках нельзя: иначе он потерял бы клиента.
   */
  async setBreak(driverId: number, on: boolean, reason?: string) {
    const r = await this.db.query(
      `UPDATE drivers SET on_break=$2, break_reason=$3 WHERE id=$1 AND active AND (NOT $2 OR (online AND busy_order_id IS NULL)) RETURNING service_id`,
      [driverId, on, on ? (reason === 'delivery' ? 'delivery' : null) : null],
    );
    if (!r.rows[0]) throw new ConflictException('сейчас у вас заказ такси или вы не на линии');
    return { onBreak: on, serviceId: r.rows[0].service_id as number };
  }

  /** Администратор или оператор разрешает группы любого класса. Только группы своей службы. Своё «выключено» водитель сохраняет. */
  async setExtraGroups(driverId: number, groupIds: number[]) {
    const d = (await this.db.query('SELECT service_id, group_id FROM drivers WHERE id=$1 AND active', [driverId])).rows[0];
    if (!d) throw new NotFoundException('водитель не найден');
    const ids = [...new Set(groupIds.map(Number))].filter((g) => g !== d.group_id);
    const ok = (await this.db.query('SELECT id FROM crew_groups WHERE service_id=$1 AND id = ANY($2)', [d.service_id, ids])).rows.map((x) => x.id as number);
    if (ok.length !== ids.length) throw new BadRequestException('группа не найдена в службе водителя');
    await this.db.tx(async (db) => {
      await db.query('DELETE FROM driver_groups WHERE driver_id=$1 AND granted AND NOT (group_id = ANY($2))', [driverId, ok]);
      for (const g of ok) await db.query('INSERT INTO driver_groups (driver_id, group_id) VALUES ($1,$2) ON CONFLICT (driver_id, group_id) DO UPDATE SET granted=true', [driverId, g]);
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

  /**
   * Водители службы для карты и окон оператора: кто чем занят и с какого времени.
   * mode: offline (не на линии), break (перерыв), free (свободен), offered (заказ предложен, ещё не принят),
   * to_client (едет к клиенту), waiting (ждёт клиента), with_client (везёт). since: когда это началось.
   */
  async list(serviceId: number) {
    const rows = (
      await this.db.query(
        `SELECT d.id, d.full_name, d.callsign, d.car, d.car_color, d.car_plate, d.phone, d.group_id, d.online, d.on_break, d.break_reason, d.courier_access, d.next_order_id, d.busy_order_id,
                d.lat, d.lon, d.seen_at, d.balance, d.priority, o.state AS order_state, s.started_at AS session_from,
                CASE WHEN NOT d.online THEN d.seen_at
                     WHEN o.state IN ('in_trip', 'payment') THEN o.started_at
                     WHEN o.state = 'arrived' THEN o.arrived_at
                     WHEN o.state = 'assigned' THEN o.assigned_at
                     WHEN d.busy_order_id IS NOT NULL THEN (SELECT max(e.at) FROM order_events e WHERE e.order_id = d.busy_order_id)
                     ELSE GREATEST(s.started_at, (SELECT max(x.finished_at) FROM orders x WHERE x.driver_id = d.id AND x.finished_at >= s.started_at)) END AS since,
                (SELECT p.speed_kmh FROM driver_positions p WHERE p.driver_id = d.id AND p.at > now() - interval '90 seconds' ORDER BY p.at DESC LIMIT 1) AS speed
         FROM drivers d
         LEFT JOIN orders o ON o.id = d.busy_order_id
         LEFT JOIN driver_sessions s ON s.driver_id = d.id AND s.ended_at IS NULL
         WHERE d.service_id=$1 AND d.active ORDER BY d.callsign NULLS LAST, d.id`,
        [serviceId],
      )
    ).rows;
    return rows.map((d) => {
      const busy = d.busy_order_id != null;
      const mode = !d.online ? 'offline' : d.on_break ? 'break' : !busy ? 'free'
        : d.order_state === 'in_trip' || d.order_state === 'payment' ? 'with_client' : d.order_state === 'arrived' ? 'waiting' : d.order_state === 'assigned' ? 'to_client' : 'offered';
      return {
        id: d.id, name: d.full_name, callsign: d.callsign, car: d.car, carColor: d.car_color, carPlate: d.car_plate, phone: d.phone, groupId: d.group_id,
        status: !d.online ? 'offline' : d.on_break ? 'break' : busy ? 'busy' : 'free',
        mode, since: d.since, sessionFrom: d.session_from,
        orderId: busy ? Number(d.busy_order_id) : null, nextOrderId: d.next_order_id == null ? null : Number(d.next_order_id),
        breakReason: d.on_break ? d.break_reason : null, courierAccess: d.courier_access,
        lat: d.lat, lon: d.lon, seenAt: d.seen_at, speedKmh: d.speed == null ? null : Number(d.speed),
        balance: Number(d.balance), priority: d.priority,
      };
    });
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
                          WHERE l.driver_id = $1 AND l.kind = 'commission' AND ${where.replace(/o\./g, 'x.')}), 0) AS commission,
                COALESCE((SELECT -sum(l.amount) FROM driver_ledger l JOIN orders x ON x.id = l.order_id
                          WHERE l.driver_id = $1 AND l.kind = 'tax' AND ${where.replace(/o\./g, 'x.')}), 0) AS tax
         FROM orders o WHERE o.driver_id = $1 AND o.state = 'done' AND ${where}`,
        [driverId, from],
      );
    const tz = `AT TIME ZONE 'Asia/Tashkent'`;
    const m = (await q(`date_trunc('month', o.finished_at ${tz}) = $2::date`)).rows[0];
    const y = (await q(`date_trunc('year', o.finished_at ${tz}) = date_trunc('year', $2::date) AND o.finished_at ${tz} < ($2::date + interval '1 month')`)).rows[0];
    const n = (r: any) => ({ rides: Number(r.rides), total: Number(r.total), commission: Number(r.commission), tax: Number(r.tax) });
    return { driverId, month, monthTotals: n(m), yearToDate: n(y) };
  }

  async cancelReasons(serviceId: number) {
    const rows = (await this.db.query('SELECT actor, text FROM cancel_reasons WHERE service_id=$1 AND active ORDER BY id', [serviceId])).rows;
    const out: Record<string, string[]> = { client: [], driver: [], operator: [] };
    for (const r of rows) out[r.actor].push(r.text);
    return out;
  }

  /**
   * Операция по балансу водителя, которую проводит сотрудник: пополнение, выплата, штраф, премия, ручная правка.
   * Сумма всегда положительная, знак задаёт вид операции; у ручной правки знак задаёт сама сумма.
   * Каждая операция записывается с тем, кто её провёл: по этим записям сводится касса.
   */
  async adjustBalance(driverId: number, kind: 'topup' | 'payout' | 'fine' | 'bonus' | 'manual', amount: number, note: string | undefined, staffId: number) {
    if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 100_000_000) throw new BadRequestException('сумма должна быть целым числом сум, не ноль');
    if (kind !== 'manual' && amount < 0) throw new BadRequestException('сумма должна быть положительной');
    if ((kind === 'manual' || kind === 'fine' || kind === 'bonus') && !note?.trim()) throw new BadRequestException('для этой операции нужно пояснение');
    const signed = kind === 'payout' || kind === 'fine' ? -amount : amount;
    return this.db.tx(async (db) => {
      const d = (await db.query('SELECT balance FROM drivers WHERE id=$1 AND active FOR UPDATE', [driverId])).rows[0];
      if (!d) throw new NotFoundException('водитель не найден');
      if (kind === 'payout' && Number(d.balance) < amount) throw new ConflictException('на балансе меньше, чем сумма выплаты');
      await db.query('INSERT INTO driver_ledger (driver_id, amount, kind, note, staff_id) VALUES ($1,$2,$3,$4,$5)', [driverId, signed, kind, note?.trim() || null, staffId]);
      const r = (await db.query('UPDATE drivers SET balance = balance + $2 WHERE id=$1 RETURNING balance', [driverId, signed])).rows[0];
      return { driverId, kind, amount: signed, balance: Number(r.balance) };
    });
  }

  async ledger(driverId: number, limit = 50) {
    const rows = (await this.db.query('SELECT at, amount, kind, order_id, note FROM driver_ledger WHERE driver_id=$1 ORDER BY id DESC LIMIT $2', [driverId, Math.min(limit, 200)])).rows;
    return rows.map((r) => ({ at: r.at, amount: Number(r.amount), kind: r.kind, orderId: r.order_id == null ? null : Number(r.order_id), note: r.note }));
  }
}
