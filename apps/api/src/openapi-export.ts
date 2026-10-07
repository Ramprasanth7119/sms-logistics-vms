import "reflect-metadata";
import { writeFileSync } from "node:fs";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { buildOpenApiDocument, configureApp } from "./bootstrap";

/** Writes the OpenAPI contract to openapi.json (used in CI to detect contract changes). */
async function main(): Promise<void> {
  const app = await NestFactory.create(AppModule, { logger: false });
  configureApp(app);
  await app.init();
  const out = process.argv[2] ?? "openapi.json";
  writeFileSync(out, JSON.stringify(buildOpenApiDocument(app), null, 2));
  await app.close();
  console.warn(`OpenAPI document written to ${out}`);
}

void main();
