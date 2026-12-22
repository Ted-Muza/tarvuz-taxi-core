import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DbService } from './db/db.service';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  if (process.env.NODE_ENV === 'production' && !process.env.API_KEY) throw new Error('API_KEY не задан');
  const applied = await app.get(DbService).migrate();
  if (applied.length) console.log(`применены миграции: ${applied.join(', ')}`);
  await app.listen(Number(process.env.PORT ?? 3100));
}
bootstrap();
