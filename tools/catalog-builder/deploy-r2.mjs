// Uploads only changed R2 shard files to `vera-catalog-blobs`, minimizing R2 Class A writes.
// Uses direct Cloudflare R2 REST API with bounded concurrency when CLOUDFLARE_API_TOKEN and
// CLOUDFLARE_ACCOUNT_ID are set (~100x faster than spawning wrangler per file), falling back
// to `wrangler r2 object put` when running interactively with OAuth.
//
// Usage:
//   node tools/catalog-builder/deploy-r2.mjs --bucket=vera-catalog-blobs --dir=out/r2 --manifest=out/r2-manifest.json [--prev-manifest=cache/r2-manifest.json] [--concurrency=16] [--dry-run]

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

function parseArgs(argv) {
  const opts = { bucket: "vera-catalog-blobs", dir: "", manifest: "", prevManifest: "", prefix: "", concurrency: 6, dryRun: false };
  for (const arg of argv) {
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    const k = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
    const v = eq > 0 ? arg.slice(eq + 1) : "true";
    if (k === "bucket") opts.bucket = v;
    else if (k === "dir") opts.dir = resolve(v);
    else if (k === "manifest") opts.manifest = resolve(v);
    else if (k === "prev-manifest") opts.prevManifest = resolve(v);
    else if (k === "prefix") opts.prefix = v;
    else if (k === "concurrency") opts.concurrency = Math.max(1, Math.min(16, Number(v) || 6));
    else if (k === "dry-run") opts.dryRun = v !== "false";
  }
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let globalPauseUntil = 0;

async function putViaRestApi(accountId, token, bucket, rel, body) {
  const encodedKey = rel.split("/").map(encodeURIComponent).join("/");
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/objects/${encodedKey}`;
  for (let attempt = 0; attempt < 8; attempt++) {
    const wait = globalPauseUntil - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      const res = await fetch(url, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body,
      });
      if (res.ok) return;
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers.get("retry-after"));
        const backoffMs = Number.isFinite(ra) && ra > 0
          ? Math.min(310000, ra * 1000)
          : Math.min(60000, (res.status === 429 ? 15000 : 1000) * Math.pow(2, attempt));
        if (res.status === 429) {
          globalPauseUntil = Math.max(globalPauseUntil, Date.now() + backoffMs);
          console.error(`R2 REST 429 on ${rel}; pausing workers ${Math.round(backoffMs / 1000)}s (attempt ${attempt + 1}/8)`);
        }
        await sleep(backoffMs);
        continue;
      }
      const txt = await res.text().catch(() => "");
      throw new Error(`R2 REST PUT ${rel} failed (${res.status}): ${txt.slice(0, 200)}`);
    } catch (err) {
      if (attempt < 7) {
        await sleep(Math.min(30000, 1000 * Math.pow(2, attempt)));
        continue;
      }
      throw err;
    }
  }
  throw new Error(`R2 REST PUT ${rel} failed after retries`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.dir || !opts.manifest) {
    console.error("Usage: deploy-r2.mjs --bucket=<name> --dir=<r2Dir> --manifest=<manifest.json> [--prev-manifest=<prev.json>] [--prefix=franchises/] [--concurrency=6] [--dry-run]");
    process.exit(1);
  }

  const nextManifest = JSON.parse(readFileSync(opts.manifest, "utf8"));
  const prevManifest = opts.prevManifest && existsSync(opts.prevManifest)
    ? JSON.parse(readFileSync(opts.prevManifest, "utf8"))
    : {};

  const changed = Object.entries(nextManifest)
    .filter(([rel, hash]) => (!opts.prefix || rel.startsWith(opts.prefix)) && prevManifest[rel] !== hash)
    .map(([rel]) => rel)
    .filter((rel) => existsSync(join(opts.dir, rel)));

  console.log(`R2 shards: ${Object.keys(nextManifest).length} total, ${changed.length} changed`);
  if (!changed.length) return;

  if (opts.dryRun) {
    for (const rel of changed) console.log(`[dry-run] put ${opts.bucket}/${rel}`);
    return;
  }

  const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
  const apiToken = (process.env.CLOUDFLARE_API_TOKEN || "").trim();

  if (accountId && apiToken) {
    let cursor = 0;
    let done = 0;
    const workers = Math.min(opts.concurrency, changed.length);
    await Promise.all(Array.from({ length: workers }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= changed.length) break;
        const rel = changed[idx];
        const body = readFileSync(join(opts.dir, rel));
        await putViaRestApi(accountId, apiToken, opts.bucket, rel, body);
        done++;
        if (done % 250 === 0 || done === changed.length) {
          console.log(`R2 REST uploaded ${done}/${changed.length}`);
        }
      }
    }));
    return;
  }

  for (const rel of changed) {
    const localPath = join(opts.dir, rel);
    execFileSync("npx", [
      "wrangler@4.154.0", "r2", "object", "put", `${opts.bucket}/${rel}`,
      "--file", localPath,
      "--content-type", "application/json",
      "--remote",
    ], { stdio: "inherit" });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
