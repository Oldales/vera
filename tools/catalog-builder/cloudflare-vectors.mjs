// Cloudflare's REST API, only what the vector job needs: EmbeddingGemma 2 on Workers AI, Vectorize v2 indexes and R2 objects.

import { EMBED_MODEL, embedPayload, extractEmbeddings } from "../catalog-shared/vector.mjs";

const API = "https://api.cloudflare.com/client/v4/accounts";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Slow down on 429 and try again on 5xx and network errors; anything else is an answer, and is thrown. */
export function cloudflareClient({ accountId, token, fetchImpl = fetch, pause = sleep, attempts = 5 }) {
  if (!accountId || !token) throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are needed.");

  async function request(path, { method = "GET", body, type = "application/json", raw = false, missing = false } = {}) {
    let last = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt) await pause(Math.min(60000, 1000 * 2 ** (attempt - 1)));
      let res;
      try {
        res = await fetchImpl(`${API}/${encodeURIComponent(accountId)}/${path}`, {
          method,
          headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": type }) },
          body,
          signal: AbortSignal.timeout(120000),
        });
      } catch (err) {
        last = new Error(`${method} ${path}: ${err.message}`);
        continue;
      }
      if (missing && res.status === 404) return null;
      const text = await res.text();
      if (res.status === 429 || res.status >= 500) {
        last = new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
        const after = Number(res.headers.get("retry-after"));
        if (after > 0) await pause(Math.min(310000, after * 1000));
        else if (res.status === 429) await pause(90000);
        continue;
      }
      if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
      if (raw) return text;
      const json = JSON.parse(text);
      if (json.success === false) throw new Error(`${method} ${path}: ${JSON.stringify(json.errors).slice(0, 300)}`);
      return json.result;
    }
    throw last;
  }

  const json = (path, body) => request(path, { method: "POST", body: JSON.stringify(body) });

  return {
    async embed(texts) {
      const result = await json(`ai/run/${EMBED_MODEL}`, embedPayload(texts));
      const vectors = extractEmbeddings(result);
      if (!vectors) throw new Error(`POST ai/run/${EMBED_MODEL}: unexpected embedding response shape`);
      return vectors;
    },
    index(name) {
      const base = `vectorize/v2/indexes/${encodeURIComponent(name)}`;
      return {
        describe: () => request(`${base}/info`),
        upsert: (list) => request(`${base}/upsert`, {
          method: "POST", type: "application/x-ndjson", body: list.map((v) => JSON.stringify(v)).join("\n"),
        }),
        deleteByIds: (ids) => json(`${base}/delete_by_ids`, { ids }),
        getByIds: (ids) => json(`${base}/get_by_ids`, { ids }),
        query: (vector, options) => json(`${base}/query`, { vector, ...options }),
        async *listIds() {
          let cursor = "";
          do {
            const page = await request(`${base}/list?count=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
            yield (page.vectors || []).map((v) => v.id);
            cursor = page.isTruncated ? page.nextCursor : "";
          } while (cursor);
        },
      };
    },
    blobs(bucket) {
      const at = (key) => `r2/buckets/${encodeURIComponent(bucket)}/objects/${key.split("/").map(encodeURIComponent).join("/")}`;
      return {
        get: (key) => request(at(key), { raw: true, missing: true }),
        put: async (key, body) => { await request(at(key), { method: "PUT", body, raw: true }); },
      };
    },
  };
}
