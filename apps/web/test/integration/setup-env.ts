import { generateKeyPairSync, randomBytes } from "node:crypto";
import { inject } from "vitest";

// Each test file gets its own database on the shared replica set, fresh keys, and test mode
// (no rate limiting, no background jobs). Nothing here can reach a real database.
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
Object.assign(process.env, {
  NODE_ENV: "test",
  MONGODB_URI: inject("mongoUri"),
  MONGODB_DB: `it_${randomBytes(6).toString("hex")}`,
  JWT_PRIVATE_KEY: Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64"),
  JWT_PUBLIC_KEY: Buffer.from(publicKey.export({ type: "spki", format: "pem" })).toString("base64"),
  DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  RUN_JOBS_IN_PROCESS: "false",
  SMS_PROVIDER: "log",
  SMTP_URL: "memory",
  LOG_LEVEL: "silent",
});
