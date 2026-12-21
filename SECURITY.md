# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately through **GitHub Private Vulnerability Reporting**:

- [Report a vulnerability on GitHub](https://github.com/Oldales/vera/security/advisories/new)

Please include:

- A clear description of the vulnerability and its impact.
- Affected component(s) (Android phone, Android TV, Desktop, iOS, `dxbi.plugin.js`, or `tools/profile-sync` Worker) and version.
- Minimal steps to reproduce or a proof of concept.

## Scope

Security reports are especially welcome for:

- Cross-account or cross-profile data leakage (including kids/18+ content isolation).
- Client-side API-key vault encryption (`vera/sync/vault.mjs`) or credential exposure in sync payloads, Share payloads, or logs.
- Sync Worker (`tools/profile-sync/worker.js`) authorization, rate-limiting, quota enforcement, or injection issues.
- Updater verification, signing, or arbitrary code execution across Android, Desktop, and iOS.

## What to Expect

Reports are reviewed on a best-effort basis by the maintainer. Once confirmed, a fix will be prepared and disclosed alongside the release containing the patch.
