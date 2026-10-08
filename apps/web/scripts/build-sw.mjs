// Post-build step: write public/sw.js from scripts/sw.template.js with the precache list and version.
// Precaches every static asset of the build and every page route, so the app shell opens offline
// (data itself comes from the offline engine's IndexedDB, never from this cache).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const here = (p) => new URL(p, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const NEXT = here("../.next");
const TEMPLATE = here("./sw.template.js");
const TARGET = here("../public/sw.js");
if (!existsSync(join(NEXT, "BUILD_ID"))) {
  console.error("build-sw: .next/BUILD_ID not found — run next build first");
  process.exit(1);
}

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

const urls = [];
const staticDir = join(NEXT, "static");
for (const full of files(staticDir).sort()) {
  const rel = relative(staticDir, full).split(sep).join("/");
  if (!/\.map$/.test(rel)) urls.push(`/_next/static/${rel}`);
}
// Page routes (no dynamic segments, no API, no legacy reference screens).
const routes = JSON.parse(readFileSync(join(NEXT, "app-path-routes-manifest.json"), "utf8"));
for (const path of new Set(Object.values(routes))) {
  if (path.includes("[") || path.startsWith("/api") || path.startsWith("/legacy") || path.startsWith("/_")) continue;
  urls.push(path);
}

const version = createHash("sha256").update(readFileSync(join(NEXT, "BUILD_ID"))).update(urls.join("\n")).digest("hex").slice(0, 12);
const source = readFileSync(TEMPLATE, "utf8").replace('"__VERSION__"', JSON.stringify(version)).replace("/*__PRECACHE__*/ []", JSON.stringify(urls));
writeFileSync(TARGET, source);
console.log(`build-sw: ${urls.length} files precached, version ${version}`);
