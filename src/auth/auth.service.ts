import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { DbService } from '../db/db.service';
import { normPhone } from '../taxi/orders.service';

export type Role = 'admin' | 'operator' | 'partner' | 'driver' | 'system';

/** Кто делает запрос. serviceId пустой только у администратора платформы и у служебного ключа. */
export interface Principal {
  kind: 'staff' | 'driver' | 'system';
  id: number;
  role: Role;
  serviceId: number | null;
}

const MAX_FAILS = 5;
const LOCK_MIN = 15;
const TTL: Record<Principal['kind'], string> = { staff: '12h', driver: '30d', system: '1h' };

export function hashPassword(password: string): string {
  if (password.length < 8) throw new Error('пароль короче 8 символов');
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(password, salt, 64).toString('hex')}`;
}

export function checkPassword(password: string, stored: string | null): boolean {
  const [alg, salt, hash] = (stored ?? '').split('$');
  // при отсутствии хеша всё равно считаем, чтобы время ответа не выдавало, есть ли такой логин
  const want = Buffer.from(hash || '00'.repeat(64), 'hex');
  const got = scryptSync(password, Buffer.from(salt || '00', 'hex'), want.length);
  return timingSafeEqual(got, want) && alg === 'scrypt' && !!hash;
}

@Injectable()
export class AuthService {
  constructor(private readonly db: DbService) {}

  private secret(): string {
    const s = process.env.JWT_SECRET;
    if (s && s.length >= 32) return s;
    if (process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET не задан или короче 32 символов');
    return 'только-для-разработки-и-тестов-не-для-сервера';
  }

  sign(p: Principal, version = 0): string {
    return jwt.sign({ k: p.kind, r: p.role, s: p.serviceId, v: version }, this.secret(), { subject: String(p.id), expiresIn: TTL[p.kind] as any, algorithm: 'HS256' });
  }

  verify(token: string): Principal {
    try {
      const d = jwt.verify(token, this.secret(), { algorithms: ['HS256'] }) as jwt.JwtPayload;
      return { kind: d.k, id: Number(d.sub), role: d.r, serviceId: d.s ?? null };
    } catch {
      throw new UnauthorizedException('вход не выполнен или срок входа истёк');
    }
  }

  /**
   * Проверяет токен и то, что он не отозван: сотрудник или водитель активен, а версия входа не менялась.
   * Так блокировка сотрудника и «выйти на всех устройствах» действуют сразу, а не через 12 часов.
   */
  async authenticate(token: string): Promise<Principal> {
    const who = this.verify(token);
    if (who.kind === 'system') return who;
    let version = 0;
    try {
      version = Number((jwt.decode(token) as jwt.JwtPayload)?.v ?? 0);
    } catch {
      /* подпись уже проверена выше */
    }
    const table = who.kind === 'staff' ? 'staff' : 'drivers';
    const row = (await this.db.query(`SELECT active, token_version FROM ${table} WHERE id=$1`, [who.id])).rows[0];
    if (!row || !row.active || row.token_version !== version) throw new UnauthorizedException('вход отозван: войдите заново');
    return who;
  }

  /** «Выйти на всех устройствах»: все выданные ранее токены перестают действовать. */
  async revoke(kind: 'staff' | 'driver', id: number): Promise<void> {
    await this.db.query(`UPDATE ${kind === 'staff' ? 'staff' : 'drivers'} SET token_version = token_version + 1 WHERE id=$1`, [id]);
  }

  staffLogin(login: string, password: string) {
    return this.login('staff', 'login', String(login ?? '').trim().toLowerCase(), password);
  }

  driverLogin(phone: string, password: string) {
    return this.login('drivers', 'phone', normPhone(phone), password);
  }

  /** Пять неверных паролей подряд закрывают вход на 15 минут. */
  private async login(table: 'staff' | 'drivers', key: 'login' | 'phone', value: string, password: string) {
    const fail = new UnauthorizedException('неверный логин или пароль');
    const row = (await this.db.query(`SELECT id, service_id, password_hash, active, locked_until, token_version, ${table === 'staff' ? 'role' : `'driver' AS role`} FROM ${table} WHERE ${key}=$1`, [value])).rows[0];
    const ok = checkPassword(String(password ?? ''), row?.password_hash ?? null);
    if (!row || !row.active) throw fail;
    if (row.locked_until && new Date(row.locked_until) > new Date()) throw new ForbiddenException(`вход закрыт на ${LOCK_MIN} минут после ${MAX_FAILS} неверных попыток`);
    if (!ok) {
      await this.db.query(
        `UPDATE ${table} SET failed_count = CASE WHEN failed_count + 1 >= $2 THEN 0 ELSE failed_count + 1 END,
                locked_until = CASE WHEN failed_count + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END WHERE id=$1`,
        [row.id, MAX_FAILS, LOCK_MIN],
      );
      throw fail;
    }
    // вошли, может быть, со старой сборки приложения: что она умеет, она скажет сама (GET /drivers/me?next=1)
    await this.db.query(`UPDATE ${table} SET failed_count = 0, locked_until = NULL${table === 'drivers' ? ', app_next = false' : ''} WHERE id=$1`, [row.id]);
    const principal: Principal = { kind: table === 'staff' ? 'staff' : 'driver', id: row.id, role: row.role, serviceId: row.service_id };
    return { token: this.sign(principal, row.token_version), role: principal.role, id: principal.id, serviceId: principal.serviceId };
  }

  async createStaff(login: string, password: string, role: 'admin' | 'operator' | 'partner', serviceId: number | null, fullName = '') {
    const r = await this.db.query('INSERT INTO staff (login, password_hash, role, service_id, full_name) VALUES ($1,$2,$3,$4,$5) RETURNING id', [login.trim().toLowerCase(), hashPassword(password), role, serviceId, fullName]);
    return r.rows[0].id as number;
  }

  /** Смена пароля сотрудника: сбрасывает блокировку и отзывает все прежние входы. */
  async setStaffPassword(login: string, password: string) {
    const r = await this.db.query('UPDATE staff SET password_hash=$2, failed_count=0, locked_until=NULL, token_version = token_version + 1 WHERE login=$1 RETURNING id', [login.trim().toLowerCase(), hashPassword(password)]);
    if (!r.rows[0]) throw new Error(`сотрудника ${login} нет`);
    return r.rows[0].id as number;
  }

  async setDriverPassword(driverId: number, password: string) {
    // смена пароля отзывает все прежние входы водителя
    await this.db.query('UPDATE drivers SET password_hash=$2, failed_count=0, locked_until=NULL, token_version = token_version + 1 WHERE id=$1', [driverId, hashPassword(password)]);
  }
}
