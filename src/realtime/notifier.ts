import { Injectable } from '@nestjs/common';

export interface OrderEvent {
  serviceId: number;
  /** водители, которых это касается: текущий и тот, с кого заказ сняли */
  driverIds: number[];
  /** группа, если заказ ждёт в эфире */
  airGroupId: number | null;
  order: unknown;
}

/** Развязка между заказами и каналом мгновенных сообщений: сервис заказов не знает про сокеты. */
@Injectable()
export class Notifier {
  private listeners: ((e: OrderEvent) => void)[] = [];
  onOrder(fn: (e: OrderEvent) => void) {
    this.listeners.push(fn);
  }
  order(e: OrderEvent) {
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch {
        /* сбой доставки не должен ломать заказ */
      }
    }
  }
}
