/** Расчёты с водителем: фиксированная сумма плюс процент от заказа. */
export interface SettlementRule {
  name: string;
  fixed?: number;
  percent?: number;
  /** true — начисление водителю (призовой заказ), false — списание */
  credit?: boolean;
}

/**
 * На сколько меняется баланс водителя после заказа.
 * Заказ, оплаченный картой, зачисляется водителю на баланс целиком,
 * после чего удерживается комиссия.
 */
export function driverDelta(rule: SettlementRule, orderTotal: number, paidByCard = false): number {
  const fee = (rule.fixed ?? 0) + Math.round((orderTotal * (rule.percent ?? 0)) / 100);
  let delta = rule.credit ? fee : -fee;
  if (paidByCard) delta += orderTotal;
  return delta;
}
