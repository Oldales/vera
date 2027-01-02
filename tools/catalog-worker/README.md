# Vera Catalog (`vera-catalog`)

The catalog serves IMDb, TMDB, AniList, Fribb and TVmaze data from D1 and R2. Both the production and beta
Workers also use Workers AI and Vectorize. Their only D1 write is the daily count of Mood embeddings.

## Files

- `vera/proofs/CatalogNeighborSpec.lean` — Lean 4 proofs for Layer 2 neighbors: IDF Sørensen–Dice `featureSim`, bounded `neighborScore`, the `relationSim` floor (an explicit prequel/sequel/collection link always reaches `MIN_NEIGHBOR_SIM`), the `sim DESC, score DESC, pk ASC` order, fail-closed kids/`maxAge` filtering and monotone awards carry-forward.
- `vera/proofs/CatalogScoringSpec.lean` — Lean 4 formal proofs for 31-bit bitmasks, Bayesian calibration & shrinkage, composite multi-DB rating permutation invariance, Hidden Gem anti-popularity score, fail-closed Kids Safety + numeric `maxAge`, and AniList season rollup.
- `vera/proofs/CatalogStaticSpec.lean` — Lean 4 formal proofs for daily static catalog assets (`vera-catalog-static`): audience isolation (restricted/18+ never read static neighbors/franchises/browse), terminal `200 {}` misses, fail-open fallback, semantic completeness, and independent static/Worker cooldowns.
- `tools/catalog-shared/` — Pure JS taxonomy bitmasks, 1024-way shard hashing (`000`..`3ff`; `neighbors/` uses 4096 shards, `000`..`fff`, via `NEIGHBOR_SHARD_BITS`), and 1:1 Lean scoring math shared by builder and Worker.
- `tools/catalog-builder/` — Zero-dep Node 22 pipeline (`build.mjs`, `delta.mjs`, `deploy-r2.mjs`, `static-assets.mjs`, `sources/{imdb,anime,tvmaze,tmdb}.mjs`).
- `tools/catalog-worker/` — Cloudflare Worker (`wrangler.toml`), static-only asset Worker (`wrangler.static.toml`), schema, bindings and test doubles. Served directly by JS `vera/reco/catalog.js` (Desktop/TV/iOS/beta) and shared Kotlin `VeraCatalogClient.kt` (`/v1/neighbors`, `/v1/title/:id`, `/v1/franchise/:id`, with static-first routing to `vera-catalog-static`).
- `.github/workflows/catalog-sync.yml` — Weekly full rebuild + daily trending/new-releases patch-in-place sync.

## Local verification (no Cloudflare account required)

```bash
~/.elan/bin/lean vera/proofs/CatalogScoringSpec.lean
~/.elan/bin/lean vera/proofs/CatalogNeighborSpec.lean
~/.elan/bin/lean vera/proofs/CatalogStaticSpec.lean
node --test "tools/catalog-builder/test/*.test.mjs"
node --test "tools/catalog-worker/test/*.test.mjs"
node --test "tools/catalog-eval/test/*.test.mjs"
```

## Daily static catalog files (`vera-catalog-static`)

To keep default-audience catalog reads off the dynamic Worker (0 Worker invocations, 0 D1 reads, 0 R2 reads, globally edge-cached via Cloudflare Workers Static Assets), `tools/catalog-builder/static-assets.mjs` builds ~11,300 static JSON files from `catalog.sqlite` + R2 shards and deploys them to the separate static-only Worker `vera-catalog-static` (`tools/catalog-worker/wrangler.static.toml`, `https://vera-catalog-static.vera-sync.workers.dev`):

