// Post-build step: fill the service worker's precache list and version from the static export.
// Every page, script, style and font is listed, so the whole app opens without a connection.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const OUT = new URL("../out", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const SW = join(OUT, "sw.js");
if (!existsSync(SW)) {
  console.error(`build-sw: ${SW} not found — run next build first`);
  process.exit(1);
}

const SKIP = [/^legacy\//, /\.map$/, /^sw\.js$/, /^(file|globe|next|vercel|window)\.svg$/];

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

const hash = createHash("sha256");
const urls = [];
for (const full of files(OUT).sort()) {
  const rel = relative(OUT, full).split(sep).join("/");
  if (SKIP.some((re) => re.test(rel))) continue;
  hash.update(rel).update(readFileSync(full));
  // Pages are requested as /route/ (trailingSlash), not /route/index.html.
  urls.push(rel === "index.html" ? "/" : rel.endsWith("/index.html") ? `/${rel.slice(0, -"index.html".length)}` : `/${rel}`);
}

const version = hash.digest("hex").slice(0, 12);
const source = readFileSync(SW, "utf8")
  .replace('"__VERSION__"', JSON.stringify(version))
  .replace("/*__PRECACHE__*/ []", JSON.stringify(urls));
writeFileSync(SW, source);
console.log(`build-sw: ${urls.length} files precached, version ${version}`);
