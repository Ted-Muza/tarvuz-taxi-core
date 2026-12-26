import { calculate, tariffFromJson } from '../src/core';
import templates from '../seed/tm_tariffs.json';

/** Заготовки тарифов из Такси Мастер: числа перенесены как есть, расчёт идёт своим ядром. */
describe('заготовки тарифов из Такси Мастер', () => {
  const by = (code: string) => tariffFromJson((templates as any[]).find((t) => t.code === code).params);

  it('их 24, коды не повторяются, каждая считается своим ядром', () => {
    expect(templates).toHaveLength(24);
    expect(new Set((templates as any[]).map((t) => t.code)).size).toBe(24);
    for (const t of templates as any[]) {
      const tariff = tariffFromJson(t.params);
      const zero = calculate(tariff, { cityKm: 0 });
      // поездка без пробега стоит минимальную стоимость (или посадку, если она больше)
      expect(zero.total).toBeGreaterThanOrEqual(Math.max(tariff.city.minCost, 0));
      const far = calculate(tariff, { cityKm: 3, countryKm: 20, waitMin: 10, stopMin: 3 });
      expect(Number.isFinite(far.total)).toBe(true);
      expect(far.total).toBeGreaterThanOrEqual(zero.total);
      expect(Array.isArray(t.not_counted)).toBe(true);
    }
  });

  it('TUN/Бўка: ступени по километрам, округление до 100 к ближайшему', () => {
    // посадка 5900; первый км 2500 (без первого метра), второй 2300, ещё полкилометра по 2000
    const r = calculate(by('tun-boka'), { cityKm: 2.5 });
    expect(r.boarding).toBe(5900);
    expect(r.distance).toBe(Math.round(0.999 * 2500 + 2300 + 0.5 * 2000));
    expect(r.total).toBe(11700);
    // за городом: посадка и минимум 3950, первый км 2800, дальше 2500
    expect(calculate(by('tun-boka'), { countryKm: 3 }).total).toBe(Math.round((3950 + 0.99 * 2800 + 2 * 2500) / 100) * 100);
  });

  it('do`kon: три километра входят в посадку', () => {
    expect(calculate(by('dokon'), { cityKm: 2.9 }).total).toBe(5000);
    expect(calculate(by('dokon'), { cityKm: 5 }).total).toBe(5000 + 1900 + 2400);
  });

  it('Комфорт день: простой тариф, округление до сума, ожидание сверх минимальной стоимости', () => {
    const t = by('komfort-day');
    expect(calculate(t, { cityKm: 4 }).total).toBe(7000 + 4 * 3100);
    // короткая поездка: минимальная стоимость 7000, а 5 минут ожидания (3 бесплатно, по 600) идут сверху
    expect(calculate(t, { cityKm: 0, waitMin: 5 }).total).toBe(7000 + 2 * 600);
  });

  it('у тарифов с ценой минуты и ценой подачи за город это честно помечено', () => {
    const t = (templates as any[]).find((x) => x.code === 'komfort-day');
    expect(t.not_counted.join(' ')).toContain('цена минуты поездки по городу: 200');
    expect(t.not_counted.join(' ')).toContain('км до адреса подачи за городом: 500');
    expect((templates as any[]).find((x) => x.code === 'tun-boka').not_counted).toEqual([]);
  });
});
