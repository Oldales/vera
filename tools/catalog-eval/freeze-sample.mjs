// Freezes the Layer 3 evaluation sample: 2,000 titles of the published catalog, read through its public API
// (GET only, paced below the per-address limit, resumable). The strata follow the Layer 3 evaluation plan.
//
// Usage:
//   node tools/catalog-eval/freeze-sample.mjs --work=<scratch dir> [--out=tools/catalog-eval/data/sample.jsonl.gz]
//        [--size=2000] [--per-minute=60]
//
// The work folder keeps every answer, so a stopped run picks up where it was. A catalog version that changes
// while the sample is read is an error: the sample has to come from one published catalog.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENDPOINT = "https://vera-catalog.vera-sync.workers.dev";

// [stratum, how many titles it must contribute, the /v1/query parameters]
export const STRATA = Object.freeze([
  ["popular-movie", 260, { media: "movie", sort: "popular" }],
  ["popular-tv", 180, { media: "tv", sort: "popular" }],
  ["rated-movie", 140, { media: "movie", sort: "score" }],
  ["rated-tv", 110, { media: "tv", sort: "score" }],
  ["anime-popular", 110, { isAnime: "1", sort: "popular" }],
  ["anime-rated", 70, { isAnime: "1", sort: "score" }],
  ["obscure-movie", 110, { media: "movie", sort: "popular", dir: "asc" }],
  ["obscure-tv", 80, { media: "tv", sort: "popular", dir: "asc" }],
  ["gems", 90, { sort: "gem" }],
  ["kids", 80, { kidsSafe: "1", sort: "popular" }],
  ["short-movie", 60, { media: "movie", runtimeMax: "85", sort: "popular" }],
  ["lang-es", 45, { languages: "es", sort: "popular" }],
  ["lang-fr", 45, { languages: "fr", sort: "popular" }],
  ["lang-ko", 45, { languages: "ko", sort: "popular" }],
  ["lang-ja-live", 40, { languages: "ja", isAnime: "0", sort: "popular" }],
  ["lang-it", 25, { languages: "it", sort: "popular" }],
  ["lang-de", 25, { languages: "de", sort: "popular" }],
  ["lang-hi", 25, { languages: "hi", sort: "popular" }],
  // Near misses for the prompts: titles that share a theme but not the rest of what a prompt asks for.
  ...[
    "heist", "cozy", "folk-horror", "time-loop", "whodunit", "coming-of-age", "post-apocalyptic", "space-opera",
    "noir", "survival", "monster", "supernatural", "courtroom", "cyberpunk", "dark-comedy", "nature", "road-trip",
    "espionage", "martial-arts", "psychological", "slow-burn", "found-family", "sports", "period-piece",
  ].map((key) => [`theme-${key}`, 24, { subgenres: key, sort: "popular" }]),
]);

function parseArgs(argv) {
  const opts = { work: null, out: join(HERE, "data", "sample.jsonl.gz"), size: 2000, perMinute: 60 };
  for (const arg of argv) {
    const m = /^--([a-z-]+)=(.*)$/.exec(arg);
    if (!m) continue;
    if (m[1] === "work") opts.work = resolve(m[2]);
    else if (m[1] === "out") opts.out = resolve(m[2]);
    else if (m[1] === "size") opts.size = Math.max(1, Number(m[2]) || 2000);
    else if (m[1] === "per-minute") opts.perMinute = Math.max(1, Math.min(100, Number(m[2]) || 60));
  }
  if (!opts.work) throw new Error("Provide --work=<scratch dir>");
  return opts;
}

