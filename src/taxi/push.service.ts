import { Injectable, Logger } from '@nestjs/common';
import { sign } from 'jsonwebtoken';
import { DbService } from '../db/db.service';
import { Notifier, OrderEvent } from '../realtime/notifier';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
type Account = { project_id: string; client_email: string; private_key: string };
type Shown = { id: number; state: string; driver?: { id: number } | null; pickup?: { text?: string }; destination?: { text?: string } | null; estimate?: number | null };

/**
 * Push водителю такси через Firebase (HTTP v1, без библиотек). Включается ключом FCM_SERVICE_ACCOUNT_BASE64 — тем же, что у
 * сервера доставки: приложение Tarvuz Pro одно. Без ключа ничего не делает, заказы приходят как раньше, опросом.
 *
 * Сообщения идут данными, карточку рисует само приложение: taxi_offer — заказ предложен (со сроком), taxi_stop — предложение
 * снято или ушло другому, taxi_given — оператор назначил заказ сам.
 */
@Injectable()
export class PushService {
  private readonly log = new Logger(PushService.name);
  private account: Account | null | undefined;
  private bearer: { value: string; until: number } | null = null;
  /** кому сейчас предложен заказ: чтобы предложить один раз и снять у того же */
  private readonly offered = new Map<number, number>();
  /** сообщения одного заказа уходят по порядку: «снят» не обгоняет «предложен» */
  private readonly queue = new Map<number, Promise<void>>();

