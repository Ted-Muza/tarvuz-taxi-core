import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { Pool, PoolClient, QueryResultRow } from 'pg';

/** Одно соединение из пула или транзакция: у обоих есть query(). */
export interface Db {
  query<R extends QueryResultRow = any>(text: string, params?: unknown[]): Promise<{ rows: R[]; rowCount: number | null }>;
}

@Injectable()
export class DbService implements Db, OnModuleDestroy {
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });

  query<R extends QueryResultRow = any>(text: string, params: unknown[] = []) {
    return this.pool.query<R>(text, params as any[]);
  }

  /**
   * Выполняет fn в одной транзакции: либо всё, либо ничего. Если два действия ждали друг друга и база прервала это
   * (40P01), оно начинается заново: ничего из него не записано, а второе к тому времени уже закончилось.
   */
  async tx<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await this.once(fn);
      } catch (e) {
        if ((e as { code?: string })?.code !== '40P01' || i >= 3) throw e;
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 60 * (i + 1)));
      }
    }
  }

  private async once<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  /** Применяет ещё не применённые файлы из db/migrations по порядку имён. */
  async migrate(dir = join(process.cwd(), 'db', 'migrations')): Promise<string[]> {
    await this.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await this.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const applied: string[] = [];
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      const sql = readFileSync(join(dir, name), 'utf8');
      await this.tx(async (db) => {
        await db.query(sql);
        await db.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      });
      applied.push(name);
    }
    return applied;
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
