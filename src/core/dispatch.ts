/**
 * Подбор водителя на заказ. Стартовый режим повторяет текущую настройку службы:
 * ближайший по километражу, водитель с приоритетом считается ближе на заданное число метров.
 */
import { haversineM } from './taximeter';

export interface Candidate {
  driverId: number;
  lat: number;
  lon: number;
  /** группа экипажей (город / вид услуги) */
  groupId: number;
  online?: boolean;
  busy?: boolean;
  onBreak?: boolean;
  priority?: number;
  balance?: number;
  attributes?: string[];
}

export interface DispatchConfig {
  maxRadiusM: number;
  /** приоритет не ниже этого даёт фору */
  priorityFrom: number;
  priorityBonusM: number;
  /** ниже этого баланса заказы не приходят */
  minBalance: number;
}

export const DEFAULT_DISPATCH: DispatchConfig = {
  maxRadiusM: 7000,
  priorityFrom: 2,
  priorityBonusM: 200,
  minBalance: 0,
};

export interface RankOptions {
  required?: string[];
  excluded?: number[];
  config?: Partial<DispatchConfig>;
  /** расстояние по дорогам, если есть маршрутизатор; иначе по прямой */
  distanceM?: (c: Candidate) => number;
}

export function rank(
  pickup: [number, number],
  groupId: number,
  candidates: Candidate[],
  opts: RankOptions = {},
): { candidate: Candidate; distanceM: number }[] {
  const cfg = { ...DEFAULT_DISPATCH, ...opts.config };
  const required = opts.required ?? [];
  const excluded = new Set(opts.excluded ?? []);
  const out: { candidate: Candidate; distanceM: number; score: number }[] = [];
  for (const c of candidates) {
    if (c.online === false || c.busy || c.onBreak) continue;
    if (c.groupId !== groupId || excluded.has(c.driverId)) continue;
    if ((c.balance ?? 0) < cfg.minBalance) continue;
    const attrs = c.attributes ?? [];
    if (!required.every((a) => attrs.includes(a))) continue;
    const d = opts.distanceM ? opts.distanceM(c) : haversineM(pickup[0], pickup[1], c.lat, c.lon);
    if (d > cfg.maxRadiusM) continue;
    const bonus = (c.priority ?? 0) >= cfg.priorityFrom ? cfg.priorityBonusM : 0;
    out.push({ candidate: c, distanceM: d, score: d - bonus });
  }
  out.sort(
    (a, b) =>
      a.score - b.score ||
      (b.candidate.priority ?? 0) - (a.candidate.priority ?? 0) ||
      a.candidate.driverId - b.candidate.driverId,
  );
  return out.map(({ candidate, distanceM }) => ({ candidate, distanceM }));
}
