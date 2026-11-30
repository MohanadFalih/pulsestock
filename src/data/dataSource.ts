/**
 * Where the dashboard reads its data files (public/data/*.json).
 *
 * The sync workflows commit fresh data to GitHub several times an hour. If
 * the site served those files from its own build, every data commit would
 * need a new Vercel deployment (and the Hobby plan's daily limit was hit).
 * Instead, production reads the latest committed file straight from GitHub
 * (raw.githubusercontent.com — the repo is public, CORS is open) and Vercel
 * builds only when code changes (see `ignoreCommand` in vercel.json).
 *
 * Fallback: if GitHub cannot be reached (or the repo is made private), the
 * copy baked into the last deployment (`/data/...`) is used instead, so the
 * page still works, just with older data.
 */

const RAW_BASE = "https://raw.githubusercontent.com/MohanadFalih/pulsestock/main/public";

/** fetch() for a site data file; `url` is the same-origin path, e.g. "/data/live.json?t=…". */
export async function fetchData(url: string, init?: RequestInit): Promise<Response> {
  const isDataFile = url.startsWith("/data/");
  const local = typeof location !== "undefined" && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  if (!isDataFile || local) return fetch(url, init);
  try {
    const res = await fetch(RAW_BASE + url, init);
    if (res.ok) return res;
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") throw err;
  }
  return fetch(url, init);
}
