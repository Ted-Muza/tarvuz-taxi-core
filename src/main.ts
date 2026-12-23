import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DbService } from './db/db.service';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  if (process.env.NODE_ENV === 'production' && (process.env.JWT_SECRET ?? '').length < 32) throw new Error('JWT_SECRET не задан или короче 32 символов');
  const applied = await app.get(DbService).migrate();
  if (applied.length) console.log(`применены миграции: ${applied.join(', ')}`);
  await app.listen(Number(process.env.PORT ?? 3100));
}
bootstrap();
