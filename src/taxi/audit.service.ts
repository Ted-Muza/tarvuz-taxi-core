import { Injectable } from '@nestjs/common';
import type { Principal } from '../auth/auth.service';
import { DbService } from '../db/db.service';

/** Журнал действий сотрудников. Сбой записи в журнал не должен ломать само действие. */
@Injectable()
export class AuditService {
  constructor(private readonly db: DbService) {}

  async log(who: Principal, action: string, entity: string, entityId: number | null, details: Record<string, unknown> = {}): Promise<void> {
    try {
      await this.db.query(
        'INSERT INTO audit_log (actor_kind, actor_id, service_id, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [who.kind, who.id, who.serviceId, action, entity, entityId, JSON.stringify(details)],
      );
    } catch (e) {
      console.error('не удалось записать в журнал действий', action, e instanceof Error ? e.message : e);
    }
  }

  async list(serviceId: number | null, limit = 100) {
    const rows = (
      await this.db.query(
        `SELECT at, actor_kind, actor_id, action, entity, entity_id, details FROM audit_log
         WHERE ($1::int IS NULL OR service_id = $1) ORDER BY id DESC LIMIT $2`,
        [serviceId, Math.min(limit, 500)],
      )
    ).rows;
    return rows.map((r) => ({ at: r.at, actorKind: r.actor_kind, actorId: r.actor_id, action: r.action, entity: r.entity, entityId: r.entity_id == null ? null : Number(r.entity_id), details: r.details }));
  }
}
