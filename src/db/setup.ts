import { DbService } from './db.service';
import { seed } from './seed';

/** `npm run db:setup`: применяет миграции и заводит стартовые данные. */
async function main() {
  const db = new DbService();
  try {
    const applied = await db.migrate();
    const ids = await seed(db);
    console.log(`миграции: ${applied.length ? applied.join(', ') : 'новых нет'}; служба ${ids.serviceId}, группа ${ids.groupId}`);
  } finally {
    await db.onModuleDestroy();
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
