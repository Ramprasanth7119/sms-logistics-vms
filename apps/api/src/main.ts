import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Logger } from "nestjs-pino";
import { AppModule } from "./app.module";
import { configureApp, mountApiDocs } from "./bootstrap";
import { ENV, type Env } from "./config/env";

async function main(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true, bodyParser: true, rawBody: true });
  app.useLogger(app.get(Logger));
  configureApp(app);
  mountApiDocs(app);
  const env = app.get<Env>(ENV);
  await app.listen(env.API_PORT);
  app.get(Logger).log(`VMS API listening on ${env.API_PUBLIC_URL}/api/v1 (docs: /api/v1/docs)`);
}

void main();