  /** Запрос по сети; в проверках подменяется. */
  fetchImpl: typeof fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(8000) });

  constructor(private readonly db: DbService, notifier: Notifier) {
    notifier.onOrder((e) => void this.onOrder(e));
  }

  onOrder(e: OrderEvent): Promise<void> {
    const o = e.order as Shown;
    if (!this.key()) return Promise.resolve();
    const next = (this.queue.get(o.id) ?? Promise.resolve())
      .then(() => this.tell(o))
      .catch((err) => this.log.warn(`push по заказу ${o.id}: ${(err as Error)?.message}`));
    this.queue.set(o.id, next);
    void next.then(() => {
      if (this.queue.get(o.id) === next) this.queue.delete(o.id);
    });
    return next;
  }

  private async tell(o: Shown): Promise<void> {
    const before = this.offered.get(o.id);
    const driver = o.driver?.id;
    if (o.state === 'offered' && driver) {
      if (before === driver) return;
      this.offered.set(o.id, driver);
      const left = await this.left(o.id, driver);
      // новому водителю дорога каждая секунда: он не ждёт, пока прежнему уйдёт «снято»
      await Promise.all([
        before ? this.send(before, { type: 'taxi_stop', orderId: String(o.id) }, 30) : null,
        left > 0 ? this.send(driver, { type: 'taxi_offer', orderId: String(o.id), leftS: String(left), ...this.words(o) }, left) : null,
      ]);
      return;
    }
    if (before) {
      this.offered.delete(o.id);
      // принял сам: на этом телефоне звонок уже замолчал, но мог звонить и другой его телефон
      await this.send(before, { type: 'taxi_stop', orderId: String(o.id) }, 30);
    }
    if (o.state === 'assigned' && driver && (await this.byOperator(o.id))) {
      await this.send(driver, { type: 'taxi_given', orderId: String(o.id), ...this.words(o) }, 120);
    }
  }

  private words(o: Shown) {
    return {
      place: [o.pickup?.text, o.destination?.text].filter(Boolean).join(' → '),
      sum: o.estimate ? String(Math.round(Number(o.estimate))).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') : '',
    };
  }

  /** Сколько секунд осталось водителю на ответ; 0 — предложение уже не его. */
  private async left(orderId: number, driverId: number): Promise<number> {
    const r = (
      await this.db.query(
        `SELECT extract(epoch FROM o.offered_at + make_interval(secs => COALESCE((g.dispatch->>'offer_timeout_s')::int, 15)) - now()) AS s
         FROM orders o JOIN crew_groups g ON g.id = o.group_id WHERE o.id=$1 AND o.state='offered' AND o.driver_id=$2`,
        [orderId, driverId],
      )
    ).rows[0];
    return r ? Math.max(0, Math.round(Number(r.s))) : 0;
  }

  /** Последнее назначение сделал оператор, а не сам водитель. */
  private async byOperator(orderId: number): Promise<boolean> {
    const r = (await this.db.query(`SELECT actor FROM order_events WHERE order_id=$1 AND to_state='assigned' ORDER BY id DESC LIMIT 1`, [orderId])).rows[0];
    return r?.actor === 'operator';
  }

  /** Сбой одного сообщения не мешает следующим. */
  private async send(driverId: number, data: Record<string, string>, ttlS: number): Promise<void> {
    try {
      await this.post(driverId, data, ttlS);
    } catch (err) {
      this.log.warn(`push ${data.type}: ${(err as Error)?.message}`);
    }
  }

  private async post(driverId: number, data: Record<string, string>, ttlS: number): Promise<void> {
    const account = this.key();
    if (!account) return;
    const devices = (await this.db.query('SELECT token FROM driver_devices WHERE driver_id=$1', [driverId])).rows as { token: string }[];
    if (!devices.length) return;
    const bearer = await this.signIn(account);
    await Promise.all(
      devices.map(async ({ token }) => {
        const r = await this.fetchImpl(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: { token, data, android: { priority: 'HIGH', ttl: `${Math.max(1, ttlS)}s` } } }),
        });
        if (r.ok) return;
        const text = await r.text().catch(() => '');
        if (r.status === 404 || (r.status === 400 && /registration token/i.test(text))) {
          await this.db.query('DELETE FROM driver_devices WHERE token=$1', [token]); // приложение удалено или адрес сменился
          return;
        }
        if (r.status === 401) this.bearer = null;
        this.log.warn(`Firebase не принял сообщение (${r.status})`);
      }),
    );
  }

  private key(): Account | null {
    if (this.account !== undefined) return this.account;
    const raw = (process.env.FCM_SERVICE_ACCOUNT_BASE64 ?? '').trim();
    let account: Account | null = null;
    if (raw) {
      try {
        const j = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
        if (j.project_id && j.client_email && j.private_key) account = j;
      } catch {
        /* сказано ниже */
      }
      if (!account) this.log.warn('FCM_SERVICE_ACCOUNT_BASE64 не читается: push водителям выключены');
    }
    return (this.account = account);
  }

  private async signIn(account: Account): Promise<string> {
    if (this.bearer && this.bearer.until > Date.now() + 60_000) return this.bearer.value;
    const assertion = sign({ scope: 'https://www.googleapis.com/auth/firebase.messaging' }, account.private_key, {
      algorithm: 'RS256',
      issuer: account.client_email,
      audience: TOKEN_URL,
      expiresIn: 3600,
    });
    const r = await this.fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    });
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
    if (!r.ok || !j.access_token) throw new Error(`вход в Firebase не удался (${r.status})`);
    this.bearer = { value: j.access_token, until: Date.now() + (j.expires_in ?? 3600) * 1000 };
    return j.access_token;
  }

  // ---- телефоны водителя

  /** Телефон принадлежит тому, кто вошёл на нём последним; у водителя помнятся пять последних. */
  async addDevice(driverId: number, token: string): Promise<void> {
    await this.db.query(
      `INSERT INTO driver_devices (token, driver_id) VALUES ($1,$2)
       ON CONFLICT (token) DO UPDATE SET driver_id = EXCLUDED.driver_id, updated_at = now()`,
      [token, driverId],
    );
    await this.db.query(
      `DELETE FROM driver_devices WHERE driver_id=$1
         AND token NOT IN (SELECT token FROM driver_devices WHERE driver_id=$1 ORDER BY updated_at DESC LIMIT 5)`,
      [driverId],
    );
  }

  async forgetDevice(driverId: number, token: string): Promise<void> {
    await this.db.query('DELETE FROM driver_devices WHERE driver_id=$1 AND token=$2', [driverId, token]);
  }
}
