import { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service';
import { DbService } from '../db/db.service';
import { DriversService } from '../taxi/drivers.service';
import { OrdersService } from '../taxi/orders.service';
import { Notifier } from './notifier';

/**
 * Мгновенные сообщения. Подключение только с токеном входа.
 * Оператор получает все изменения заказов своей службы, водитель только свои заказы и эфир своей группы.
 */
@WebSocketGateway({ path: '/api/v1/ws', cors: { origin: (process.env.CORS_ORIGINS ?? '').split(',').filter(Boolean) } })
export class RealtimeGateway implements OnGatewayConnection, OnModuleInit, OnModuleDestroy {
  @WebSocketServer() server!: Server;
  private sweep?: NodeJS.Timeout;
  private prelim?: NodeJS.Timeout;
  private lost?: NodeJS.Timeout;

  constructor(
    private readonly auth: AuthService,
    private readonly db: DbService,
    private readonly notifier: Notifier,
    private readonly orders: OrdersService,
    private readonly drivers: DriversService,
  ) {}

  onModuleInit() {
    this.notifier.onOrder((e) => {
      this.server.to(`service:${e.serviceId}`).to('service:all').emit('order', e.order);
      for (const id of e.driverIds) this.server.to(`driver:${id}`).emit('order', e.order);
      if (e.airGroupId != null) this.server.to(`group:${e.airGroupId}`).emit('air', e.order);
    });
    // предложения, на которые водитель не ответил, снимаются и уходят следующему
    if (process.env.OFFER_SWEEP !== 'off') {
      this.sweep = setInterval(() => this.orders.expireOffers().catch(() => undefined), 3000);
      // раз в 20 секунд: предварительные заказы, которым пора, уходят водителям
      this.prelim = setInterval(() => this.orders.activatePreliminary().catch(() => undefined), 20_000);
      this.prelim.unref();
      this.sweep.unref();
      // раз в минуту: свободные водители без связи дольше 30 минут снимаются с линии
      this.lost = setInterval(() => this.drivers.closeLostSessions().catch(() => undefined), 60_000);
      this.lost.unref();
    }
  }

  onModuleDestroy() {
    if (this.sweep) clearInterval(this.sweep);
    if (this.prelim) clearInterval(this.prelim);
    if (this.lost) clearInterval(this.lost);
  }

  async handleConnection(socket: Socket) {
    try {
      const who = await this.auth.authenticate(String(socket.handshake.auth?.token ?? ''));
      if (who.kind === 'driver') {
        const d = (await this.db.query('SELECT group_id FROM drivers WHERE id=$1 AND active', [who.id])).rows[0];
        if (!d) throw new Error('нет водителя');
        const extra = (await this.db.query('SELECT group_id FROM driver_groups WHERE driver_id=$1 AND enabled', [who.id])).rows;
        socket.join([`driver:${who.id}`, `group:${d.group_id}`, ...extra.map((x) => `group:${x.group_id}`)]);
      } else if (who.role === 'admin' && who.serviceId == null) socket.join('service:all');
      else if (who.serviceId != null && (who.role === 'operator' || who.role === 'admin' || who.role === 'partner')) socket.join(`service:${who.serviceId}`);
      else throw new Error('нет доступа');
      socket.emit('ready', { role: who.role });
    } catch {
      socket.emit('denied');
      socket.disconnect(true);
    }
  }
}
