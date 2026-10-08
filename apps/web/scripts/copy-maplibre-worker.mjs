// Copies MapLibre's web worker next to the app. The library resolves it relative to its own
// module URL, which does not exist once Next.js bundles the code; the map calls setWorkerUrl().
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const dist = dirname(require.resolve("maplibre-gl/package.json"));
const target = new URL("../public/vendor/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
mkdirSync(target, { recursive: true });
copyFileSync(join(dist, "dist", "maplibre-gl-worker.mjs"), join(target, "maplibre-gl-worker.js"));
console.log("copy-maplibre-worker: public/vendor/maplibre-gl-worker.js");
