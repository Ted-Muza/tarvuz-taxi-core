import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../auth/auth.guard';
import { DbService } from '../db/db.service';

@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly db: DbService) {}

  /** Отвечает «всё хорошо», только если жива и база: по этому адресу следит мониторинг и запасной сервер. */
  @Get()
  async health() {
    try {
      await this.db.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableException({ ok: false, service: 'tarvuz-taxi-core', db: false });
    }
    return { ok: true, service: 'tarvuz-taxi-core', db: true };
  }
}
