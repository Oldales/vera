# Vera Sync Service (`vera-sync`, Cloudflare Worker + D1)

Cloudflare Worker + D1 service backing Vera's multi-device sync (`/sync`), Share your setup (`/share`), Delete my data (`/delete`), and optional redacted problem logs (`/log`). Derived from dx.bi's profile-sync Worker (originally Nathflix, GPL-3.0).

> **Important:** `tools/profile-sync/worker.js`, `tools/profile-sync/schema.sql`, and `tools/profile-sync/migrations/0001_initial.sql` are **generated artifacts** synced from `vera/sync/*` (`worker/*`, `pack.js`, `store.sql`, `quota.sql`, `share.sql`, `logs.sql`, `diary.sql`, `log-redact.js`, `vera/core/credentials.js`). Always edit the source modules under `vera/sync/` and run `node vera/sync-modules.mjs` — never edit the generated files directly.

## What It Stores (Per Stremio Account)

Vera syncs for any signed-in Stremio account when Cloud Sync is enabled (including accounts with a single profile).

- **Profiles & settings (`/sync`):** viewer profiles (names, colors, kids ages), parental PIN hash, library ownership, hidden titles, Continue Watching removals, Home layouts, shared settings (client skips syncing API keys until client-side AES-GCM vault encryption is enabled), custom moods (`veraMoods:<viewer>`), For You caches (`forYou:<viewer>`), per-device watch stats (`statsShare:<viewer>_<device>`), recommendation signals (`forYouSignals:<viewer>_<device>`), and a throttled `account_activity.last_seen` timestamp for idle-account cleanup.
- **Share your setup (`/share`):** Weekly-salted PBKDF2 lookup IDs (`share_codes`, so the raw 8-character pairing code never reaches the server; uses Vaudenay commit-then-reveal `owner_commit` + safe hostname previews), opaque client-encrypted AES-GCM setup envelopes (`share_envelopes`, deleted immediately on delivery or after 14 days, quota-enforced via SQLite triggers), and link records (`share_links`, storing immutable scope flags and 64-char SHA-256 hashes of borrowed addon URLs for all v2 links). API-key sharing is permanently disabled; API keys travel only via Encrypted API-key sync (`/sync`). Migration `0005_share_v2.sql` marks any active legacy v1 `share_links` as `stopped` so members' devices can cleanly remove legacy borrowed addons on next sync (and cron purges any uncollected legacy raw-URL rows after 14 days) while immediately purging plaintext v1 offers and API-key tables; re-pair using encrypted Share v2. Note that once an addon URL is installed on a recipient's Stremio account, removal is best-effort; only approve people you trust, or self-host your own sync server.
- **Problem log (`/log`, off for a self-hosted Worker unless you turn it on, on for `vera-sync-public`):** when `ENABLE_REMOTE_LOG = "true"`, and only from people who switched on *Send problem logs to Vera*, stores code-validated automatic failure logs, hourly operation timings, Android crash logs, and user-submitted redacted reports (30-day daily cron retention). When disabled (`ENABLE_REMOTE_LOG = "false"`), `/log` returns a terminal HTTP `403`.
- **Never stored:** Stremio session tokens (verified live on every request via `POST https://api.strem.io/api/getUser` with no isolate-local token cache), video stream links, or vault recovery keys.

Workers Free allows 10 ms of processing time per request, and most of a sync's goes to calls out of the Worker, not to its own code. A read is one call to D1 and an upload two: the account is read (with the `last_seen` note, once a week), and saved.

### What the apps and the service agree on (`"api":3`)

Every `/sync` answer says `"api":3` and `"log"` (whether it keeps problem logs). An app that has heard it:

- **sends the session first in the body** (`{"auth":"<key>",…}` as `text/plain`), so a browser doesn't ask for permission with a request of its own first. The `Authorization` header keeps working; on a `401` the app goes back to it.
- **packs big values** (`forYou`, `forYouSignals`, `statsShare`, `watchMarks`, `progress`, `cwDismissed`) as `{"$z": <base64 of the deflated JSON>}` (`vera/sync/pack.js`). They are stored as they come. An app that sends `"pack":1` gets them that way; any other gets the value itself.
- **sends `"share":1`** and gets `{"owner":…,"member":…}`: whether the account shares its setup, and whether it has one from someone. With neither it asks nothing of `/share`.

How often an app asks and how long a change waits is `vera/sync/pace.js`, proved with the rules above in `vera/proofs/SyncPaceSpec.lean`.

**Keep client requests CORS-simple and telemetry out of D1:** Pass any new client metadata (such as an optional platform or version field) inside the `text/plain` JSON body so browsers send a single CORS-simple request without an `OPTIONS` preflight. Never add custom request headers (such as `X-Vera-Version`) or switch `api: 3` requests to `application/json`, which doubles Worker requests on web and WebViews. If aggregate version or platform counts are ever added, write unkeyed buckets (no account ID) to Cloudflare Workers Analytics Engine rather than storing them in D1 or reading them from custom headers.

