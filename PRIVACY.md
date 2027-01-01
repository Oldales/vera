# Privacy Policy

Vera is an open-source (GPL-3.0) Stremio client. It bundles no media content and no stream scrapers. This document describes what data Vera stores locally, what it sends with Cloud Sync (on by default) and with optional features, and how to run completely local-only or self-hosted.

## 1. Local-Only Mode (No Sync Server)

You can use Vera without sending any data to a Vera sync server:

- Open **Settings → Privacy & sync** and turn off **Cloud sync** (or set **Sync server** to `off`).
- When Cloud sync is disabled, Vera stores your profiles, preferences, watch stats, and API keys only on your device and does not send them to a Vera sync server. Vera still communicates with Stremio (`api.strem.io` / `vera-web-cxg.pages.dev`), your installed addons, and the default-on catalog, metadata, skip-segment, and update services listed in Section 6.

## 2. Cloud Sync (`vera-sync-public` or Self-Hosted)

Cloud Sync is on by default once you're signed in to Stremio; you can turn it off at any time (section 1). While it's on, Vera talks to your configured sync server (either the public community instance `vera-sync-public` or your own self-hosted Cloudflare Worker).

### How your account is verified

- Each `/sync`, `/diary`, `/share`, `/delete`, and (when you switched problem logs on) `/log` request sends your Stremio session token, over HTTPS, in the `Authorization` header or at the start of the request's body (never in the address), so the sync server can verify your account identity live via `POST https://api.strem.io/api/getUser`.
- The sync server **never stores** your Stremio session token in its database or cache.
- Because the sync server receives your Stremio session token in transit, **only configure a custom sync server URL that you run yourself or completely trust.**

### Exact data stored per Stremio account

- **Viewer profiles & ownership:** profile names, colors, avatars, kids/age limits, salted PBKDF2 parental PIN hash (optional), library ownership (`libraryOwners`), hidden titles (`hidden:<profile>`), stats-hidden titles (`statsHidden:<profile>`), kids allowlist (`kidsAllow`), Continue Watching dismissals (`cwDismissed:<profile>`), Home layouts (`homeLayout:<profile>`), library categories (`libraryCategories:<profile>`), and per-profile progress (`progress:<profile>`).
- **Non-secret shared settings:** UI, Home, playback, and skipping preferences (`settings`).
- **Recommendations & stats:** custom moods (`veraMoods:<profile>`), For You caches (`forYou:<profile>`), watch-history marks (`watchMarks:<profile>_<device>`), per-device watch stats (`statsShare:<profile>_<device>`), and recommendation signals (`forYouSignals:<profile>_<device>`).
- **Watch history (the watch diary), per profile:** a line for each time you play something in Vera for five minutes or more, while *Watch stats* is on: the title and episode, the day, when it started and ended, how long it really played, whether you finished it, and a random ID of the device it played on. With it go a few facts about the title, for your stats: its length, year, genres, and up to three actors and directors. Your likes and dislikes are kept with it, with when you gave them.
  - Once for each profile, Vera also makes lines from your Stremio library, for what you watched before: the title, the episodes, and about how long you watched, without a date. They're marked as estimates. **Remove** in *Your stats → History* deletes them on all your devices, and Vera doesn't make them again.
  - Nothing marked 18+ is in what's sent, and nothing Vera isn't sure about: those lines stay on the device they were played on. They count in your stats there.
  - A line is stored under a scrambled ID instead of the title's. When a line is deleted that ID stays, so an older copy on another device can't bring the line back. It doesn't say what it was, but whoever runs the server could test a guess against it ("was it this film?").
- **Compressed, not encrypted:** the larger of these (For You, signals, watch stats, watch history, watch marks, progress, dismissals) are compressed before they are sent and stored that way. Whoever runs the sync server can still read them.
- **When each of these changed:** the time of the change on your device and the time the server received it.
- **Activity timestamp:** a throttled `account_activity.last_seen` timestamp (updated at most once a week, on sync reads or writes) used solely for idle-account cleanup.

### API keys (`tmdbKey`, `mdblistKey`, `tvdbKey`, `veraOpenRouterKey`)

