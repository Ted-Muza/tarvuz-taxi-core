import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'crypto';

/**
 * Временная защита до появления входа по ролям: все запросы, кроме проверки состояния,
 * должны нести заголовок X-Api-Key, равный переменной окружения API_KEY.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{ path: string; headers: Record<string, string | undefined> }>();
    if (req.path.endsWith('/health')) return true;
    const key = process.env.API_KEY;
    if (!key) {
      if (process.env.NODE_ENV === 'production') throw new UnauthorizedException('API_KEY не задан на сервере');
      return true; // локальная разработка и тесты
    }
    const given = Buffer.from(req.headers['x-api-key'] ?? '');
    const want = Buffer.from(key);
    if (given.length !== want.length || !timingSafeEqual(given, want)) throw new UnauthorizedException('неверный ключ доступа');
    return true;
  }
}