- `s/v1/t/<000..fff>.json` (4,096 shards, 12-bit `shardOf`) — full `/v1/title/:id` payloads keyed by both `catalogId` and `imdbId`, plus two optional fields on non-adult anime titles fed from side files in the R2 directory (`r2/anime-studios.json` and `r2/franchise-checked.json`, kept out of `r2-manifest.json` so `deploy-r2` skips them while `static-assets.mjs` reads them from `r2-blobs.tar.gz`): `mainStudios` (primary-first AniList studios for `VeraAboutClient`) and `franchiseChecked` (`true` on complete full builds with zero TVDB drops and zero unresolved/PARENT/crossover AniList relations so More Like This can skip live AniList on a static `frt` miss).
- `s/v1/ep/<000..3ff>.json` (1,024 shards, 10-bit) — TV `episodeCurve` blobs for `episodes=1`.
- `s/v1/nb/<000..fff>.json` (4,096 shards, 12-bit) — pre-hydrated default-audience (`is_adult = 0`) Layer 2 neighbors plus active Layer 3 semantic neighbors using slim neighbor rows (`formatStaticNeighborRow`, ~173 KB raw / ~40 KB gzipped avg at 54k titles).
- `s/v1/fr/<000..3ff>.json` & `s/v1/frt/<000..3ff>.json` (1,024 shards each, 10-bit) — pre-hydrated default-audience franchises and title/`tmdb_col:` lookup maps (if `frt` maps to a canonical id absent from a skewed cached `fr` shard, clients fail open to `vera-catalog`).
- `s/v1/browse/<media>-<sort>-p<1..3>.json` (48 files) — default unfiltered Browse presets (`all`/`movie`/`tv`/`anime` × `score`/`popular`/`newest`/`gem`, `limit=24`, default TV noise exclusion).
- `s/v1/browse/recent-<films|series|anime>.json` (3 files) — the last 180 days by popularity for Home's billboard, 60 titles each with descriptions. Same answer as `/v1/query` with `recentListParams` (`static-assets.mjs`), which the app asks (`recentParams` in `vera/reco/catalog.js`) when a file is missing or the viewer has 18+ on. A missing file backs off for 10 minutes on its own and never stops the other static files (`CatalogStaticSpec.lean`).
- `s/v1/ids.json` (1 file) — compact non-adult (`is_adult = 0`, 32-bit int capped, sorted by ascending `tmdb_id`) bidirectional `tmdbId ↔ imdbNum` lookup map (`{ "v": 1, "m": [...], "t": [...] }`, ~340 KB Brotli at 54k titles). Loaded once per 24h for the default audience only (`CatalogStaticSpec.staticIdMapAllowed`) — pre-warmed quietly after Android Home settles on unmetered connections (`CatalogStaticSpec.staticIdMapWarmAllowed`) and loaded lazily elsewhere — stored as sorted `Int32Array` / `IntArray` pairs (~864 KB RAM), and guarded by its own isolated 10-minute backoff so a 404 before deploy never trips the main static cooldown or hits `vera-catalog`. Lets C2 More Like This resolve TMDB recommendations without `/external_ids` and lets cold About, Videos, and More Like This skip TMDB `/find`.
- `s/v1/meta.json` and `_headers` (`Access-Control-Allow-Origin: *`, `Cache-Control: public, max-age=3600, s-maxage=86400`, `X-Content-Type-Options: nosniff`).

