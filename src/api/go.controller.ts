import { BadRequestException, Controller, Get, Headers, Query } from '@nestjs/common';
import { Public } from '../auth/auth.guard';
import { GoAuthService } from '../auth/go-auth.service';
import { RoutingService } from '../taxi/routing.service';

/**
 * Для курьеров службы доставки Tarvuz Go. Они работают в том же приложении Tarvuz Pro, что и водители такси, и едут по тому же
 * навигатору: маршрут по дорогам им отдаёт этот сервер. Вход — сессия курьера с сервера Tarvuz Go (см. GoAuthService).
 */
@Controller('go')
export class GoController {
  constructor(private readonly go: GoAuthService, private readonly routing: RoutingService) {}

  /** Путь по дорогам между двумя точками: длина, время, линия и повороты — то же, что получает водитель такси. */
  @Public() // общий вход сервера такси здесь не годится: сессию проверяет GoAuthService
  @Get('route')
  async route(
    @Headers('authorization') authorization: string | undefined,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('steps') steps?: string,
    @Query('lang') lang?: string,
  ) {
    await this.go.courier(authorization);
    const p = (v: string, n: string) => {
      const [lat, lon] = String(v ?? '').split(',').map(Number);
      if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) throw new BadRequestException(`${n}: нужны широта и долгота через запятую`);
      return { lat, lon };
    };
    return this.routing.route(p(from, 'from'), p(to, 'to'), steps === '1', lang === 'uz' ? 'uz' : 'ru');
  }
}
