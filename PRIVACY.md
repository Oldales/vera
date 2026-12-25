# Privacy Policy

Vera is an open-source (GPL-3.0) Stremio client. It bundles no media content and no stream scrapers. This document describes what data Vera stores locally, what it sends with Cloud Sync (on by default) and with optional features, and how to run completely local-only or self-hosted.

## 1. Local-Only Mode (No Sync Server)

You can use Vera without sending any data to a Vera sync server:

- Open **Settings → Privacy & sync** and turn off **Cloud sync** (or set **Sync server** to `off`).
- When Cloud sync is disabled, Vera stores your profiles, preferences, watch stats, and API keys only on your device and does not send them to a Vera sync server. Vera still communicates with Stremio (`api.strem.io` / `vera-web-cxg.pages.dev`), your installed addons, and the default-on catalog, metadata, skip-segment, and update services listed in Section 6.

## 2. Cloud Sync (`vera-sync-public` or Self-Hosted)

Cloud Sync is on by default once you're signed in to Stremio; you can turn it off at any time (section 1). While it's on, Vera talks to your configured sync server (either the public community instance `vera-sync-public` or your own self-hosted Cloudflare Worker).

### How your account is verified

- Each `/sync`, `/share`, `/delete`, and (when enabled on self-hosted servers) `/log` request sends your Stremio session token, over HTTPS, in the `Authorization` header or at the start of the request's body (never in the address), so the sync server can verify your account identity live via `POST https://api.strem.io/api/getUser`.
- The sync server **never stores** your Stremio session token in its database or cache.
- Because the sync server receives your Stremio session token in transit, **only configure a custom sync server URL that you run yourself or completely trust.**

### Exact data stored per Stremio account

- **Viewer profiles & ownership:** profile names, colors, avatars, kids/age limits, salted PBKDF2 parental PIN hash (optional), library ownership (`libraryOwners`), hidden titles (`hidden:<profile>`), stats-hidden titles (`statsHidden:<profile>`), kids allowlist (`kidsAllow`), Continue Watching dismissals (`cwDismissed:<profile>`), Home layouts (`homeLayout:<profile>`), library categories (`libraryCategories:<profile>`), and per-profile progress (`progress:<profile>`).
- **Non-secret shared settings:** UI, Home, playback, and skipping preferences (`settings`).
- **Recommendations & stats:** custom moods (`veraMoods:<profile>`), For You caches (`forYou:<profile>`), watch-history marks (`watchMarks:<profile>_<device>`), per-device watch stats (`statsShare:<profile>_<device>`), and recommendation signals (`forYouSignals:<profile>_<device>`).
- **Compressed, not encrypted:** the larger of these (For You, signals, watch stats, watch marks, progress, dismissals) are compressed before they are sent and stored that way. Whoever runs the sync server can still read them.
- **When each of these changed:** the time of the change on your device and the time the server received it.
- **Activity timestamp:** a throttled `account_activity.last_seen` timestamp (updated at most once every 24 hours on sync reads or writes) used solely for idle-account cleanup.

### API keys (`tmdbKey`, `mdblistKey`, `tvdbKey`, `veraOpenRouterKey`)

- **API keys stay local to your device by default.** Vera skips syncing API keys until you explicitly turn on **Encrypted API-key sync** (on the phone: Settings → AI & API keys → Encrypted API-key sync).
- When Encrypted API-key sync is enabled, API keys are encrypted client-side with AES-GCM using a 256-bit recovery key stored only on your devices. The sync server never receives the recovery key.
- If you lose the recovery key you can start over with a new one. That replaces every encrypted key stored for your account; keys that were not on the device you start over from (or on another device that joins with the new key) have to be typed again.
- `vera-sync-public` enforces `REQUIRE_ENCRYPTED_KEYS = "true"` and rejects any unencrypted API key upload.

## 3. Share Your Setup (`/share`)

When you use **Share your setup**:

