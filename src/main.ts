import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './configure';
import { DbService } from './db/db.service';

async function bootstrap() {
  if (process.env.NODE_ENV === 'production' && (process.env.JWT_SECRET ?? '').length < 32) throw new Error('JWT_SECRET не задан или короче 32 символов');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  configureApp(app);
  const applied = await app.get(DbService).migrate();
  if (applied.length) console.log(`применены миграции: ${applied.join(', ')}`);
  await app.listen(Number(process.env.PORT ?? 3100));
}
bootstrap();
