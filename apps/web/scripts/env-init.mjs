// Creates .env.local from .env.example (if missing) and fills in freshly generated keys.
// Keys that are already set are kept, so running it again never changes a working setup.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const envPath = ".env.local";
let env = existsSync(envPath) ? readFileSync(envPath, "utf8") : readFileSync(".env.example", "utf8");

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const values = {
  JWT_PRIVATE_KEY: Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64"),
  JWT_PUBLIC_KEY: Buffer.from(publicKey.export({ type: "spki", format: "pem" })).toString("base64"),
  DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  CRON_SECRET: randomBytes(24).toString("hex"),
  AUDIT_HMAC_KEY: randomBytes(32).toString("hex"),
};

for (const [key, value] of Object.entries(values)) {
  const line = new RegExp(`^${key}=.*$`, "m");
  const current = env.match(line)?.[0];
  if (current && current !== `${key}=`) {
    console.log(`${key} already set — kept`);
    continue;
  }
  env = current ? env.replace(line, `${key}=${value}`) : `${env.trimEnd()}\n${key}=${value}\n`;
  console.log(`${key} generated`);
}

writeFileSync(envPath, env);
console.log(`Wrote ${envPath}. Now set MONGODB_URI (and MONGODB_DB) to your database.`);