- The sync server stores the name you share under, your shared addon list (`transportUrl` and manifest), optional Home layout, and optional non-secret settings (`share_offers`), and one-time 6-character codes with the account that made and the account that used each one (`share_codes`, valid 15 minutes).
- For each person linked to a setup it stores a link record (`share_links`): both Stremio account ids, the member's profile name, the member's email address with everything before the `@` hidden except its first letter (for example `a••••@example.com`), what they agreed to receive, when they joined, last updated and stopped, and the addresses of the addons they added, so those can be removed when sharing stops. The person who shares sees the name and the masked email.
- It also keeps the member's chosen Home profile and, until their first copy succeeds, the exact setup they accepted (`share_copy`); how many wrong codes an account typed in an hour (`share_tries`); and a short-lived lock while a device changes the addon list (`share_addon_locks`).
- Where API-key sharing is on, it also stores which links include keys (`share_key_grants`) and fingerprints (SHA-256) of the keys a member received (`share_key_history`, the last 20 or so per link), so a shared key isn't passed on as the member's own. The fingerprints can't be turned back into the keys.
- **Important warning about addon URLs:** Stremio addon URLs often contain embedded debrid tokens or personal configuration keys inside the URL itself. Only share your setup with people you trust, or self-host your own sync server.
- `vera-sync-public` sets `ALLOW_SHARE_CREDENTIALS = "false"`, disabling separate API-key credential sharing while keeping addon-only setup sharing available. On self-hosted instances where `ALLOW_SHARE_CREDENTIALS = "true"`, shared TMDB/MDBList/TVDB keys are stored in the sync server's D1 database and delivered to linked member devices in plaintext so those devices can call the provider directly; owners who stop sharing should rotate any shared key to fully revoke access. OpenRouter keys are never shared.
- A member's initial consent (one-time copy vs. ongoing updates, Home rows, settings) is enforced server-side: an owner cannot promote a one-time copy to ongoing updates without a new code, and members can leave/disconnect a shared setup at any time.

## 4. Problem Logs (`/log`)

- Remote problem logging is **off by default** in Vera (`veraProblemLog = false`).
- `vera-sync-public` disables remote problem logging (`ENABLE_REMOTE_LOG = "false"`) and responds with a terminal HTTP `403`, causing clients to drop any queued log uploads instead of retrying.
- If you self-host `tools/profile-sync` and explicitly set `ENABLE_REMOTE_LOG = "true"` and enable problem logging in Settings, redacted diagnostic entries are retained for 30 days and pruned automatically by the hourly cron.

## 5. Deleting Your Data, Retention & Idle-Account Cleanup

