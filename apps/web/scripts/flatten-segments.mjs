// Post-build step for the static export.
//
// Next.js 16.4 writes per-segment prefetch payloads as nested folders, e.g.
//   out/dashboard/__next.!KGFwcCk/dashboard/__PAGE__.txt
// but the client router requests the dot-joined name:
//   /dashboard/__next.!KGFwcCk.dashboard.__PAGE__.txt
// Without the flat copy every navigation logs 404s and falls back to a full payload fetch.
// Writing both names keeps the export working on any static host (S3/CloudFront, nginx, Capacitor).
// Remove this script once Next.js emits matching names (check: `find out -path "*__next.*/*"`).
import { copyFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const OUT = new URL("../out", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
if (!existsSync(OUT)) {
  console.error(`flatten-segments: ${OUT} not found — run next build first`);
  process.exit(1);
}

let copied = 0;

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (!statSync(full).isDirectory()) continue;
    if (name.startsWith("__next.")) {
      for (const file of files(full)) {
        const flatName = `${name}.${relative(full, file).split(sep).join(".")}`;
        const target = join(dir, flatName);
        if (!existsSync(target)) {
          copyFileSync(file, target);
          copied++;
        }
      }
    } else {
      walk(full);
    }
  }
}

walk(OUT);
console.log(`flatten-segments: wrote ${copied} flat segment file(s)`);
