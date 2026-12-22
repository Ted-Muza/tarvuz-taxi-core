/** Жизненный цикл заказа: состояния и разрешённые переходы. */
export enum State {
  NEW = 'new', // создан
  PRELIMINARY = 'preliminary', // предварительный, ждёт своего времени
  SEARCHING = 'searching', // ищем водителя
  OFFERED = 'offered', // предложен водителю
  ASSIGNED = 'assigned', // водитель принял, едет к клиенту
  ARRIVED = 'arrived', // водитель на месте
  IN_TRIP = 'in_trip', // клиент в машине
  PAYMENT = 'payment', // поездка окончена, идёт расчёт
  DONE = 'done', // выполнен
  CANCELLED = 'cancelled', // отменён
  NO_SHOW = 'no_show', // клиент не вышел
}

export enum Actor {
  CLIENT = 'client',
  DRIVER = 'driver',
  OPERATOR = 'operator',
  SYSTEM = 'system',
}

export const FINAL = new Set([State.DONE, State.CANCELLED, State.NO_SHOW]);

export const TRANSITIONS: Partial<Record<State, State[]>> = {
  // IN_TRIP из NEW: заказ «с бордюра»
  [State.NEW]: [State.SEARCHING, State.PRELIMINARY, State.IN_TRIP, State.CANCELLED],
  [State.PRELIMINARY]: [State.SEARCHING, State.ASSIGNED, State.CANCELLED],
  [State.SEARCHING]: [State.OFFERED, State.ASSIGNED, State.CANCELLED],
  [State.OFFERED]: [State.ASSIGNED, State.SEARCHING, State.CANCELLED],
  [State.ASSIGNED]: [State.ARRIVED, State.SEARCHING, State.CANCELLED],
  [State.ARRIVED]: [State.IN_TRIP, State.NO_SHOW, State.SEARCHING, State.CANCELLED],
  [State.IN_TRIP]: [State.PAYMENT, State.DONE, State.CANCELLED],
  [State.PAYMENT]: [State.DONE],
};

/** Кто может отменить заказ и в каких состояниях. Водитель не отменяет, а отказывается. */
export const CANCEL_ALLOWED: Record<Actor, State[]> = {
  [Actor.CLIENT]: [State.NEW, State.PRELIMINARY, State.SEARCHING, State.OFFERED, State.ASSIGNED, State.ARRIVED],
  [Actor.OPERATOR]: [State.NEW, State.PRELIMINARY, State.SEARCHING, State.OFFERED, State.ASSIGNED, State.ARRIVED, State.IN_TRIP],
  [Actor.SYSTEM]: [State.NEW, State.PRELIMINARY, State.SEARCHING, State.OFFERED],
  [Actor.DRIVER]: [],
};

export class TransitionError extends Error {}

export interface OrderEvent {
  at: number;
  actor: Actor;
  from: State;
  to: State;
  reason?: string;
  driverId?: number;
}

export interface MoveOptions {
  reason?: string;
  driverId?: number;
}

export class Order {
  state: State = State.NEW;
  driverId?: number;
  readonly refusedBy = new Set<number>();
  readonly events: OrderEvent[] = [];

  constructor(readonly id: number) {}

  move(to: State, actor: Actor, at: number, opts: MoveOptions = {}): OrderEvent {
    if (FINAL.has(this.state)) throw new TransitionError(`заказ ${this.id} уже закрыт (${this.state})`);
    if (!(TRANSITIONS[this.state] ?? []).includes(to)) {
      throw new TransitionError(`нельзя перейти из ${this.state} в ${to}`);
    }
    if (to === State.CANCELLED) {
      if (!CANCEL_ALLOWED[actor].includes(this.state)) {
        throw new TransitionError(`${actor} не может отменить заказ в состоянии ${this.state}`);
      }
      if (!opts.reason) throw new TransitionError('для отмены нужна причина');
    }
    if ((to === State.OFFERED || to === State.ASSIGNED) && this.state !== State.OFFERED && opts.driverId == null) {
      throw new TransitionError('не указан водитель');
    }
    if (to === State.SEARCHING && [State.OFFERED, State.ASSIGNED, State.ARRIVED].includes(this.state)) {
      // отказ или снятие водителя: запоминаем, чтобы не предлагать ему снова
      if (this.driverId != null) this.refusedBy.add(this.driverId);
      this.driverId = undefined;
    }
    if (opts.driverId != null && [State.OFFERED, State.ASSIGNED, State.IN_TRIP].includes(to)) {
      this.driverId = opts.driverId;
    }
    const ev: OrderEvent = { at, actor, from: this.state, to, reason: opts.reason, driverId: this.driverId };
    this.state = to;
    this.events.push(ev);
    return ev;
  }
}
