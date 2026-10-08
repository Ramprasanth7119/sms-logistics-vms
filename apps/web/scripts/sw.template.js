/* VMS service worker: keeps the app shell available offline.
 *
 * Data does not go through here: the app keeps its own copy in IndexedDB and syncs it with the
 * API (served under /api/ and never intercepted). This worker only makes the pages,
 * scripts and styles load without a connection.
 *
 * Template: the build (scripts/build-sw.mjs) writes public/sw.js from it with VERSION and PRECACHE filled in.
 */
const VERSION = "__VERSION__";
const PRECACHE = /*__PRECACHE__*/ [];
const CACHE = `vms-shell-${VERSION}`;
const NAVIGATION_TIMEOUT_MS = 4000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // Small batches: one failed file must not abort the whole install on a flaky connection.
      for (let i = 0; i < PRECACHE.length; i += 20) {
        await Promise.all(PRECACHE.slice(i, i + 20).map((url) => cache.add(new Request(url, { cache: "reload" })).catch(() => undefined)));
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith("vms-shell-") && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

/** /vehicles/view?id=1 → /vehicles/view (one cached copy per page, whatever the query). */
function pageKey(url) {
  const path = url.pathname.length > 1 && url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;
  return new URL(path, url.origin).href;
}

async function fromCache(request, key) {
  const cache = await caches.open(CACHE);
  return (await cache.match(key ?? request, { ignoreSearch: true })) ?? undefined;
}

async function networkFirst(request, key, timeoutMs) {
  const cache = await caches.open(CACHE);
  try {
    const response = await Promise.race([
      fetch(request),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs)),
    ]);
    if (response.ok) await cache.put(key ?? request, response.clone());
    return response;
  } catch {
    const cached = await fromCache(request, key);
    if (cached) return cached;
    if (request.mode === "navigate") {
      const shell = (await fromCache(request, new URL("/dashboard", self.location.origin).href)) ?? (await fromCache(request, new URL("/", self.location.origin).href));
      if (shell) return shell;
    }
    return Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // The API (/api/*) is served from this origin too: never intercept or cache it — responses are
  // per user and per data mode (live/demo). The offline engine keeps data in IndexedDB instead.
  if (url.origin !== self.location.origin || url.pathname === "/sw.js" || url.pathname.startsWith("/legacy/") || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, pageKey(url), NAVIGATION_TIMEOUT_MS));
  } else if (url.pathname.startsWith("/_next/static/")) {
    // Content-hashed: the cached copy is always right.
    event.respondWith(fromCache(request).then((cached) => cached ?? networkFirst(request, undefined, 30000)));
  } else {
    event.respondWith(networkFirst(request, undefined, NAVIGATION_TIMEOUT_MS));
  }
});
