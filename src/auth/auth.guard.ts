import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'crypto';
import { AuthService, Principal, Role } from './auth.service';

/** Доступно без входа (проверка состояния, сам вход). */
export const Public = () => SetMetadata('public', true);
/** Кому разрешён метод. Без этой отметки метод доступен только администратору. */
export const Roles = (...roles: Role[]) => SetMetadata('roles', roles);
/** Тот, кто делает запрос. */
export const Who = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => ctx.switchToHttp().getRequest().principal);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService, private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>('public', targets)) return true;
    const req = ctx.switchToHttp().getRequest();
    const principal = await this.principal(req.headers);
    req.principal = principal;
    const roles = this.reflector.getAllAndOverride<Role[]>('roles', targets) ?? [];
    if (principal.role !== 'admin' && !roles.includes(principal.role)) throw new ForbiddenException('недостаточно прав');
    return true;
  }

  private async principal(headers: Record<string, string | undefined>): Promise<Principal> {
    const bearer = /^Bearer (.+)$/.exec(headers.authorization ?? '')?.[1];
    if (bearer) return this.auth.authenticate(bearer);
    // служебный ключ: для своих серверов (сайт, клиентское приложение), не для людей
    const key = process.env.API_KEY;
    const given = headers['x-api-key'];
    if (key && key.length >= 24 && given) {
      const a = Buffer.from(given);
      const b = Buffer.from(key);
      if (a.length === b.length && timingSafeEqual(a, b)) return { kind: 'system', id: 0, role: 'system', serviceId: null };
    }
    throw new UnauthorizedException('нужен вход');
  }
}