> **Rolling back:** once apps have stored packed values, don't put a Worker from before `api` 3 back: it would hand packed values to apps that can't read them. After `0005_share_v2.sql` a Worker with the first Share your setup can't come back either: that migration drops `share_offers`, which such a Worker reads in every sync that sends `"share":1`, so those would get a `503`. Migration `0006_drop_entries_since.sql` only drops an index, and either Worker runs with or without it. After `0007_size_once.sql` an older Worker still checks an account's size before it writes, but no longer against a save that arrives at the same moment. To put a Worker from before `0009_one_row_an_account.sql` back, first run `npx wrangler d1 execute DB --remote --file rollback/0009_rows_again.sql`, then put the Worker back: sync answers "try again" in between. It makes every entry a row again, at two written rows each, so on the free plan it no longer fits in one day from about 1,500 accounts. A Worker from before `0010_diary_packed.sql` runs as it is; once the diary is in use, run `rollback/0010_diary_before.sql` after putting such a Worker back, because its *Delete my data* doesn't know the diary's tables (the devices keep their diary and send it again later).

### How an account is stored, and what it costs

Everything an account syncs is **one row** of `sync_accounts` (`vera/sync/worker/store.js`, `vera/sync/store.sql`, proved in `vera/proofs/SyncStoreSpec.lean`): `keys` has each entry's name, times and size, `vals` the values' JSON, one a line. D1 counts rows, not bytes, so a save costs one written row however many things changed. The Worker reads the row, works out what it becomes, and saves it only while `rev` is still the one it read; otherwise it starts again. Every check (times, size, encrypted keys) is therefore made on exactly what is stored. A device that is up to date is answered without its values being read.

Before migration `0009_one_row_an_account.sql` each entry was a row of `entries`. The migration makes them into the new rows for every account at once. A Worker works with one of the two only: until the other half of `npm run deploy` is done, sync, problem logs and *Delete my data* answer `503` and the apps try again later, so no Worker ever takes an account for an empty one. That is what the empty `entries` table that stays is for: a Worker from before fails on it.

An account holds 1 MB in 500 entries at most. A save applies what it was sent, prunes stale per-device entries for any `(kind, viewer)` in it (`forYouSignals:*` expired `>65d` or past 10 active-first devices; `'null'` tombstones `>90d` for `statsShare:*` and `watchMarks:*`, never deleting live watch stats or marks), and only when the result doesn't fit goes item by item to say which are refused (`vera/proofs/SyncQuotaSpec.lean`, `vera/proofs/SyncPruneSpec.lean`).

Workers and D1 on the free plan allow 100,000 requests, 100,000 written rows and 5 million read rows a day, over all users. In a simulated day (real app code, D1's own row counts), with the pace of `vera/sync/pace.js`:

| A viewer's day | Requests | Rows written | Rows read | Written before 0009 |
| --- | --- | --- | --- | --- |
| One device, open all day, nothing watched | 1.0 | 0.4 | 1 | 2.0 |
| One device, a film | 1.2 | 1.4 | 2 | 8.0 |
| One device, three episodes | 3.2 | 3.4 | 6 | 18.0 |
| One device, closed and opened four times, two episodes | 6.0 | 2.4 | 8 | - |
| Two devices, a film on one, the other opened | 9.6 | 5.0 | 14 | 14.2 |
| Two devices, an episode on each | 8.0 | 6.2 | 14 | 19.4 |

So requests are what runs out first: about 20,000 to 27,000 people a day while most have one device, 10,000 if everybody used two. Apps from before the quieter sync ask 100 times a day and more, which is about 1,000 people. A database on the free plan holds 500 MB. Don't add anything that writes a second row a save.

**The watch diary** (`/diary`, `vera/sync/worker/diary.js`; the apps fill it from the version after 2.38.634, and no page reads it yet). Its tables are there since `0010_diary_packed.sql`, which took the empty ones of `0003_diary.sql` away. A row for each line would have cost 240 written rows for one film, so the lines are packed (`vera/sync/diary.sql`, proved in `vera/proofs/DiaryStoreSpec.lean`): one row of `diary_heads` has the account's few lines that changed last, and up to 32 of `diary_parts` have the rest. A save writes the first row, and one of the others only when the first gets long. *Delete all* or merging two profiles writes one row too: the parts follow when they are next opened, or in the hourly job. The lines go along in the `/sync` a device sends anyway. An account holds 16,000 lines at most. The API is in `vera/stats/contract.js`.

- **Rows:** 1.0 to 1.2 more for a sync that brings lines, counted by D1. A sync without lines reads one row more and writes none.
- **Processing time:** what costs it is unpacking and packing, so a request opens 32 KB of packed lines at most, or one part that is bigger than that (a pull too, for a device that cannot unpack: it asks again for the rest). An upload answers `later` for lines in the others, and the app sends those again. Measured on a PC, without the database: 1.3 ms for a sync with a film's line, 4 to 6 ms with 20 new ones, 8 to 10 ms for 200 lines of an import (in a full diary up to 16 ms, once per import).
- **A sync never fails for its diary.** The entries are saved first. When something goes wrong after that, or the tables aren't there, the answer has no `diary` and the app keeps the lines.
- **Clean-up:** the diary of an account that nobody used goes in the same batch as its entries (`SyncPruneSpec.lean`, `diary_goes_with_the_entries`), and *Delete my data* takes it too.

**What problem logs cost** (`vera/proofs/ProblemLogSpec.lean`). They're off by default, and a device with them off asks nothing of `/log`. On the public server they may not take what 20,000 people a day need:

- **Rows:** `LOG_DAILY_ROWS`, 15,000 of the 100,000. Sync writes about 28,000 to 68,000 for 20,000 people with one device each.
- **Requests:** 750 a day at most that store something. Once the day is full, the answer says `"full":true` and an app keeps that kind of entry (crashes, failures, timings) for the next day, so a device with logs on costs one request a kind and day, three at most. If one person in twenty had them on, that's 2,000 to 3,000 of the 100,000. The account is checked once a login, not at every start.
- **Apps from before this** (up to 2.38.634) don't know `full`. They drop what's refused, crashes too, so they don't try it again, but they ask again with each new failure, every 10 minutes at most, and check the account at every start.
- If requests ever get short, set `ENABLE_REMOTE_LOG` to `"false"`: `"log":false` in the next sync answer stops every app from asking.

`POST /delete` with `{"confirm":"delete"}` deletes all of this for the signed-in account in one transaction (`vera/sync/worker/erase.js`, proved in `vera/proofs/DeleteDataSpec.lean`). A Stremio profile of the account (`parent_id` set) gets a 403: only the account itself can delete. It keeps link records whose addons are still in a member's Stremio account (without the deleted account's name and email, and with hashed addon URLs only), rate-limit counters, and a two-minute addon lock. D1's own restore points (Time Travel, 7 or 30 days) still hold deleted rows until they expire. A table added with an `account` column must be listed in `ERASE_OWN`: `vera/test/sync/delete-data.test.mjs` fails until it is. Redeploy the Worker to get it: on an older one the app says the server needs an update and deletes nothing.

