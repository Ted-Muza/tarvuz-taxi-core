import { maneuvers } from '../src/taxi/routing.service';

// Шаги в том виде, в каком их отдаёт OSRM (укорочено до нужных полей).
const step = (type: string, modifier: string | undefined, distance: number, name = '', extra: Record<string, unknown> = {}) => ({
  distance,
  name,
  maneuver: { type, ...(modifier ? { modifier } : {}), location: [69.2, 40.8], ...extra },
});

describe('манёвры навигатора из шагов OSRM', () => {
  const osrm = [
    step('depart', undefined, 120, 'Навоий'),
    step('new name', 'straight', 80, 'Амир Темур'), // дорога сменила название: не манёвр
    step('turn', 'right', 300, 'Бобур'),
    step('turn', 'straight', 50, 'Бобур'), // прямо через перекрёсток: не манёвр
    step('new name', 'slight left', 40, 'Бобур'), // дорога сменила название и чуть уходит в сторону: не манёвр
    step('roundabout', 'right', 60, 'Кольцо', { exit: 2 }),
    step('exit roundabout', 'right', 200, 'Мустақиллик'),
    step('fork', 'slight left', 150, 'Трасса'),
    step('end of road', 'left', 90, 'Гулистон'),
    step('arrive', 'right', 0, 'Гулистон'),
  ];

  it('оставляет только то, где водителю надо что-то сделать', () => {
    const m = maneuvers(osrm, 'ru');
    expect(m.map((x) => x.turn)).toEqual(['right', 'roundabout', 'slight-left', 'left', 'arrive']);
  });

  it('считает метры от начала маршрута и от предыдущего манёвра', () => {
    const m = maneuvers(osrm, 'ru');
    // направо: после 120 + 80 м
    expect(m[0]).toMatchObject({ at: 200, m: 200, name: 'Бобур' });
    // кольцо: ещё 300 + 50 + 40 м
    expect(m[1]).toMatchObject({ at: 590, m: 390, exit: 2 });
    // развилка: 60 + 200 м после кольца
    expect(m[2]).toMatchObject({ at: 850, m: 260 });
    expect(m[3]).toMatchObject({ at: 1000, m: 150 });
    // прибытие: в конце пути
    expect(m[4]).toMatchObject({ at: 1090, m: 90, turn: 'arrive' });
    expect(m[4].at).toBe(osrm.reduce((a, s) => a + s.distance, 0));
  });

  it('подписи на русском и узбекском', () => {
    const ru = maneuvers(osrm, 'ru');
    const uz = maneuvers(osrm, 'uz');
    expect(ru[0].text).toBe('направо, Бобур');
    expect(uz[0].text).toBe('o‘ngga, Бобур');
    expect(ru[1].text).toBe('кольцо, 2-й съезд, Кольцо');
    expect(uz[1].text).toBe('aylanma yo‘l, 2-chiqish, Кольцо');
    expect(ru[4].text).toBe('прибытие');
    expect(uz[4].text).toBe('yetib keldingiz');
  });

  it('«остаться на своей дороге, повернув» — это подсказка, даже если поворот плавный', () => {
    const m = maneuvers([step('depart', undefined, 100, 'А'), step('continue', 'slight right', 300, 'А'), step('continue', 'straight', 50, 'А'), step('continue', 'left', 80, 'А'), step('arrive', undefined, 0, 'А')], 'ru');
    expect(m.map((x) => [x.turn, x.at])).toEqual([['slight-right', 100], ['left', 450], ['arrive', 530]]);
    expect(m[0].text).toBe('правее, А');
  });

  it('пустой или битый ответ не роняет расчёт', () => {
    expect(maneuvers([], 'ru')).toEqual([]);
    expect(maneuvers(undefined as any, 'ru')).toEqual([]);
    expect(maneuvers([{ distance: 10 }, { maneuver: { type: 'turn', modifier: 'left' }, distance: 5 }], 'ru')).toEqual([]);
  });
});
