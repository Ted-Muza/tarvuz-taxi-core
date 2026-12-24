import { haversineM } from '../core';
import { Db } from '../db/db.service';

export type Mode = 'free' | 'to_client' | 'waiting' | 'with_client';

/** Чем занят водитель, по состоянию его заказа. Предложенный, но ещё не принятый заказ считается свободной ездой. */
export const modeOf = (orderState: string | null | undefined): Mode =>
  orderState === 'in_trip' ? 'with_client' : orderState === 'arrived' ? 'waiting' : orderState === 'assigned' ? 'to_client' : 'free';

/**
 * Дописывает положения водителя в историю дня: не чаще раза в 5 секунд и только вперёд по времени,
 * поэтому повторная отправка тех же точек ничего не портит. Скорость считается между соседними точками.
 */
export async function savePositions(db: Db, driverId: number, points: { t: number; lat: number; lon: number }[], mode: Mode, orderId: number | null): Promise<number> {
  if (!points.length) return 0;
  const last = (await db.query('SELECT extract(epoch FROM at) AS t, lat, lon FROM driver_positions WHERE driver_id=$1 ORDER BY at DESC LIMIT 1', [driverId])).rows[0];
  let prev: { t: number; lat: number; lon: number } | null = last ? { t: Number(last.t), lat: last.lat, lon: last.lon } : null;
  const keep: { t: number; lat: number; lon: number; speed: number | null }[] = [];
  for (const p of [...points].sort((a, b) => a.t - b.t)) {
    if (prev && p.t - prev.t < 5) continue;
    const dt = prev ? p.t - prev.t : 0;
    const speed = prev && dt <= 120 ? (haversineM(prev.lat, prev.lon, p.lat, p.lon) / dt) * 3.6 : null;
    keep.push({ t: p.t, lat: p.lat, lon: p.lon, speed: speed != null && speed <= 200 ? Math.round(speed * 10) / 10 : null });
    prev = p;
  }
  if (!keep.length) return 0;
  await db.query(
    `INSERT INTO driver_positions (driver_id, at, lat, lon, speed_kmh, mode, order_id)
     SELECT $1, to_timestamp(x.t), x.lat, x.lon, x.speed, $6, $7
     FROM unnest($2::float8[], $3::float8[], $4::float8[], $5::float4[]) AS x(t, lat, lon, speed)
     ON CONFLICT DO NOTHING`,
    [driverId, keep.map((k) => k.t), keep.map((k) => k.lat), keep.map((k) => k.lon), keep.map((k) => k.speed), mode, orderId],
  );
  return keep.length;
}