## Configuration Variables (`wrangler.toml`)

| Variable | Self-host default (`[vars]`) | Public hardened (`[env.public.vars]`) | Behavior |
| --- | --- | --- | --- |
| `REQUIRE_ENCRYPTED_KEYS` | `"false"` | `"true"` | Rejects unencrypted API keys (`tmdbKey`, `mdblistKey`, `tvdbKey`, `veraOpenRouterKey`) inside `settings` with HTTP `403`. |
| `ENABLE_REMOTE_LOG` | `"false"` | `"true"` | When not `"true"`, rejects `/log` with terminal HTTP `403` so clients drop queued uploads instead of retrying. |
| `LOG_DAILY_ROWS` | `250000` (default) | `"15000"` | The database rows problem logs may write a day, all accounts together (an entry counts as 20, so 750 entries; with its removal 30 days later it's nearer 24); one account gets a quarter at most. It can only lower the default. See *What problem logs cost* below. |
| `IDLE_ACCOUNT_DAYS` | `120` (default) | `120` (default) | Daily cron (`03:00Z` on the hourly trigger) deletes what is synced of accounts without a sync for 90–180 days (default 120, and up to a week more, since `account_activity.last_seen` is noted once a week), while preserving pending `share_links` cleanup records. A device back after that gets `reset: true` and uploads its own copy again. |

Both `IP_LIMIT` and `ACCOUNT_LIMIT` rate-limit bindings are required; the Worker returns HTTP `503` if either binding is missing.

## Self-Hosting / Deploying to Cloudflare

### 1. First-time setup

```sh
cd tools/profile-sync
npx wrangler d1 create vera-sync
```

Paste the printed `database_id` into `tools/profile-sync/wrangler.toml` (under `[[d1_databases]]`), then apply D1 migrations and deploy:

```sh
npm run deploy
```

`npm run deploy` runs `wrangler d1 migrations apply DB --remote && wrangler deploy` so the D1 schema, quota triggers, and `account_activity` table are initialized before the Worker starts handling traffic.

In Vera, open **Settings → Privacy & sync → Sync server**, enter `https://<your-worker>.<your-subdomain>.workers.dev/sync`, confirm the warning, and save.

### 2. Hardened Public Deployment (`vera-sync-public`)

Host `vera-sync-public` on a **separate Cloudflare account** from any personal sync Worker (Cloudflare D1 limits are account-wide). Create `vera-sync-public` D1, set its `database_id` under `[[env.public.d1_databases]]`, and run:

```sh
npm run deploy:public
```

After deploying, verify live against the deployed URL that:
1. `POST /sync` answers with `"log":true`, and `POST /log` without a session returns HTTP `401`.
2. `POST /sync` with plaintext `tmdbKey` inside `settings` returns HTTP `403` (`encryptedKeysRequired`).
3. `POST /share` with `op: "offerKeys"` returns HTTP `410` (`shareCredentialsRemoved`), while E2EE pairing (`code` -> `peek` -> `claim` -> `reveal` -> `approve`) succeeds.

## Testing Locally

```sh
node tools/profile-sync/test.mjs
node --test vera/test/sync/*.test.mjs
```
