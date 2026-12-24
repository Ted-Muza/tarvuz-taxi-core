import { DbService } from './db.service';

/**
 * `npm run sessions:revoke-all`: все выданные входы сотрудников и водителей перестают действовать, всем нужно войти заново.
 * Запускается при подозрении, что сервер или копия базы попали в чужие руки. Пароли при этом не меняются.
 */
async function main() {
  const db = new DbService();
  try {
    const s = await db.query('UPDATE staff SET token_version = token_version + 1');
    const d = await db.query('UPDATE drivers SET token_version = token_version + 1');
    console.log(`входы отозваны: сотрудников ${s.rowCount}, водителей ${d.rowCount}`);
  } finally {
    await db.onModuleDestroy();
  }
}
main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
