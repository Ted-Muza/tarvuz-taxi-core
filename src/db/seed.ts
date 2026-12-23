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
  // название, сумма, процент, обязателен ли атрибут у водителя. Цены меняются в админке; 0 значит «цена ещё не задана».
  const attributes: [string, number, number, boolean][] = [
    // доплаты: заказ получит любой водитель
    ['Клиент с багажом', 2000, 0, false],
    ['Доставка', 3000, 0, false],
    ['Оплата картой', 500, 0, false],
    ['Встреча с табличкой', 0, 0, false],
    ['Помощь донести', 0, 0, false],
    // требования: заказ получит только водитель, у которого отмечен этот атрибут
    ['5 KISHI', 0, 25, true],
    ['Верхний багажник', 0, 0, true],
    ['Большой багажник', 0, 0, true],
    ['Детское кресло', 0, 0, true],
    ['Перевозка животных', 0, 0, true],
    ['Кондиционер', 2500, 0, true],
  ];
  for (const [name, amount, percent, requires] of attributes) {
    await db.query(
      `INSERT INTO attributes (service_id, name, amount, percent, requires_driver) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (service_id, name) DO NOTHING`, // повторный запуск не затирает цены, изменённые в админке
      [service, name, amount, percent, requires],
    );
  }
  const reasons: Record<string, string[]> = {
    client: ['Передумал', 'Долго ждать', 'Нашёл другую машину', 'Ошибся адресом', 'Дорого'],
    driver: ['Далеко', 'Поломка', 'Клиент не выходит', 'Не тот адрес'],
    operator: ['Нет машин', 'Повторный заказ', 'Тест'],
  };
  for (const [actor, list] of Object.entries(reasons)) {
    for (const text of list) await db.query('INSERT INTO cancel_reasons (service_id, actor, text) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [service, actor, text]);
  }
  return { serviceId: service, groupId: group };
}
