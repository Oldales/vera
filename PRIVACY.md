# Privacy Policy

Vera is an open-source (GPL-3.0) Stremio client. It bundles no media content and no stream scrapers. This document describes what data Vera stores locally, what it sends with Cloud Sync (on by default) and with optional features, and how to run completely local-only or self-hosted.

## 1. Local-Only Mode (No Sync Server)

You can use Vera without sending any data to a Vera sync server:

- Open **Settings → Privacy & sync** and turn off **Cloud sync** (or set **Sync server** to `off`).
- When Cloud sync is disabled, Vera stores your profiles, preferences, watch stats, and API keys only on your device and communicates only with Stremio (`api.strem.io` / `vera-web-cxg.pages.dev`) and the addons or metadata providers you configure yourself.

## 2. Cloud Sync (`vera-sync-public` or Self-Hosted)

Cloud Sync is on by default once you're signed in to Stremio; you can turn it off at any time (section 1). While it's on, Vera talks to your configured sync server (either the public community instance `vera-sync-public` or your own self-hosted Cloudflare Worker).

### How your account is verified

- Each `/sync` and `/share` request sends your Stremio session token in the `Authorization` header so the sync server can verify your account identity live via `POST https://api.strem.io/api/getUser`.
- The sync server **never stores** your Stremio session token in its database or cache.
- Because the sync server receives your Stremio session token in transit, **only configure a custom sync server URL that you run yourself or completely trust.**

### Exact data stored per Stremio account

- **Viewer profiles & ownership:** profile names, colors, avatars, kids/age limits, parental PIN hash (optional), library ownership (`libraryOwners`), hidden titles (`hidden:<profile>`), kids allowlist (`kidsAllow`), Continue Watching dismissals (`cwDismissed:<profile>`), Home layouts (`homeLayout:<profile>`), library categories (`libraryCategories:<profile>`), and per-profile progress (`progress:<profile>`).
- **Non-secret shared settings:** UI, Home, playback, and skipping preferences (`settings`).
- **Recommendations & stats:** custom moods (`veraMoods:<profile>`), For You caches (`forYou:<profile>`), watch-history marks (`watchMarks:<profile>_<device>`), per-device watch stats (`statsShare:<profile>_<device>`), and recommendation signals (`forYouSignals:<profile>_<device>`).
- **Activity timestamp:** a throttled `account_activity.last_seen` timestamp (updated at most once every 24 hours on sync reads or writes) used solely for idle-account cleanup.

### API keys (`tmdbKey`, `mdblistKey`, `tvdbKey`, `veraOpenRouterKey`)

- **API keys stay local to your device by default.** Vera skips syncing API keys until you explicitly turn on **Encrypted API-key sync** (on the phone: Settings → AI & API keys → Encrypted API-key sync).
- When Encrypted API-key sync is enabled, API keys are encrypted client-side with AES-GCM using a 256-bit recovery key stored only on your devices. The sync server never receives the recovery key.
- `vera-sync-public` enforces `REQUIRE_ENCRYPTED_KEYS = "true"` and rejects any unencrypted API key upload.

## 3. Share Your Setup (`/share`)

When you use **Share your setup**:

- The sync server stores your shared addon list (`transportUrl` and manifest), optional Home layout, and optional non-secret settings (`share_offers`), one-time 6-character codes (`share_codes`, valid 15 minutes), and active or pending-cleanup link records (`share_links`) so addons can be removed if you stop sharing.
- **Important warning about addon URLs:** Stremio addon URLs often contain embedded debrid tokens or personal configuration keys inside the URL itself. Only share your setup with people you trust, or self-host your own sync server.
- `vera-sync-public` sets `ALLOW_SHARE_CREDENTIALS = "false"`, disabling separate API-key credential sharing while keeping addon-only setup sharing available.

## 4. Problem Logs (`/log`)

- Remote problem logging is **off by default** in Vera (`veraProblemLog = false`).
- `vera-sync-public` disables remote problem logging (`ENABLE_REMOTE_LOG = "false"`) and responds with a terminal HTTP `403`, causing clients to drop any queued log uploads instead of retrying.
- If you self-host `tools/profile-sync` and explicitly set `ENABLE_REMOTE_LOG = "true"` and enable problem logging in Settings, redacted diagnostic entries are retained for 30 days and pruned automatically by the hourly cron.

## 5. Retention & Idle-Account Cleanup

- **Sync data:** an hourly cron checks `account_activity.last_seen` and prunes stored `entries` for accounts with no sync activity for **120 days** (configurable between 90 and 180 days on self-hosted instances). Pending `share_links` cleanup records are preserved until member devices complete addon removal.
- **Unused Share offers & expired codes:** pruned automatically by the hourly cron.
- **Problem logs (when enabled on self-hosted servers):** pruned after 30 days.

## 6. Third-Party Services & Optional Features

Depending on your configuration, Vera connects directly from your device to:

- **Stremio** (`api.strem.io`, `vera-web-cxg.pages.dev`) for authentication, library, and addons.
- **Your installed Stremio addons** for catalogs, metadata, and streams.
- **Optional metadata/AI providers you configure** (TMDB, TVDB, MDBList, OpenRouter, AniSkip, TheIntroDB) using your own API keys.
- **Vera Catalog** (optional, controlled by the *Similar story & taste* toggles in Settings) for semantic catalog search and recommendations.

## 7. Self-Hosting Your Own Sync Server

The entire sync Worker is open source in [`tools/profile-sync/`](tools/profile-sync/README.md) and runs on Cloudflare Workers + D1's free tier. Follow the instructions in `tools/profile-sync/README.md` to deploy your own instance and point Vera to it under **Settings → Privacy & sync → Sync server**.
