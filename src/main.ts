import 'dotenv/config';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrap() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');

  const app = await NestFactory.create(AppModule);
  const token = process.env.WALLET_API_TOKEN;
  if (token) {
    const hash = (value: string) => createHash('sha256').update(value).digest();
    const expected = hash(`Bearer ${token}`);
    app.use(
      '/graphql',
      (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        if (timingSafeEqual(expected, hash(req.headers.authorization ?? '')))
          return next();
        res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end();
      },
    );
  }

  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3917), '0.0.0.0');
  Logger.log(await app.getUrl(), 'Wallet');
}

await bootstrap();
