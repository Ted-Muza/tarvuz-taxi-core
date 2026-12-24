import { AuthService } from '../auth/auth.service';
import { DbService } from './db.service';

/**
 * Меняет пароль сотрудника: `NEW_PASSWORD=... node dist/src/db/set-password.js <логин>`.
 * Пароль берётся из переменной окружения, чтобы не оставаться в истории команд.
 * Все прежние входы этого сотрудника перестают действовать, блокировка снимается.
 */
async function main() {
  const [login] = process.argv.slice(2);
  const password = process.env.NEW_PASSWORD ?? '';
  if (!login || password.length < 8) {
    console.error('нужны логин и NEW_PASSWORD не короче 8 символов');
    process.exit(1);
  }
  const db = new DbService();
  try {
    const id = await new AuthService(db).setStaffPassword(login, password);
    console.log(`пароль сотрудника ${login} (id ${id}) изменён, прежние входы отозваны`);
  } finally {
    await db.onModuleDestroy();
  }
}
main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
