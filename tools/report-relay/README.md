# Problem-Report Relay (Legacy dx.bi)

Upstream dx.bi Cloudflare Worker that relays *Report a problem* payloads to a Discord webhook.

> **Vera note:** For Vera accounts with profile sync enabled, manual reports and automatic problem logs go to `vera-sync`'s `/log` endpoint instead (see [tools/profile-sync/README.md](../profile-sync/README.md)). This Worker is retained for upstream compatibility and unlinked fallback setups.

## What It Accepts

- Well-formed JSON reports (report code, version, platform, route, errors list) up to 256 KB, rate-limited to 3 requests/min per IP.
- Formats a safe Discord message (no pings, no link previews) with the full report attached as JSON.

## Setup & Local Testing

```sh
cd tools/report-relay
npx wrangler login
npx wrangler deploy
```

Add `DISCORD_WEBHOOK` as a Worker secret in the Cloudflare dashboard (or in `.dev.vars` locally for `npx wrangler dev`, then POST to `http://127.0.0.1:8787/report`).