- **API keys stay local to your device by default.** Vera skips syncing API keys until you explicitly turn on **Encrypted API-key sync** (on the phone: Settings → AI & API keys → Encrypted API-key sync).
- When Encrypted API-key sync is enabled, API keys are encrypted client-side with AES-GCM using a 256-bit recovery key stored only on your devices. The sync server never receives the recovery key.
- If you lose the recovery key you can start over with a new one. That replaces every encrypted key stored for your account; keys that were not on the device you start over from (or on another device that joins with the new key) have to be typed again.
- `vera-sync-public` enforces `REQUIRE_ENCRYPTED_KEYS = "true"` and rejects any unencrypted API key upload.

## 3. Share Your Setup (`/share`)

When you use **Share your setup**:

- Pairing uses a client-generated **8-character one-time code** (valid 15 minutes). The raw code never leaves your devices—the sync server only receives a weekly-salted PBKDF2-SHA256 lookup ID (`codeId`), a cryptographic commitment `ownerCommit = SHA-256(ownerPub || ownerNonce)` (before `ownerPub` is revealed), and a safe preview (addon display names, hostnames without paths/tokens, and content types).
- **Vaudenay commit-then-reveal, owner approval & end-to-end encryption:** No addon URLs, Home layouts, or settings are uploaded until a recipient claims the code, the owner pins the recipient's key before revealing `(ownerPub, ownerNonce)`, both devices verify the commitment and display a **6-digit security code** (SAS) that cannot be ground by the server, and the owner explicitly taps **Approve**. The owner's device then encrypts the setup client-side with AES-GCM under the ECDH + code + commitment derived link key and uploads only an opaque ciphertext envelope (`share_envelopes`), which is deleted from the sync server immediately once applied (or after 14 days).
- **Immutable scope, monotonic updates & replay protection:** Whether a link includes Home rows or settings is locked at approval time, live updates (`keep`) can only be turned off (never escalated back on), and member devices reject replayed update revisions.
- **Zero API-key sharing:** Personal API keys (`tmdbKey`, `mdblistKey`, `tvdbKey`, `veraOpenRouterKey`) and AI-billing settings (`veraAiModel`, `veraAiBillboard`, `veraAiPosterCheck`, `veraAiStreamCheck`) are **never** shared via Share your setup. Sync your own API keys privately across your own devices using **Encrypted API-key sync**.
- **Borrowed addon tracking:** For all Share v2 links, `share_links.added` stores only 64-character SHA-256 hashes of borrowed addon URLs (never raw URLs), allowing either the owner (**Stop sharing**) or the member (**Disconnect**) to terminate a link at any time from any device. (During the one-time v1→v2 database migration, any legacy v1 links are marked `stopped` so members' devices can still remove legacy borrowed addons on next sync, and any uncollected legacy rows are purged after 14 days.)
- It also stores per-account and per-IP failed-code counts (`share_tries`, pruned after 2–3 hours) and a short-lived lock while a device changes the addon list (`share_addon_locks`, 2 minutes).
- **Important note about addon URLs:** Stremio addon URLs often contain embedded debrid tokens or personal configuration keys. While Share v2 encrypts addon URLs end-to-end so the sync server cannot read them, once an addon is installed on a recipient's Stremio account, removal is best-effort (they can still keep it in official Stremio). Only approve people you trust, and rotate debrid keys if trust is ever broken.

## 4. Problem Logs (`/log`)

- Problem logs are **off by default** (`veraProblemLog = false`). They're only sent if you switch on **Send problem logs to Vera** in **Settings → Privacy & sync**, or send a problem report yourself. Switch it off and nothing more is sent.
- `vera-sync-public` keeps the logs of people who switched them on (since 2026-12-29), so crashes and failed streams can be found and fixed. The people who run Vera's public server can read them.
- **What every entry holds:** your Stremio account ID, a random ID for the device with its kind (such as "Android phone"), the Vera version, the time, and what happened, from a fixed list of codes, words and numbers. All but crashes of the app itself and timings also have the profile's name.
- **What some entries hold as well:**
  - *The title:* its public ID (such as an IMDb number, with season and episode) and the place in it, also for a title marked 18+. That's for playback problems, for what you mark as watched or not watched or remove from Continue Watching, and for watch parties (with your part in it and how many were there, not who).
  - *Playback:* resolution, kind of stream, kind of network (such as Wi-Fi), speeds, waits and stalls, and on a phone how many videos played that day, for how many minutes.
  - *Addons:* the name of an addon that failed, not its address.
  - *Timings:* how long parts of Vera took, by the hour, without titles.
- **A problem report you send yourself** also holds your own words, your device's model and Android version, which settings are on, your addons' names, how many titles and profiles you have, and what the player was doing. Vera shows it to you first.
- **What's never in it:** links, addon addresses, keys, passwords, file names, what you searched for, or your Stremio session token. Links and keys are taken out of what you write in a report.
- Entries are deleted after 30 days, or at once with **Delete my data**.
- A server you host yourself keeps none unless you set `ENABLE_REMOTE_LOG = "true"` there. Without it the server answers with HTTP `403` and the apps drop what was waiting.
- The Android phone app keeps a small file on the phone about sound borrowed from another copy: whether it was in time, as numbers, without the title, link, file or profile. It's never sent, holds 200 lines at most, says nothing about 18+ titles, and goes when you sign out or use **Delete my data** on that phone.

## 5. Deleting Your Data, Retention & Idle-Account Cleanup

- **One line, or a day of one title** (Android phone, tablet and Vera TV Beta, **Your stats → History**): tap it (hold OK on TV) to delete it, on this device, on the sync server and on your other devices. *Hide from stats* there only leaves the title out of your stats: its lines stay.
- **Delete all history** (Android phone, tablet and Vera TV Beta, **Settings → Privacy & sync**; on the phone also the menu of **Your stats → History**): deletes the current profile's watch history and watch stats, and the likes and dislikes kept with them, on this device, on the sync server and on your other devices at their next sync. The buttons on title pages keep the likes you gave. What stays on the server is the time you did it, so an older copy can't come back. A device that never synced in between while the server's copy of your account was cleaned up (**Sync data** below) didn't hear of it, and can bring its own copy back.
- **Turning *Watch stats* off** stops new lines. It doesn't delete the ones there are.
- **Delete my data:** deletes everything your sync server stores for your Stremio account, at once: profiles, settings, encrypted API keys, moods, watch stats, watch history, problem logs, the activity timestamp, and setups you share. It's under **Settings → Privacy & sync** on Android, on **Who's watching?** on Windows, in **Who's watching? → Manage profiles** on TV, and in **Profile** on iPhone and iPad. Only the account's main Stremio profile can use it, and not from a profile that needs the parental PIN.
  - Cloud sync turns off on the device you use. Your other devices keep their own copy and can save it again: what changes on them goes up, and one that was away for about three months sends all of it. Turn Cloud sync off there too to stop that.
  - Your Stremio account, its library, and what's on your devices stay, except that a setup someone shared with you comes off: its addons and any legacy borrowed keys go. A sync server you used before and no longer use isn't contacted.
  - A few things stay for a while. If a shared setup's addons are still in someone's Stremio account, that link record stays until their Vera takes them off, 90 days at most. It holds the two account IDs and SHA-256 hashes of those addons' links (no raw URLs), without the name and email of the account that was deleted. Counters that limit code guessing and log uploads stay for hours or days. If another device is changing your addons at that moment, a two-minute lock stays and is cleared within the hour.
  - Cloudflare keeps restore points of every D1 database for [7 days (free plan) or 30 days (paid plan)](https://developers.cloudflare.com/d1/reference/time-travel/). Deleted data leaves those once they expire. Vera has no way to clear them sooner.
- **Sync data:** an hourly cron checks `account_activity.last_seen` and prunes everything listed under "Exact data stored per Stremio account" for accounts with no sync activity for **120 days** (configurable between 90 and 180 days on self-hosted instances), at most a week later than that. Nothing is removed from your devices: one you open again later uploads its own copy again. This cleanup covers only that data; Share your setup records follow the times below.
- **Until then** synced data stays as long as the account is in use. Deleting a profile clears that profile's data on the server. Turning Cloud sync off stops uploads but does not delete what is already stored; use **Delete my data**, or it goes with the idle cleanup above.
- **Pictures over the seek bar (Android phone and tablet, only on the device):** with *Seek previews* on, the phone keeps small pictures of videos you
  watched in the app's cache, 24 MB at most and per profile, none of titles marked 18+. They're never uploaded. Signing out, **Delete my data** on that
  phone, deleting the profile there or turning the setting off deletes them.
- **How episodes end (Android phone and tablet, only on the device):** to know when the credits start, the phone keeps a small print of the sound of the last
  four minutes of up to three episodes of a show, for the 60 shows watched last. It's made of yes-or-no signs: no sound can be made from it again, and no title, profile or
  day is in it. Nothing of titles marked 18+. It's never uploaded and in no backup. Signing out, **Delete my data**, **Delete all history** or deleting a profile on that phone deletes it.
- **Encrypted setup envelopes:** deleted immediately when applied, or after 14 days if uncollected (or immediately when the link stops).
- **Codes:** removed one day after they expire. **Wrong-code counts:** removed after about 2 to 3 hours.
- **Links:** kept while active. A stopped link is removed 60 days after it stopped once cleaned up, or at most 90 days after stopping (14 days for legacy v1 migrated rows).
- **Problem logs (only if you switched them on):** pruned after 30 days.

## 6. Third-Party Services & Optional Features

Depending on your configuration, Vera connects directly from your device to:

- **Stremio** (`api.strem.io`, `vera-web-cxg.pages.dev`) for authentication, library, and addons.
- **Your installed Stremio addons** (plus starter catalog addons when signed out) for catalogs, metadata, and streams.
- **Vera Catalog** (`vera-catalog.vera-sync.workers.dev`, contacted by default) for title metadata, franchises, browse filters, ratings, and recommendations; semantic/vector Mood search, semantic neighbors, and For You vector recommendations are additionally controlled by the *Similar story & taste* toggles in Settings. *Match my taste* covers For you and Home's billboard, with or without a TMDB key: it sends the catalog IDs of up to 24 films and 24 shows you watched, saved or liked, and up to 16 of each you dropped or disliked. They aren't logged or stored, and nothing is sent for a kids profile. To protect the shared Mood embedding quota, `vera-catalog` stores a daily salted hash of the caller's IP address alongside the day's Mood embedding count (`vector_ip_spend`), pruned automatically on subsequent UTC days.
- **Default-on third-party metadata, artwork, skip, and update services (no API key required):** GitHub (`api.github.com` / `github.com`, for release update checks), Wikidata (`query.wikidata.org`) and Wikipedia (`en.wikipedia.org`, for ID mapping and reviews/info), AniSkip (`api.aniskip.com`) and TheIntroDB (`api.theintrodb.com`, for intro/credits skip segments when *Skip buttons* is on), AniList (`graphql.anilist.co`), Kitsu (`kitsu.io`), ARM (`arm.haglund.dev`, a public list of anime ids: it gets an anime's id, for the right title page, *Skip intro* and profile pictures), Metahub (`images.metahub.space`), IMDb (`v3.sg.media-imdb.com`), and AnimeFillerList (`animefillerlist.com`, when *Filler guide* is on).
- **Your Cast device (only when you cast, Android phone and tablet):** the TV gets the video's link and its title, artwork and subtitles through Google Cast. Subtitles, and the video itself when its sound has to be changed, come from your phone over your own Wi-Fi, at an address with a random key that ends with the cast. While *Auto-sync* is on, your phone also reads the video's sound from its link, to find the voices; that stays on the phone. While a cast runs, Vera keeps its link and your place in the app's private storage on the phone, to pick it up after a restart; it's removed once the cast has ended and your place is saved, or when you sign out.
- **The video's own host, a second time (iPhone and iPad, while *Auto-sync* is on):** to match an addon's subtitles to the voices, your phone reads parts of the video's sound from the same link the player uses. The sound stays on the phone and is deleted as soon as it's been listened to.
- **Watch Party relays (only when Watch Party is used):** four public MQTT brokers (`broker.hivemq.com`, `broker.emqx.io`, `test.mosquitto.org`, `public.cloud.shiftr.io`) carrying AES-GCM encrypted room messages.
- **Optional metadata/AI providers you configure with your own API keys:** TMDB, TVDB, MDBList, and OpenRouter.

## 7. Self-Hosting Your Own Sync Server

The entire sync Worker is open source in [`tools/profile-sync/`](tools/profile-sync/README.md) and runs on Cloudflare Workers + D1's free tier. Follow the instructions in `tools/profile-sync/README.md` to deploy your own instance and point Vera to it under **Settings → Privacy & sync → Sync server**.
