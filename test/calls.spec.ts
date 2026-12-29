import { CallsService } from '../src/taxi/calls';

/** Звонки в памяти: порядок сообщений от АТС бывает любой, карточка не должна теряться или двоиться. */
describe('звонки', () => {
  const T = 1_800_000_000_000;
  const make = () => new CallsService();

  it('звонит → ответили → закончен: одна карточка, законченная пропадает через минуту', () => {
    const c = make();
    c.event({ id: 'a', phone: '901112233', state: 'ringing', serviceId: 1 }, T);
    c.event({ id: 'a', state: 'answered', serviceId: 1 }, T + 5000);
    expect(c.active(1, T + 6000)).toMatchObject([{ phone: '+998901112233', state: 'answered' }]);
    c.event({ id: 'a', state: 'ringing', serviceId: 1 }, T + 6000); // опоздавшее сообщение
    expect(c.active(1, T + 6000)[0].state).toBe('answered');
    c.event({ id: 'a', state: 'ended', serviceId: 1 }, T + 9000);
    expect(c.active(1, T + 30_000)[0].state).toBe('ended');
    expect(c.active(1, T + 9000 + 61_000)).toEqual([]);
  });
  it('взятый звонок исчезает у всех, второй оператор его взять не может', () => {
    const c = make();
    const id = c.event({ phone: '901112233', serviceId: 1 }, T)!.id;
    expect(c.take(id, 7, 'taxi', 1)).toBe(true);
    expect(c.active(1, T)).toEqual([]);
    expect(c.take(id, 8, 'delivery', 1)).toBe(false);
    expect(c.take(id, 8, 'service', 1)).toBe(false);
    expect(c.take(id, 7, 'taxi', 2)).toBe(false);
  });
  it('звонок за услугой (мастер, Дед Мороз) берётся так же, как такси и доставка', () => {
    const c = make();
    const id = c.event({ phone: '901112233', serviceId: 1 }, T)!.id;
    expect(c.take(id, 7, 'service', 1)).toBe(true);
    expect(c.active(1, T)).toEqual([]);
  });
  it('тот же номер звонит снова: это новый звонок, его снова видно', () => {
    const c = make();
    const id = c.event({ phone: '901112233', serviceId: 1 }, T)!.id;
    c.take(id, 7, 'taxi', 1);
    c.event({ phone: '901112233', state: 'ended', serviceId: 1 }, T + 1000);
    c.event({ phone: '901112233', serviceId: 1 }, T + 20_000);
    expect(c.active(1, T + 20_000)).toHaveLength(1);
    // АТС не сообщает о конце звонка: перезвонил через пять минут — карточка всё равно появляется
    c.take(id, 7, 'taxi', 1);
    c.event({ phone: '901112233', serviceId: 1 }, T + 320_000);
    expect(c.active(1, T + 320_000)).toHaveLength(1);
    // а долгий гудок, о котором АТС напоминает, взятую карточку не возвращает
    c.take(id, 7, 'taxi', 1);
    for (let s = 340; s < 480; s += 20) c.event({ phone: '901112233', serviceId: 1 }, T + s * 1000);
    expect(c.active(1, T + 480_000)).toEqual([]);
  });
  it('два звонка сразу: первым стоит тот, на который ответили', () => {
    const c = make();
    c.event({ id: 'a', phone: '901112233', serviceId: 1 }, T);
    c.event({ id: 'b', phone: '901112244', serviceId: 1 }, T + 100);
    expect(c.active(1, T + 200).map((x) => x.id)).toEqual(['1:a', '1:b']);
    c.event({ id: 'b', state: 'answered', serviceId: 1 }, T + 300);
    expect(c.active(1, T + 400).map((x) => x.id)).toEqual(['1:b', '1:a']);
  });
  it('скрытый номер показывается, если АТС дала номер звонка; без того и другого показывать нечего', () => {
    const c = make();
    expect(c.event({ id: 'x', phone: 'anonymous', serviceId: 1 }, T)?.phone).toBeNull();
    expect(c.event({ phone: '', serviceId: 1 }, T)).toBeNull();
    expect(c.event({ id: 'y', state: 'ended', serviceId: 1 }, T)).toBeNull();
  });
  it('звонки одной службы не видны другой; забытый звонок уходит сам', () => {
    const c = make();
    c.event({ phone: '901112233', serviceId: 1 }, T);
    expect(c.active(2, T)).toEqual([]);
    expect(c.active(1, T + 16 * 60_000)).toEqual([]);
  });
});
