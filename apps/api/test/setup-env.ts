import "reflect-metadata";
import { inject } from "vitest";

// Each test worker receives the container connection details from the global setup.
Object.assign(process.env, inject("testEnv"));
