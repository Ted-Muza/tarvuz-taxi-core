import { AuthService } from '../auth/auth.service';
import { DbService } from './db.service';

/**
 * Заводит сотрудника: `NEW_PASSWORD=... npm run user:create -- <логин> <admin|operator|partner> [id службы] ["Имя"]`.
 * Пароль берётся из переменной окружения, чтобы не оставаться в истории команд. Готовых паролей в системе нет.
 */
async function main() {
  const [login, role, service, name] = process.argv.slice(2);
  const password = process.env.NEW_PASSWORD ?? '';
  if (!login || !['admin', 'operator', 'partner'].includes(role) || password.length < 8) {
    console.error('нужны логин, роль (admin, operator или partner) и NEW_PASSWORD не короче 8 символов');
    process.exit(1);
  }
  const db = new DbService();
  try {
    const id = await new AuthService(db).createStaff(login, password, role as 'admin', service ? Number(service) : null, name ?? '');
    console.log(`создан сотрудник ${login}, роль ${role}, id ${id}`);
  } finally {
    await db.onModuleDestroy();
  }
}
main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
