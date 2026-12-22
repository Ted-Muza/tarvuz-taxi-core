import boka from '../../seed/tariff_boka.json';
import { Db } from './db.service';

/**
 * Стартовые данные головной службы: тариф «Бўка», правило расчёта «Комфорт» (10%), группа BO`KA
 * и доплаты из справочника Такси Мастер. Повторный запуск ничего не дублирует.
 */
export async function seed(db: Db): Promise<{ serviceId: number; groupId: number }> {
  const service = (await db.query(`INSERT INTO services (name) VALUES ('Бука') ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`)).rows[0].id as number;
  const tariff = (
    await db.query(
      `INSERT INTO tariffs (service_id, code, name, params) VALUES ($1, 'boka', $2, $3)
       ON CONFLICT (service_id, code) DO UPDATE SET params = EXCLUDED.params, name = EXCLUDED.name RETURNING id`,
      [service, boka.name, JSON.stringify(boka)],
    )
  ).rows[0].id as number;
  const rule = (
    await db.query(
      `INSERT INTO settlement_rules (service_id, name, percent) VALUES ($1, 'Комфорт', 10)
       ON CONFLICT (service_id, name) DO UPDATE SET percent = EXCLUDED.percent RETURNING id`,
      [service],
    )
  ).rows[0].id as number;
  const group = (
    await db.query(
      `INSERT INTO crew_groups (service_id, name, tariff_id, settlement_rule_id) VALUES ($1, 'BO\`KA', $2, $3)
       ON CONFLICT (service_id, name) DO UPDATE SET tariff_id = EXCLUDED.tariff_id, settlement_rule_id = EXCLUDED.settlement_rule_id RETURNING id`,
      [service, tariff, rule],
    )
  ).rows[0].id as number;
  const attributes: [string, number, number][] = [
    ['Клиент с багажом', 2000, 0],
    ['Оплата картой', 500, 0],
    ['Доставка', 3000, 0],
    ['5 KISHI', 0, 25],
  ];
  for (const [name, amount, percent] of attributes) {
    await db.query(
      `INSERT INTO attributes (service_id, name, amount, percent) VALUES ($1,$2,$3,$4)
       ON CONFLICT (service_id, name) DO UPDATE SET amount = EXCLUDED.amount, percent = EXCLUDED.percent`,
      [service, name, amount, percent],
    );
  }
  return { serviceId: service, groupId: group };
}
