import { BadRequestException, Injectable } from '@nestjs/common';
import { haversineM } from '../core';
import { DbService } from '../db/db.service';

const DAY = `AT TIME ZONE 'Asia/Tashkent')::date = $2::date`;
// границы суток по Ташкенту для второго параметра запроса
const FROM = `($2::date::timestamp AT TIME ZONE 'Asia/Tashkent')`;
const TO = `(($2::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent')`;
const MODES = ['free', 'to_client', 'waiting', 'with_client'] as const;
type Mode = (typeof MODES)[number];
/** Списания хранятся с минусом, в отчётах показываются положительным числом (и никогда «−0»). */
const neg = (v: number | undefined) => (v ? -v : 0);
/** Обрыв связи: если между соседними точками водителя прошло больше двух минут, этот участок не считается ни ездой, ни стоянкой. */
const GAP_S = 120;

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
        commission: neg(ledger.commission), // выручка службы
        taxWithheld: neg(ledger.tax), // удержано для перечисления в бюджет: это не выручка службы
        topups: ledger.topup ?? 0,
        payouts: neg(ledger.payout),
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

  /**
   * День водителя: сколько был на линии, сколько проехал с клиентом, к клиенту и свободным, с какой скоростью,
   * сколько заказов ему предложили и что он с ними сделал, и сам маршрут за день для карты.
   * Период: сутки по Ташкенту (day) или любой отрезок не длиннее трёх суток (range) — ночная смена идёт через полночь.
   */
  async driverDay(driverId: number, day?: string, range?: { from?: string; to?: string }) {
    let d: string | null = null;
    let fromTs: Date;
    let toTs: Date;
    if (range?.from || range?.to) {
      fromTs = new Date(range.from ?? '');
      toTs = range.to ? new Date(range.to) : new Date();
      if (Number.isNaN(fromTs.getTime()) || Number.isNaN(toTs.getTime()) || toTs.getTime() <= fromTs.getTime()) throw new BadRequestException('период: from и to в виде 2026-12-26T20:00:00+05:00, to позже from');
      if (toTs.getTime() - fromTs.getTime() > 3 * 86400e3) throw new BadRequestException('период не длиннее трёх суток');
    } else {
      d = this.date(day);
      fromTs = new Date(`${d}T00:00:00+05:00`);
      toTs = new Date(fromTs.getTime() + 86400e3);
    }
    const period = [driverId, fromTs.toISOString(), toTs.toISOString()];
    const sessions = (
      await this.db.query(
        `SELECT GREATEST(started_at, $2::timestamptz) AS f, LEAST(COALESCE(ended_at, now()), $3::timestamptz) AS t, ended_at IS NULL AS open, end_reason
         FROM driver_sessions WHERE driver_id=$1 AND started_at < $3::timestamptz AND COALESCE(ended_at, now()) > $2::timestamptz ORDER BY started_at`,
        period,
      )
    ).rows;
    const onlineS = sessions.reduce((sum, r) => sum + Math.max(0, (new Date(r.t).getTime() - new Date(r.f).getTime()) / 1000), 0);
    const ev = (
      await this.db.query(
        `SELECT count(*) FILTER (WHERE to_state = 'offered') AS offered,
                count(*) FILTER (WHERE to_state = 'assigned' AND actor = 'driver') AS accepted,
                count(*) FILTER (WHERE to_state = 'searching' AND actor = 'driver') AS refused,
                count(*) FILTER (WHERE to_state = 'searching' AND actor = 'system') AS missed
         FROM order_events WHERE driver_id=$1 AND at >= $2::timestamptz AND at < $3::timestamptz`,
        period,
      )
    ).rows[0];
    const ord = (
      await this.db.query(
        `SELECT count(*) FILTER (WHERE state = 'done') AS done, count(*) FILTER (WHERE state = 'no_show') AS no_show,
                COALESCE(sum(total) FILTER (WHERE state = 'done'), 0) AS total
         FROM orders WHERE driver_id=$1 AND finished_at >= $2::timestamptz AND finished_at < $3::timestamptz`,
        period,
      )
    ).rows[0];
    const led = (await this.db.query(`SELECT kind, COALESCE(sum(amount), 0) AS amount FROM driver_ledger WHERE driver_id=$1 AND at >= $2::timestamptz AND at < $3::timestamptz GROUP BY kind`, period)).rows;
    const ledger: Record<string, number> = {};
    for (const r of led) ledger[r.kind] = Number(r.amount);
    const pts = (
      await this.db.query(
        `SELECT extract(epoch FROM at) AS t, lat, lon, speed_kmh, mode, order_id FROM driver_positions
         WHERE driver_id=$1 AND at >= $2::timestamptz AND at < $3::timestamptz ORDER BY at`,
        period,
      )
    ).rows.map((r) => ({ t: Number(r.t), lat: r.lat as number, lon: r.lon as number, speed: r.speed_kmh == null ? null : Number(r.speed_kmh), mode: r.mode as Mode, orderId: r.order_id == null ? null : Number(r.order_id) }));

    // участок между соседними точками относится к тому, чем водитель был занят в конце участка; разрывы связи не считаются
    const km: Record<Mode, number> = { free: 0, to_client: 0, waiting: 0, with_client: 0 };
    const sec: Record<Mode, number> = { free: 0, to_client: 0, waiting: 0, with_client: 0 };
    let movingS = 0;
    let movingKm = 0;
    let maxSpeed = 0;
    let over90 = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const dt = b.t - a.t;
      if (dt <= 0 || dt > GAP_S || b.speed == null) continue;
      const dist = haversineM(a.lat, a.lon, b.lat, b.lon) / 1000;
      km[b.mode] += dist;
      sec[b.mode] += dt;
      if (b.speed >= 5) {
        movingS += dt;
        movingKm += dist;
      }
      if (b.speed > maxSpeed) maxSpeed = b.speed;
      if (b.speed > 90) over90++;
    }
    // заказы водителя за этот день: для списка под картой трекинга (когда принял, когда сел клиент, когда закончил)
    const trips = (
      await this.db.query(
        `SELECT id, state, source, pickup_text, dest_text, total, created_at, assigned_at, arrived_at, started_at, finished_at
         FROM orders WHERE driver_id=$1 AND COALESCE(assigned_at, created_at) < $3::timestamptz AND COALESCE(finished_at, now()) >= $2::timestamptz
         ORDER BY COALESCE(assigned_at, created_at)`,
        period,
      )
    ).rows;
    const r1 = (v: number) => Math.round(v * 10) / 10;
    // На карту уходит не больше ~1500 точек, но так, чтобы картина не врала: остаются края каждого занятия
    // (свободен, к клиенту, ждёт, везёт), края каждого заказа и оба края каждого обрыва связи.
    const step = Math.max(1, Math.ceil(pts.length / 1500));
    const differs = (a: { mode: Mode; orderId: number | null }, b: { mode: Mode; orderId: number | null }) => a.mode !== b.mode || a.orderId !== b.orderId;
    const gapBefore = (i: number) => i > 0 && pts[i].t - pts[i - 1].t > GAP_S;
    const kept = (i: number) =>
      i % step === 0 || i === pts.length - 1 || gapBefore(i) || gapBefore(i + 1 < pts.length ? i + 1 : 0) || differs(pts[i], pts[i - 1] ?? pts[i]) || differs(pts[i], pts[i + 1] ?? pts[i]);
    const recordedS = sec.free + sec.to_client + sec.waiting + sec.with_client;
    const offered = Number(ev.offered);
    return {
      driverId,
      date: d,
      from: fromTs.toISOString(),
      to: toTs.toISOString(),
      online: { hours: r1(onlineS / 3600), minutes: Math.round(onlineS / 60), sessions: sessions.map((r) => ({ from: r.f, to: r.t, open: r.open, endReason: r.end_reason })) },
      orders: {
        offered,
        accepted: Number(ev.accepted),
        refused: Number(ev.refused),
        missed: Number(ev.missed),
        done: Number(ord.done),
        noShow: Number(ord.no_show),
        acceptedPercent: offered ? Math.round((Math.min(Number(ev.accepted), offered) / offered) * 100) : null,
      },
      money: { total: Number(ord.total), commission: neg(ledger.commission), tax: neg(ledger.tax) },
      distanceKm: { total: r1(km.free + km.to_client + km.waiting + km.with_client), withClient: r1(km.with_client), toClient: r1(km.to_client), free: r1(km.free + km.waiting) },
      timeMin: { withClient: Math.round(sec.with_client / 60), toClient: Math.round(sec.to_client / 60), waiting: Math.round(sec.waiting / 60), free: Math.round(sec.free / 60) },
      speedKmh: { max: r1(maxSpeed), avgMoving: movingS ? r1(movingKm / (movingS / 3600)) : 0, over90Points: over90 },
      // в движении (быстрее 5 км/ч) и стоя, по записанным точкам; разрывы связи не входят ни туда, ни туда.
      // noData: сколько минут смены не записано вовсе (нет связи, телефон выключен, приложение закрыто)
      movingMin: { moving: Math.round(movingS / 60), standing: Math.round((recordedS - movingS) / 60), km: r1(movingKm), noData: Math.max(0, Math.round((onlineS - recordedS) / 60)) },
      trips: trips.map((t) => ({
        id: Number(t.id), state: t.state as string, source: t.source as string, pickup: t.pickup_text as string, destination: (t.dest_text as string) ?? null,
        total: t.total == null ? null : Number(t.total), createdAt: t.created_at, assignedAt: t.assigned_at, arrivedAt: t.arrived_at, startedAt: t.started_at, finishedAt: t.finished_at,
      })),
      // gap: перед этой точкой был обрыв связи (дольше двух минут без точек), линию на карте здесь надо разорвать
      route: pts
        .map((p, i) => ({ t: Math.round(p.t), lat: p.lat, lon: p.lon, speedKmh: p.speed, mode: p.mode, orderId: p.orderId, gap: gapBefore(i) }))
        .filter((_, i) => kept(i)),
    };
  }

  /** Все водители службы за день одной таблицей: часы на линии, заказы, оборот, сколько принял из предложенного. */
  async driversDay(serviceId: number, day?: string) {
    const d = this.date(day);
    const rows = (
      await this.db.query(
        `SELECT dr.id, dr.full_name, dr.callsign,
                COALESCE((SELECT sum(extract(epoch FROM LEAST(COALESCE(s.ended_at, now()), ${TO}) - GREATEST(s.started_at, ${FROM})))
                          FROM driver_sessions s WHERE s.driver_id = dr.id AND s.started_at < ${TO} AND COALESCE(s.ended_at, now()) > ${FROM}), 0) AS online_s,
                (SELECT count(*) FROM orders o WHERE o.driver_id = dr.id AND o.state = 'done' AND o.finished_at >= ${FROM} AND o.finished_at < ${TO}) AS done,
                (SELECT COALESCE(sum(o.total), 0) FROM orders o WHERE o.driver_id = dr.id AND o.state = 'done' AND o.finished_at >= ${FROM} AND o.finished_at < ${TO}) AS total,
                ev.offered, ev.accepted, ev.refused, ev.missed
         FROM drivers dr
         LEFT JOIN LATERAL (
           SELECT count(*) FILTER (WHERE e.to_state = 'offered') AS offered,
                  count(*) FILTER (WHERE e.to_state = 'assigned' AND e.actor = 'driver') AS accepted,
                  count(*) FILTER (WHERE e.to_state = 'searching' AND e.actor = 'driver') AS refused,
                  count(*) FILTER (WHERE e.to_state = 'searching' AND e.actor = 'system') AS missed
           FROM order_events e WHERE e.driver_id = dr.id AND e.at >= ${FROM} AND e.at < ${TO}) ev ON true
         WHERE dr.service_id=$1 AND dr.active ORDER BY done DESC, online_s DESC, dr.id`,
        [serviceId, d],
      )
    ).rows;
    return {
      date: d,
      drivers: rows.map((r) => ({
        id: r.id, name: r.full_name, callsign: r.callsign,
        onlineHours: Math.round((Number(r.online_s) / 3600) * 10) / 10,
        done: Number(r.done), total: Number(r.total),
        offered: Number(r.offered), accepted: Number(r.accepted), refused: Number(r.refused), missed: Number(r.missed),
      })),
    };
  }

  /** Операторы за день: сколько заказов принял, отменил и назначил вручную каждый. */
  async operatorsDay(serviceId: number, day?: string) {
    const d = this.date(day);
    const rows = (
      await this.db.query(
        `SELECT s.id, s.login, s.full_name,
                count(*) FILTER (WHERE e.from_state = 'new') AS created,
                count(*) FILTER (WHERE e.to_state = 'cancelled') AS cancelled,
                count(*) FILTER (WHERE e.to_state = 'assigned') AS assigned
         FROM order_events e JOIN staff s ON s.id = e.actor_id JOIN orders o ON o.id = e.order_id
         WHERE e.actor = 'operator' AND o.service_id=$1 AND e.at >= ${FROM} AND e.at < ${TO} GROUP BY 1, 2, 3 ORDER BY 4 DESC`,
        [serviceId, d],
      )
    ).rows;
    return { date: d, operators: rows.map((r) => ({ id: r.id, login: r.login, name: r.full_name, created: Number(r.created), cancelled: Number(r.cancelled), assignedByHand: Number(r.assigned) })) };
  }

  /** Лицензии водителей: у кого не указана, истекла или истекает в ближайшие 30 дней. */
  async licences(serviceId: number) {
    const rows = (
      await this.db.query(
        `SELECT id, full_name, callsign, licence_no, licence_until,
                CASE WHEN licence_no IS NULL THEN 'не указана'
                     WHEN licence_until < (now() AT TIME ZONE 'Asia/Tashkent')::date THEN 'истекла'
                     WHEN licence_until < (now() AT TIME ZONE 'Asia/Tashkent')::date + 30 THEN 'истекает'
                     ELSE 'действует' END AS status
         FROM drivers WHERE service_id=$1 AND active ORDER BY licence_until NULLS FIRST, id`,
        [serviceId],
      )
    ).rows;
    const list = rows.filter((r) => r.status !== 'действует').map((r) => ({ id: r.id, name: r.full_name, callsign: r.callsign, licenceNo: r.licence_no, until: r.licence_until, status: r.status }));
    return { total: rows.length, ok: rows.length - list.length, attention: list };
  }
}
