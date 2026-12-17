import { execFileSync } from "node:child_process";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import type { TestProject } from "vitest/node";

/*
 * One in-memory MongoDB replica set for the whole integration run (transactions need a replica set).
 * A mongod already on PATH is used when there is one, so no binary is downloaded; otherwise
 * mongodb-memory-server downloads its default version once into its cache.
 */
function systemMongod(): string | undefined {
  if (process.env.MONGOMS_SYSTEM_BINARY) return process.env.MONGOMS_SYSTEM_BINARY;
  try {
    return execFileSync("which", ["mongod"], { encoding: "utf8" }).trim() || undefined;
  } catch {
    return undefined;
  }
}

let replSet: MongoMemoryReplSet | undefined;

export async function setup(project: TestProject) {
  const systemBinary = systemMongod();
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    ...(systemBinary ? { binary: { systemBinary } } : {}),
  });
  project.provide("mongoUri", replSet.getUri());
}

export async function teardown() {
  await replSet?.stop();
}

declare module "vitest" {
  export interface ProvidedContext {
    mongoUri: string;
  }
}
