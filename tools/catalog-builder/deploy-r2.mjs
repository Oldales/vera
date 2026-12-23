// Uploads only changed R2 shard files to `vera-catalog-blobs`, minimizing R2 Class A writes.
// Uses direct Cloudflare R2 REST API with bounded concurrency when CLOUDFLARE_API_TOKEN and
// CLOUDFLARE_ACCOUNT_ID are set (~100x faster than spawning wrangler per file), falling back
// to `wrangler r2 object put` when running interactively with OAuth.
//
// Usage:
//   node tools/catalog-builder/deploy-r2.mjs --bucket=vera-catalog-blobs --dir=out/r2 --manifest=out/r2-manifest.json [--prev-manifest=cache/r2-manifest.json] [--concurrency=16] [--dry-run]

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// What to upload: shards that are new or changed, and "{}" over one the last full build had and this one hasn't (its
// titles all left the catalog; the Worker reads that as not found).
export function planR2Uploads({ nextManifest = {}, prevManifest = {}, dir = "", prefix = "" } = {}) {
  const uploads = [];
  for (const [rel, hash] of Object.entries(nextManifest)) {
    if (prefix && !rel.startsWith(prefix)) continue;
    if (prevManifest[rel] === hash) continue;
    if (dir && !existsSync(join(dir, rel))) continue;
    uploads.push({ rel, empty: false });
  }
  for (const rel of Object.keys(prevManifest)) {
    if (prefix && !rel.startsWith(prefix)) continue;
    if (Object.prototype.hasOwnProperty.call(nextManifest, rel)) continue;
    uploads.push({ rel, empty: true });
  }
  return uploads;
}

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

  const uploads = planR2Uploads({ nextManifest, prevManifest, dir: opts.dir, prefix: opts.prefix });
  const emptied = uploads.filter((u) => u.empty).length;
  const changed = uploads.length - emptied;

  console.log(`R2 shards: ${Object.keys(nextManifest).length} total, ${changed} changed, ${emptied} emptied`);
  if (!uploads.length) return;

  if (opts.dryRun) {
    for (const u of uploads) console.log(`[dry-run] put ${opts.bucket}/${u.rel}${u.empty ? " ({})" : ""}`);
    return;
  }

  const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
  const apiToken = (process.env.CLOUDFLARE_API_TOKEN || "").trim();

  if (accountId && apiToken) {
    let cursor = 0;
    let done = 0;
    const workers = Math.min(opts.concurrency, uploads.length);
    await Promise.all(Array.from({ length: workers }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= uploads.length) break;
        const u = uploads[idx];
        const body = u.empty ? Buffer.from("{}") : readFileSync(join(opts.dir, u.rel));
        await putViaRestApi(accountId, apiToken, opts.bucket, u.rel, body);
        done++;
        if (done % 250 === 0 || done === uploads.length) {
          console.log(`R2 REST uploaded ${done}/${uploads.length}`);
        }
      }
    }));
    return;
  }

  for (const u of uploads) {
    const localPath = join(opts.dir, u.rel);
    if (u.empty) {
      mkdirSync(dirname(localPath), { recursive: true });
      writeFileSync(localPath, "{}");
    }
    execFileSync("npx", [
      "wrangler@4.154.0", "r2", "object", "put", `${opts.bucket}/${u.rel}`,
      "--file", localPath,
      "--content-type", "application/json",
      "--remote",
    ], { stdio: "inherit" });
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
