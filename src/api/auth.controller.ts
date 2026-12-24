import { Body, Controller, Get, HttpException, Ip, Post } from '@nestjs/common';
import { Public, Roles, Who } from '../auth/auth.guard';
import { AuthService, Principal } from '../auth/auth.service';

/** Не больше 30 попыток входа с одного адреса за 5 минут: защита от перебора паролей по разным логинам. */
const attempts = new Map<string, { count: number; until: number }>();
function throttle(ip: string) {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.until < now) {
    attempts.set(ip, { count: 1, until: now + 5 * 60_000 });
    if (attempts.size > 10_000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
    return;
  }
  if (++a.count > 30) throw new HttpException('слишком много попыток входа, подождите 5 минут', 429);
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Вход оператора, администратора или партнёра. */
  @Public()
  @Post('login')
  login(@Body() b: { login: string; password: string }, @Ip() ip: string) {
    throttle(ip);
    return this.auth.staffLogin(b?.login, b?.password);
  }

  /** Вход водителя по номеру телефона и паролю, который выдал администратор. */
  @Public()
  @Post('driver/login')
  driverLogin(@Body() b: { phone: string; password: string }, @Ip() ip: string) {
    throttle(ip);
    return this.auth.driverLogin(b?.phone, b?.password);
  }

  /** Выйти на всех устройствах: прежние токены перестают действовать. */
  @Roles('operator', 'partner', 'driver')
  @Post('logout-all')
  async logoutAll(@Who() who: Principal) {
    if (who.kind !== 'system') await this.auth.revoke(who.kind, who.id);
    return { ok: true };
  }

  @Roles('operator', 'partner', 'driver', 'system')
  @Get('me')
  me(@Who() who: Principal) {
    return who;
  }
}
