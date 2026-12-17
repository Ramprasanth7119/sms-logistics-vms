import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // `const { version: _v, ...patch } = input` drops a field: the omitted names are the point.
      "@typescript-eslint/no-unused-vars": ["warn", { ignoreRestSiblings: true }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Pre-existing mock-data screens kept only as a design reference; each is deleted when its
    // module is rebuilt against the API (see docs/architecture.md). Not maintained code.
    "src/legacy/**",
    "src/app/legacy/**",
    "playwright-report/**",
    // Copied from node_modules at dev/build time (scripts/copy-maplibre-worker.mjs), git-ignored.
    "public/vendor/**",
  ]),
]);

export default eslintConfig;