const sha = (s) => createHash("sha256").update(s).digest("hex");

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(opts.work, { recursive: true });
  const gap = Math.ceil(60000 / opts.perMinute);
  let last = 0;
  let requests = 0;
  const get = async (path) => {
    for (let attempt = 1; ; attempt++) {
      const wait = last + gap - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      requests++;
      const res = await fetch(ENDPOINT + path, { signal: AbortSignal.timeout(20000) }).catch((err) => ({ ok: false, status: 0, err }));
      if (res.ok) return res.json();
      if (res.status === 404) return null;
      if (attempt >= 5) throw new Error(`GET ${path} failed: ${res.status || res.err}`);
      await new Promise((r) => setTimeout(r, res.status === 429 ? 61000 : 2000 * attempt));
    }
  };

  const version = (await get("/v1/health")).catalogVersion;
  const listFile = join(opts.work, "lists.json");
  let lists = existsSync(listFile) ? JSON.parse(readFileSync(listFile, "utf8")) : { version, strata: {} };
  if (lists.version !== version) throw new Error(`The catalog changed (${lists.version} -> ${version}): start again in an empty work folder`);
  for (const [name, want, params] of STRATA) {
    if (lists.strata[name]) continue;
    const ids = [];
    // (three times the share, so titles already taken by an earlier stratum don't leave it short)
    for (let page = 1; ids.length < want * 3 && page <= 14; page++) {
      const body = await get(`/v1/query?${new URLSearchParams({ ...params, limit: "60", page: String(page) })}`);
      ids.push(...body.items.map((it) => it.catalogId));
      if (!body.more) break;
    }
    if (!ids.length) throw new Error(`The stratum ${name} lists nothing: is its filter one the Worker knows?`);
    lists.strata[name] = ids;
    writeFileSync(listFile, JSON.stringify(lists));
    console.log(`${name}: ${ids.length} listed`);
  }

  // Every stratum gives its share from an order that doesn't follow popularity (a hash of the ID), then the
  // strata top the sample up in turn until it is full.
  const chosen = new Map();
  const queues = STRATA.map(([name, want]) => ({
    name, want, ids: lists.strata[name].slice().sort((a, b) => (sha(`v1:${a}`) < sha(`v1:${b}`) ? -1 : 1)),
  }));
  for (const q of queues) {
    let taken = 0;
    while (q.ids.length && taken < q.want && chosen.size < opts.size) {
      const id = q.ids.shift();
      if (chosen.has(id)) continue;
      chosen.set(id, q.name);
      taken++;
    }
  }
  for (let moved = true; moved && chosen.size < opts.size;) {
    moved = false;
    for (const q of queues) {
      while (q.ids.length && chosen.has(q.ids[0])) q.ids.shift();
      if (!q.ids.length || chosen.size >= opts.size) continue;
      chosen.set(q.ids.shift(), q.name);
      moved = true;
    }
  }
  console.log(`${chosen.size} titles chosen`);

  const titlesFile = join(opts.work, "titles.jsonl");
  const have = new Map();
  if (existsSync(titlesFile)) {
    for (const line of readFileSync(titlesFile, "utf8").split("\n")) {
      if (line.trim()) { const t = JSON.parse(line); have.set(t.catalogId, t); }
    }
  }
  let missing = 0;
  for (const id of chosen.keys()) {
    if (have.has(id)) continue;
    const body = await get(`/v1/title/${encodeURIComponent(id)}`);
    if (!body) { missing++; continue; }
    have.set(id, body.title);
    appendFileSync(titlesFile, JSON.stringify(body.title) + "\n");
    if (have.size % 100 === 0) console.log(`${have.size}/${chosen.size}`);
  }
  if ((await get("/v1/health")).catalogVersion !== version) throw new Error("The catalog changed while the sample was read");

  const rows = [...chosen].filter(([id]) => have.has(id))
    .map(([id, stratum]) => ({ stratum, ...slim(have.get(id)) }))
    .sort((a, b) => (a.catalogId < b.catalogId ? -1 : 1));
  const text = rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, gzipSync(Buffer.from(text), { level: 9 }));
  const counts = {};
  for (const r of rows) counts[r.stratum] = (counts[r.stratum] || 0) + 1;
  writeFileSync(opts.out.replace(/\.jsonl\.gz$/, ".manifest.json"), JSON.stringify({
    catalogVersion: version,
    titles: rows.length,
    missing,
    sha256: sha(text),
    movies: rows.filter((r) => r.media === "movie").length,
    series: rows.filter((r) => r.media === "tv").length,
    anime: rows.filter((r) => r.isAnime).length,
    withoutOverview: rows.filter((r) => !r.overview).length,
    withoutTags: rows.filter((r) => !r.richTags.length).length,
    strata: counts,
  }, null, 2) + "\n");
  console.log(`wrote ${rows.length} titles (${requests} requests this run)`);
}

/** Leaves out what nothing here reads (picture paths, second copies) so the file can live in the repository. */
function slim(title) {
  const { posterPath, backdropPath, tags, creators, catalogId, type, decade, digitalDate, theatricalConfirmed, tvdbId, status, people, richTags, relations, ...rest } = title;
  return {
    ...rest,
    catalogId,
    poster: posterPath ? 1 : 0,
    richTags: richTags.map((t) => [t.tag, t.source, t.weight]),
    people: people.map((p) => [p.id, p.name, p.role, p.ord]),
    relations: relations.map((r) => [r.rel, r.id]),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