- **Delete my data:** deletes everything your sync server stores for your Stremio account, at once: profiles, settings, encrypted API keys, moods, watch stats, problem logs, the activity timestamp, and setups you share. It's under **Settings → Privacy & sync** on Android, on **Who's watching?** on Windows, in **Who's watching? → Manage profiles** on TV, and in **Profile** on iPhone and iPad. Only the account's main Stremio profile can use it, and not from a profile that needs the parental PIN.
  - Cloud sync turns off on the device you use. Your other devices keep their own copy and can save it again: what changes on them goes up, and one that was away for about three months sends all of it. Turn Cloud sync off there too to stop that.
  - Your Stremio account, its library, and what's on your devices stay, except that a setup someone shared with you comes off: its addons and API keys go. A sync server you used before and no longer use isn't contacted.
  - A few things stay for a while. If a shared setup's addons are still in someone's Stremio account, that link record stays until their Vera takes them off, a year at most. It holds the two account IDs and those addons' links, without the name and email of the account that was deleted. Addon links can contain keys, so change those keys if you shared any. One-way fingerprints of API keys that came with a shared setup stay for up to 180 days, with both account IDs, the kind of key, and a date. Counters that limit code guessing and log uploads stay for hours or days. If another device is changing your addons at that moment, a two-minute lock stays and is cleared within the hour.
  - Cloudflare keeps restore points of every D1 database for [7 days (free plan) or 30 days (paid plan)](https://developers.cloudflare.com/d1/reference/time-travel/). Deleted data leaves those once they expire. Vera has no way to clear them sooner.
- **Sync data:** an hourly cron checks `account_activity.last_seen` and prunes everything listed under "Exact data stored per Stremio account" (`entries`) for accounts with no sync activity for **120 days** (configurable between 90 and 180 days on self-hosted instances). Nothing is removed from your devices: one you open again later uploads its own copy again. This cleanup covers only that data; Share your setup records follow the times below.
- **Until then** synced data stays as long as the account is in use. Deleting a profile clears that profile's data on the server. Turning Cloud sync off stops uploads but does not delete what is already stored; use **Delete my data**, or it goes with the idle cleanup above.
- **Shared setups:** kept as long as someone is linked to them, however long ago you last used Vera. With no link and no open code, the shared setup is removed 15 minutes after its last change; if you chose whether to share API keys, that yes/no choice stays.
- **Codes:** removed one day after they expire. **Wrong-code counts:** removed after about 2 to 3 hours.
- **Links:** kept while active. A stopped link is removed 60 days after it stopped, or 365 days if the member still has addons from it to remove.
- **Accepted setup copy:** its contents are removed after the first successful copy or 30 days after joining, and the rest with the link.
- **Key fingerprints:** removed 180 days after the key was last seen.
- **Problem logs (when enabled on self-hosted servers):** pruned after 30 days.

## 6. Third-Party Services & Optional Features

Depending on your configuration, Vera connects directly from your device to:

- **Stremio** (`api.strem.io`, `vera-web-cxg.pages.dev`) for authentication, library, and addons.
- **Your installed Stremio addons** (plus starter catalog addons when signed out) for catalogs, metadata, and streams.
- **Vera Catalog** (`vera-catalog.vera-sync.workers.dev`, contacted by default) for title metadata, franchises, browse filters, ratings, and recommendations; semantic/vector Mood search, semantic neighbors, and For You vector recommendations are additionally controlled by the *Similar story & taste* toggles in Settings. To protect the shared Mood embedding quota, `vera-catalog` stores a daily salted hash of the caller's IP address alongside the day's Mood embedding count (`vector_ip_spend`), pruned automatically on subsequent UTC days.
- **Default-on third-party metadata, artwork, skip, and update services (no API key required):** GitHub (`api.github.com` / `github.com`, for release update checks), Wikidata (`query.wikidata.org`) and Wikipedia (`en.wikipedia.org`, for ID mapping and reviews/info), AniSkip (`api.aniskip.com`) and TheIntroDB (`api.theintrodb.com`, for intro/credits skip segments when *Skip buttons* is on), AniList (`graphql.anilist.co`), Kitsu (`kitsu.io`), Metahub (`images.metahub.space`), IMDb (`v3.sg.media-imdb.com`), and AnimeFillerList (`animefillerlist.com`, when *Filler guide* is on).
- **Your Cast device (only when you cast, Android phone and tablet):** the TV gets the video's link and its title, artwork and subtitles through Google Cast. Subtitles, and the video itself when its sound has to be changed, come from your phone over your own Wi-Fi, at an address with a random key that ends with the cast. While a cast runs, Vera keeps its link and your place in the app's private storage on the phone, to pick it up after a restart; it's removed once the cast has ended and your place is saved, or when you sign out.
- **Watch Party relays (only when Watch Party is used):** four public MQTT brokers (`broker.hivemq.com`, `broker.emqx.io`, `test.mosquitto.org`, `public.cloud.shiftr.io`) carrying AES-GCM encrypted room messages.
- **Optional metadata/AI providers you configure with your own API keys:** TMDB, TVDB, MDBList, and OpenRouter.

## 7. Self-Hosting Your Own Sync Server

The entire sync Worker is open source in [`tools/profile-sync/`](tools/profile-sync/README.md) and runs on Cloudflare Workers + D1's free tier. Follow the instructions in `tools/profile-sync/README.md` to deploy your own instance and point Vera to it under **Settings → Privacy & sync → Sync server**.
