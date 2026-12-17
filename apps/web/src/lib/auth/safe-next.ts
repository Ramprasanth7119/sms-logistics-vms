/** Pages that sign in: sending someone back to one after signing in would loop. */
const SIGN_IN_PAGES = new Set(["/login", "/finance-login"]);

/**
 * Where to go after signing in: `next` when it is a page of this app, else `fallback`. Refuses
 * anything that could leave the origin once a browser parses it: `//host`, backslashes (browsers
 * read `/\host` as `//host`), control characters such as a tab (stripped by the URL parser), and
 * the same tricks percent-encoded.
 */
export function safeNext(next: string | null, fallback: string, origin = typeof window === "undefined" ? "http://localhost" : window.location.origin): string {
  if (!next || !next.startsWith("/")) return fallback;
  let decoded: string;
  try {
    decoded = decodeURIComponent(next);
  } catch {
    return fallback;
  }
  for (const s of [next, decoded]) {
    if (s.startsWith("//") || s.includes("\\") || /[\u0000-\u001f\u007f]/.test(s)) return fallback;
  }
  let url: URL;
  try {
    url = new URL(next, origin);
  } catch {
    return fallback;
  }
  if (url.origin !== origin || SIGN_IN_PAGES.has(url.pathname)) return fallback;
  return url.pathname + url.search + url.hash;
}
