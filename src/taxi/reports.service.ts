import { BadRequestException, Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';

const DAY = `AT TIME ZONE 'Asia/Tashkent')::date = $2::date`;

/** Отчёты для владельца и бухгалтера. Сутки считаются по времени Ташкента. */
@Injectable()
export class ReportsService {
  constructor(private readonly db: DbService) {}

  private date(d?: string): string {
    const v = d ?? new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new BadRequestException('дата в виде ГГГГ-ММ-ДД');
    return v;
  }

  /** Сводка за день: заказы по состояниям, оборот, комиссия службы, удержанный налог, наличные и карта, скорость назначения. */
  async daily(serviceId: number, day?: string) {
    const d = this.date(day);
    const states = (await this.db.query(`SELECT state, count(*) AS n FROM orders WHERE service_id=$1 AND (created_at ${DAY} GROUP BY state`, [serviceId, d])).rows;
    const done = (
      await this.db.query(
        `SELECT count(*) AS rides, COALESCE(sum(total), 0) AS total,
                COALESCE(sum(total) FILTER (WHERE pay_method = 'card'), 0) AS card,
                COALESCE(sum(total) FILTER (WHERE pay_method = 'card' AND pay_status <> 'paid'), 0) AS card_unpaid,
                count(*) FILTER (WHERE needs_review) AS needs_review,
                COALESCE(round(avg(extract(epoch FROM assigned_at - created_at))), 0) AS assign_s
         FROM orders WHERE service_id=$1 AND state='done' AND (created_at ${DAY}`,
        [serviceId, d],
      )
    ).rows[0];
    const money = (
      await this.db.query(
        `SELECT l.kind, COALESCE(sum(l.amount), 0) AS amount FROM driver_ledger l JOIN drivers dr ON dr.id = l.driver_id
         WHERE dr.service_id=$1 AND (l.at ${DAY} GROUP BY l.kind`,
        [serviceId, d],
      )
    ).rows;
    const reasons = (
      await this.db.query(
        `SELECT cancelled_by AS by, cancel_reason AS reason, count(*) AS n FROM orders
         WHERE service_id=$1 AND state='cancelled' AND (created_at ${DAY} GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 15`,
        [serviceId, d],
      )
    ).rows;
    const byState: Record<string, number> = {};
    let created = 0;
    for (const r of states) {
      byState[r.state] = Number(r.n);
      created += Number(r.n);
    }
    const ledger: Record<string, number> = {};
    for (const r of money) ledger[r.kind] = Number(r.amount);
    const total = Number(done.total);
    return {
      date: d,
      orders: { created, byState, donePercent: created ? Math.round((Number(done.rides) / created) * 100) : 0, needsReview: Number(done.needs_review), avgAssignSeconds: Number(done.assign_s) },
      money: {
        ridesTotal: total, // оборот водителей: это не выручка службы
        cash: total - Number(done.card),
        card: Number(done.card),
        cardNotConfirmed: Number(done.card_unpaid),
        commission: -(ledger.commission ?? 0), // выручка службы
        taxWithheld: -(ledger.tax ?? 0), // удержано для перечисления в бюджет: это не выручка службы
        topups: ledger.topup ?? 0,
        payouts: -(ledger.payout ?? 0),
      },
      cancelReasons: reasons.map((r) => ({ by: r.by, reason: r.reason, count: Number(r.n) })),
    };
  }

  /** Касса за день: кто из сотрудников сколько принял и выдал. По ней сдаётся смена. */
  async cash(serviceId: number, day?: string) {
    const d = this.date(day);
    const rows = (
      await this.db.query(
        `SELECT l.staff_id, s.login, s.full_name, l.kind, count(*) AS n, sum(l.amount) AS amount
         FROM driver_ledger l JOIN drivers dr ON dr.id = l.driver_id LEFT JOIN staff s ON s.id = l.staff_id
         WHERE dr.service_id=$1 AND l.staff_id IS NOT NULL AND (l.at ${DAY} GROUP BY 1, 2, 3, 4 ORDER BY 2, 4`,
        [serviceId, d],
      )
    ).rows;
    type Row = { staffId: number; login: string; name: string; operations: Record<string, { count: number; amount: number }>; cashInHand: number };
    const byStaff = new Map<number, Row>();
    for (const r of rows) {
      const e: Row = byStaff.get(r.staff_id) ?? { staffId: r.staff_id, login: r.login, name: r.full_name, operations: {}, cashInHand: 0 };
      e.operations[r.kind] = { count: Number(r.n), amount: Number(r.amount) };
      if (r.kind === 'topup' || r.kind === 'payout') e.cashInHand += Number(r.amount); // принял минус выдал
      byStaff.set(r.staff_id, e);
    }
    return { date: d, staff: [...byStaff.values()] };
  }

  /** Балансы водителей на сейчас: сколько служба должна водителям и сколько водители должны службе. */
  async balances(serviceId: number) {
    const r = (
      await this.db.query(
        `SELECT COALESCE(sum(balance) FILTER (WHERE balance > 0), 0) AS owed_to_drivers,
                COALESCE(-sum(balance) FILTER (WHERE balance < 0), 0) AS owed_by_drivers, count(*) AS drivers
         FROM drivers WHERE service_id=$1 AND active`,
        [serviceId],
      )
    ).rows[0];
    return { drivers: Number(r.drivers), owedToDrivers: Number(r.owed_to_drivers), owedByDrivers: Number(r.owed_by_drivers) };
  }
}
