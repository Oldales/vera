// Downloads one source file for the catalog builder, trying again when the site has a bad moment.
// A whole build stops without these files, so one 503 must not cost the week's rebuild (2026-12-27).

/** Waits between tries, in ms: about three minutes in all. */
export const RETRY_WAITS_MS = Object.freeze([5000, 15000, 45000, 120000]);

const MAX_RETRY_AFTER_MS = 120000;
const HEADERS = Object.freeze({ "User-Agent": "VeraCatalogBuilder/1.0" });

/**
 * Fetches `url` and returns what `read(res)` makes of it (the response itself by default).
 * A network error, a 429, a 5xx or a failed `read` (a body cut short) is tried again. Any other status throws at once:
 * asking again doesn't bring back a file that's gone. After the last try the error is thrown, never swallowed.
 */
export async function downloadSource(url, {
  label,
  read = (res) => res,
  fetchFn = globalThis.fetch,
  waitsMs = RETRY_WAITS_MS,
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  for (let attempt = 0; ; attempt++) {
    let error;
    let waitMs = waitsMs[attempt];
    try {
      const res = await fetchFn(url, { headers: HEADERS });
      if (res.ok) return await read(res);
      error = new Error(`${label} fetch failed (${res.status}): ${url}`);
      if (res.status !== 429 && res.status < 500) waitMs = undefined;
      const askedMs = Number(res.headers.get("retry-after")) * 1000;
      if (waitMs !== undefined && askedMs > waitMs) waitMs = Math.min(MAX_RETRY_AFTER_MS, askedMs);
    } catch (err) {
      error = new Error(`${label} fetch failed (${err.message}): ${url}`, { cause: err });
    }
    if (waitMs === undefined) throw error;
    console.warn(`${error.message}. Trying again in ${waitMs / 1000} s (${attempt + 1}/${waitsMs.length})`);
    await sleepFn(waitMs);
  }
}
