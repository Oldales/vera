# Changelog

Vera's version is the dx.bi base it forks (`vera/UPSTREAM`, now `2.38.4`) plus Vera's own revision (`vera/REV`):
`X.Y.(Z*100+R)`. For dx.bi's own history up to `2.38.4`, see the
[dx.bi repository](https://github.com/notdxbi/dxbi-stremio).

## Unreleased: first public release

The first public release of Vera, an unofficial GPL-3.0 fork of dx.bi for Stremio. Vera bundles no media and no stream
scrapers; it plays through the Stremio addons on your account.

- **Apps** for Android phone and tablet, Android TV / Google TV / Fire TV, Windows and iPhone / iPad, each with a
  `SHA256SUMS.txt` on the release page.
- **Just press Play:** a stream picker that weighs language, exact episode, device decode support, bitrate cap and
  quality preferences, and skips dead links and trailers.
- **Safety:** adult and VR releases filtered before ranking; 18+ is opt-in per profile, never for Kids, and any title
  that can't be checked doesn't play while it's off.
- **Subtitles, Play Next and skipping:** subtitles start in your language, next episodes are ready before you reach
  them, and intros and credits can be skipped.
- **Search, Moods and For you:** typo-tolerant search, built-in and custom Moods, franchise shelves, More Like This and
  per-profile recommendations, with optional TMDB, MDBList and OpenRouter keys.
- **Profiles:** isolated viewers with Kids limits and PIN locks, kept in step across devices.
- **Sync you control:** Cloud sync can be turned off, pointed at your own Cloudflare Worker
  (`tools/profile-sync/`), or left on the public server. API keys sync only when you turn on encrypted key sync.
  See [PRIVACY.md](PRIVACY.md).
- **Watch party** and **Share your setup** (one-time codes for addons, Home and settings).
