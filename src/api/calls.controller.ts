import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, HttpCode, Param, Post, Query, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import { Public, Roles, Who } from '../auth/auth.guard';
import { Principal } from '../auth/auth.service';
import { CallsService } from '../taxi/calls';

const serviceOf = (who: Principal, given?: unknown) => {
  const id = Number(given ?? who.serviceId);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestException('serviceId: нужно число');
  if (who.serviceId != null && who.serviceId !== id) throw new ForbiddenException('чужая служба');
  return id;
};

/**
 * Звонки на короткий номер. АТС сообщает о звонке (POST /calls/event), операторская показывает карточку звонящего
 * с двумя кнопками: «Такси» и «Доставка».
 *
 * Ключ АТС отдельный (CALLS_KEY, не короче 24 знаков, заголовок x-calls-key): он умеет только сообщать о звонках,
 * общий служебный ключ телефонии не отдаётся. Пока ключа нет, приём звонков закрыт.
 */
@Controller('calls')
export class CallsController {
  constructor(private readonly calls: CallsService) {}

  @Public() // общий вход здесь не годится: АТС не человек, её ключ проверяется ниже
  @HttpCode(200)
  @Post('event')
  event(@Headers('x-calls-key') given: string | undefined, @Body() body: { id?: string; phone?: string; state?: string; line?: string; serviceId?: number }) {
    const key = process.env.CALLS_KEY ?? '';
    if (key.length < 24) throw new ServiceUnavailableException('приём звонков не настроен');
    const a = Buffer.from(given ?? '');
    const b = Buffer.from(key);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('неверный ключ');
    const serviceId = Number(body?.serviceId ?? 1);
    if (!Number.isInteger(serviceId) || serviceId <= 0) throw new BadRequestException('serviceId: нужно число');
    return { ok: !!this.calls.event({ id: body?.id, phone: body?.phone, state: body?.state, line: body?.line, serviceId }) };
  }

  /** Звонки, которые никто ещё не взял, и адрес операторской доставки. */
  @Roles('operator')
  @Get()
  list(@Who() who: Principal, @Query('serviceId') serviceId?: string) {
    return { calls: this.calls.active(serviceOf(who, serviceId)), deliveryUrl: (process.env.DELIVERY_ADMIN_URL || 'https://admin.tarvuzgo.uz').replace(/\/+$/, '') };
  }

  @Roles('operator')
  @HttpCode(200)
  @Post(':id/take')
  take(@Who() who: Principal, @Param('id') id: string, @Body() body: { as?: string; serviceId?: number }) {
    if (body?.as !== 'taxi' && body?.as !== 'delivery') throw new BadRequestException('as: taxi или delivery');
    return { ok: this.calls.take(id, who.id, body.as, serviceOf(who, body?.serviceId)) };
  }
}
