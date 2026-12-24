import { NestExpressApplication } from '@nestjs/platform-express';
import { existsSync } from 'fs';
import { join } from 'path';

/** Общая настройка HTTP для сервера и для тестов, чтобы они вели себя одинаково. */
export function configureApp(app: NestExpressApplication): void {
  app.setGlobalPrefix('api/v1');
  // трек длинной поездки не помещается в стандартные 100 КБ
  app.useBodyParser('json', { limit: '4mb' });
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // за обратным прокси настоящий адрес клиента приходит в заголовке
  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const origins = (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origins.length) app.enableCors({ origin: origins });
  // веб-страницы панели: из папки web (рядом с кодом и в контейнере)
  const web = [join(__dirname, '..', 'web'), join(__dirname, '..', '..', 'web')].find((d) => existsSync(d));
  if (web) {
    // /operator/ операторская, /admin/ управление; старые адреса ведут в операторскую
    app.use((req: { path: string }, res: { redirect(u: string): void }, next: () => void) => (['/', '/panel', '/panel/', '/operator', '/panel/driver.html'].includes(req.path) ? res.redirect(req.path.endsWith('driver.html') ? '/operator/driver.html' : '/operator/') : req.path === '/admin' ? res.redirect('/admin/') : next()));
    app.useStaticAssets(web, { prefix: '/' });
  }
  app.enableShutdownHooks();
}