**Safety and fallback rules (`CatalogStaticSpec.lean`):**
- Restricted (`kidsSafe`, `maxAge`) and 18+ (`includeAdult=1`) requests for neighbors, franchises, and Browse never read static files — they always hit live D1 on `vera-catalog`.
- Every shard exists (empty buckets write `{}`), so HTTP `200 {}` with an absent key is a terminal miss with 0 Worker fallback calls; any non-200, network error, corrupt JSON, or active static cooldown fails open to `vera-catalog`.
- Static and Worker cooldowns are independent so a blip on either host never blocks the other.
- The daily schedule and the keys are in a private repo whose `catalog-sync.yml` and `catalog-vectors.yml` only call the ones here (`workflow_call`, on `main`), so a change to a step or to the builder goes live from `main` with the next run. In this repo the scheduled run is skipped (`VERA_CATALOG_SYNC` isn't set).
- `catalog-sync.yml` rebuilds and deploys `vera-catalog-static` daily after D1 updates (using `cache/r2-blobs.tar.gz` + `cache/semantic-neighbors.tar.gz` with `--require-r2`, skipping deploy if `r2-blobs.tar.gz` is absent so the previous good deploy stays live); `catalog-vectors.yml` verifies `/v1/health` `catalogVersion` still matches before refreshing it. Keeping static assets in `wrangler.static.toml` ensures code deploys to `vera-catalog` / `vera-catalog-beta` never overwrite static shards.

## D1 writes and Layer 2 enrichment

- Each hash entry in `snapshots/latest-hashes.json` is `{m, s, c}`: the meta hash, the score hash and the core hash (meta without `awards_mask`/`source_material`). A title whose only change is its awards or source material gets one column `UPDATE` (no tag, people or relation rows rewritten). Against Layer 1 entries without `c`, the builder compares the old meta hash with the meta hash recomputed using the previous row's awards and source material.
- Delta runs (`--prev-hashes`) budget 80,000 D1 rows written per run by default (`--max-d1-writes=<n>` or the `catalog-sync.yml` `max_d1_writes` dispatch input to raise it on Workers Paid when draining a large `pending_titles` queue). The account is on Workers Paid (50 million D1 rows written a month included); the default stays under D1 Free's 100,000 a day so a downgrade needs no change. The estimate follows `schema.sql` (`D1_ROW_COST` in `delta.mjs`). A column update is measured: the row plus each index its SET names and the row sits in, 9 to 14 rows since REV 173 added the two Highest Rated indexes (7 to 12 before; two drain chunks on 2026-12-11 matched that exactly); the budget charges 14, since after a partly applied run the record can't tell which partial indexes D1's row is in. Full writes stay worst case: a title upsert rewrites the row, its 19 index entries and the FTS5 document; replacing a title's tags, people and relations counts the rows removed (from the previous snapshot) as well as the rows inserted, each with its index entries (a measured full-run chunk wrote about half of that budget). Compare it with the `rows_written` Cloudflare reports for the run and adjust `D1_ROW_COST` if it ever comes out lower.
- A change to who may see a title (`is_adult`, `kids_safe`, `kids_blocked`, `unrated_kids_safe`, `age_rating`, compared with the row D1 holds) is always written, ahead of the budget: the Worker's adult, kids and `maxAge` filters read D1.
- Other titles over the budget are deferred. Their hash entry stays at what D1 holds (plus `c` when only enrichment changed), the snapshot `catalog.sqlite` keeps D1's row for them, and the record each should become waits in the snapshot's `pending_titles` table (pks also in `latest-hashes.json` `pending`). Every later run applies the queue first, daily runs included (as stored, since daily runs load no IMDb, AniList or Wikidata). `summary.json`'s `deltaStats` reports `deferred`, `pending`, `audienceChanges` and `carriedPending`, and the workflow warns when anything was deferred.
- Daily runs without a title's AniList record keep the AniList-derived `source_material` instead of letting TMDB keywords replace it (`manga` never becomes `book`).
- Golden Globe categories are matched as `part of` (P361) the Golden Globes as well as instances of it; Wikidata's Golden Globe coverage is still incomplete (32 of about 80 Best Motion Picture – Drama winners on 2026-12-11).

## Worker audience rules

- `maxAge` must be an integer from 0 to 21 (anything else is a 400); a negative or fractional stored `age_rating` counts as unrated, so only `unrated_kids_safe` titles pass. `kidsSafe=1` and `maxAge` also require `is_adult = 0` and `kids_blocked = 0` (overriding `includeAdult=1`).
- General queries (`/v1/query`, `/v1/neighbors`, `/v1/person`, `/v1/franchise`, `/v1/vibe`, `/v1/moods/search`, `/v1/for-you/search`) hide `is_adult = 1` by default unless `includeAdult=1` is passed (direct `/v1/title/:id` and `/v1/titles` ID lookups stay readable).
- Answers to requests with `maxAge`, `kidsSafe`, or `includeAdult=1` are never cached (`Cache-Control: no-store`, no isolate or edge cache), so a title blocked in D1 disappears on the next request.
- "Title not found" and "Franchise not found" may be kept by the app for 6 hours (`Cache-Control: public, max-age=21600`), so a title that isn't in the catalog isn't asked about on every visit. Never for a request with an age limit, and never for an error.
- A lookup by title ID or by name must not let SQLite use an index that starts with `media`: it then reads every film or show (17,000 to 36,000 rows) for a handful of titles. Which index it takes depends on the order they were made in, so a test on a fresh `schema.sql` can look fine. ID lookups that carry filters say `NOT INDEXED`, and the same-name lookup writes `+media = ?`.
- An R2 neighbor or franchise shard that fails to read or parse is a 500 with `no-store`, never an empty list that gets cached.
- `/v1/franchise/:id` salts its cache key with the 60s-cached `meta.catalog_version` (`f:<version>`) so fresh catalog syncs bypass stale edge/isolate responses automatically without waiting for `s-maxage`.

## First-time Cloudflare deploy (when ready to go live)

1. Enable **Cloudflare Workers Paid ($5/mo)** (required for the initial 50k-title D1 seed > 100k writes/day and optional Layer 3 Vectorize).
2. Create the D1 database and R2 bucket:
   ```bash
   npx wrangler@4.154.0 d1 create vera-catalog
   npx wrangler@4.154.0 r2 bucket create vera-catalog-blobs
   ```
3. Paste the returned `database_id` into `tools/catalog-worker/wrangler.toml`.
4. Deploy the schema & Worker:
   ```bash
   npx wrangler@4.154.0 d1 execute vera-catalog --file=tools/catalog-worker/schema.sql --remote
   npx wrangler@4.154.0 deploy --config tools/catalog-worker/wrangler.toml
   ```
   *(Optional: bind a custom route on a proxied Cloudflare zone in `wrangler.toml` to activate edge `caches.default`; on `*.workers.dev`, isolate-local LRU caching still serves `/v1/meta` and hot presets.)*
5. Add GitHub repo secrets: `TMDB_API_KEY`, `TVDB_API_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, then trigger **Sync Vera Catalog Index** (`workflow_dispatch`, `mode=full`, optionally `max_hydrate=15000` per run for resumable initial backfill).

## Vector search

Production apps use `https://vera-catalog.vera-sync.workers.dev`; Android beta uses
`https://vera-catalog-beta.vera-sync.workers.dev` (origin-gated via `BETA_ONLY=1` for pre-release testing).
Both share the catalog D1 database, R2 bucket (`vera-catalog-blobs`), Workers AI (`AI`), and both 768-dim
Vectorize slots (`vera-titles-g2-a` / `vera-titles-g2-b`). Keep all limiters and the daily cap active:
ten Mood searches per minute per IP (`MOOD_LIMIT`), fifteen For You taste-centroid searches per minute per
IP (`FOR_YOU_LIMIT`, fail-closed), and up to 2,000 Mood embeddings per UTC day in total (`VECTOR_DAILY_CAP`).
Keep text and title IDs out of logs, URLs and persistent caches.

1. Use Node 22/24 with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` available. The builder
   needs Workers AI read, Vectorize edit and R2 edit. On a fresh account,
   `node tools/catalog-builder/vectors.mjs provision` prints the setup commands. Check that
   both 768-dimensional cosine indexes (`@cf/google/embeddinggemma-2`) have media, anime, year, lang and runtime indexed
   before uploading titles. Apply the additive `vector_spend` and `vector_ip_spend` tables from `schema.sql` before deploying the Worker (and set an optional `VECTOR_IP_SALT` Wrangler secret to key the daily per-IP budget hash).
2. Automated delta publishing runs via `.github/workflows/catalog-vectors.yml` whenever
   `Sync Vera Catalog Index` completes on `main` (controlled by the `VERA_VECTORS=1` repo variable; skips
   no-op runs when `catalogVersion` already matches `vectors.generation`, and rebuilds semantic neighbor
   shards on weekly `full-*` runs or whenever `neighbors.generation` is missing/older than 7 days). For a manual run, restore `cache/catalog.sqlite.gz` and, if present,
   `cache/vectors.sqlite.gz` from `vera-catalog-blobs` to an ignored scratch directory, unpack both files,
   set `LIVE_VERSION` from `/v1/health` and `WORK` to the scratch directory, and run one publisher at a time:

```sh
node tools/catalog-builder/vectors.mjs plan --db="$WORK/catalog.sqlite" --store="$WORK/vectors.sqlite" --expect-version="$LIVE_VERSION"
node tools/catalog-builder/vectors.mjs embed --db="$WORK/catalog.sqlite" --store="$WORK/vectors.sqlite" --expect-version="$LIVE_VERSION" --max-cost=0.50
node tools/catalog-builder/vectors.mjs publish --db="$WORK/catalog.sqlite" --store="$WORK/vectors.sqlite" --expect-version="$LIVE_VERSION" --out="$WORK/out" --neighbors
node tools/catalog-builder/vectors.mjs status
npx wrangler@4.154.0 deploy --config tools/catalog-worker/wrangler.toml
npx wrangler@4.154.0 deploy --config tools/catalog-worker/wrangler.toml --env beta
```

3. Save the closed, gzipped vector store back to its R2 cache key (`cache/vectors.sqlite.gz`). The publisher writes the
   idle slot, reads back every pending vector and its metadata, checks filtered self-matches and
   verifies a sample of the changed neighbor shards. R2 keeps the shard inventory separately.
   Retry failed builds with the same store. Never substitute local model vectors for Workers AI.
   To pause automated vector publishing, set repository variable `VERA_VECTORS` to `0` (or delete it); manual
   `workflow_dispatch` with `command=rollback` remains allowed while paused so an incident rollback is never blocked.
4. Check `vectors.moods`, `vectors.neighbors`, `vectors.forYou` and `vectors.generation` on `/v1/health`.
   The legacy `vectorize` field describes `/v1/vibe` only. Check a hybrid Mood response,
   both lists on `/v1/neighbors/movie:155?semantic=1`, and a multi-cluster `POST /v1/for-you/search`
   (`$0` Workers AI cost — reads vectors via batched `getByIds`, builds up to 3 Rocchio-repelled centroids,
   queries Vectorize, hydrates live D1 rows, logs no title IDs). The
   [full replay](../catalog-eval/README.md) uses public prompts and consumes embedding quota.
   Live production baseline (`vera-catalog.vera-sync.workers.dev`, `2026-12-13`, `full-2026-12-12T10-46-21-030Z`,
   53,881 vectors): `/v1/moods/search` 5/5 `hybrid` median `595 ms` (`366–1042 ms`, first isolate cold),
   `/v1/neighbors/:id?semantic=1` 3/3 median `208 ms` (`185–213 ms`, 18+18 lists, `$0` AI),
   `/v1/for-you/search` 3/3 median `371 ms` (`328–594 ms`, 2–3 clusters, 0 seed/negative leaks, `$0` AI),
   and exact `+5` `vector_spend` D1 increment (`117 -> 122`). At the `VECTOR_DAILY_CAP = 2,000` ceiling
   (`@cf/google/embeddinggemma-2` at `$0.0017 / 1M` input tokens), Workers AI spend is `~$0.00009/day`
   (`~$0.003/mo` typical, `~$0.008/mo` worst-case 240-char prompts). Cloudflare Vectorize bills
   `(queried + stored vectors) × dimensions` above the included `50M` dimensions/month on Workers Paid:
   at the 2,000/day Mood cap (`60k × 768 = 46.08M` queried dims) plus `53,881` stored vectors (`41.38M` dims),
   total usage is `~87.5M` dims/month (`~$0.37/mo` query overage + `~$0.04/mo` storage across two slots).
   Note that `VECTOR_DAILY_CAP` governs Mood embeddings only; `POST /v1/for-you/search` uses `$0` Workers AI
   and up to 3 Vectorize queries per call, bounded per-IP by `FOR_YOU_LIMIT` (`15 req/min/IP`).
5. To disable a feature, set `VECTOR_MOODS`, `VECTOR_FOR_YOU` or `SEMANTIC_NEIGHBORS` to `"0"` under
   `[vars]` (or `[env.beta.vars]`), redeploy and verify health. Allow cached results to expire.
   For an index rollback, **first** set `VERA_VECTORS=0` (so a scheduled sync cannot publish over the rollback),
   **then** dispatch `catalog-vectors.yml` with `command=rollback` (or run `node tools/catalog-builder/vectors.mjs rollback`).
   If `status` shows a previous generation for the same model and template, `rollback` restores it without rebuilding.
   Rolling back across a model or template change is refused by `rollback` so the Worker
   doesn't lose its index: redeploy the matching Worker revision first and run `rollback` from that
   revision (or use the switches). No D1 rebuild is needed.

## Downgrading back to Cloudflare Free ($0/mo)

1. Disable vector features (`"0"`) and set `VERA_VECTORS=0`. Remove the AI and Vectorize bindings and redeploy both prod and beta Workers before retiring both indexes. Keep the cached store for recovery.
2. Keep D1 under Free's 500 MB/DB cap (~90 MB for 50k titles). Weekly delta runs are capped at 80k rows written (`--max-d1-writes`), under Free's 100k writes/day, and R2 shards stay $0/mo under R2's 10 GB / 1M Class A writes free tier.
