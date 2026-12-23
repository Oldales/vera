# Contributing to Vera

Thanks for helping. Bug reports, fixes and small improvements are welcome.

- **Large changes:** open an issue first so we can agree on the approach before you spend time on it.
- **Bugs:** use the bug report form. Never paste your Stremio auth key, API keys or addon URLs with tokens in them.
- **Conventions:** read [AGENTS.md](AGENTS.md) for the codebase map, [CONTEXT.md](CONTEXT.md) for terms and
  [DESIGN.md](DESIGN.md) for UI work.

Before you open a pull request, run from the repo root:

```bash
npm ci                                    # once per checkout
node vera/sync-modules.mjs --check        # run without --check after editing vera/ modules
python3 tools/icons/icons2kt.py --check   # run without --check after editing tools/icons/vera-icons.js
node vera/version.mjs --check
node vera/build-bundles.mjs --check
npm test
node vera/test/dxbi-tests.mjs
node --test "tools/catalog-builder/test/*.test.mjs" "tools/catalog-worker/test/*.test.mjs" "tools/catalog-eval/test/*.test.mjs"
(cd app && npm ci && npx tsc --noEmit && node --test test/desktop-security.test.mjs test/security-hardening.test.mjs)   # if you touched app/
cd tv && ./gradlew testMobileDebugUnitTest testTvDebugUnitTest lintMobileDebug lintTvDebug   # if you touched Android code
```

If you change a rule that has a Lean proof in `vera/proofs/`, update the proof first and check it with
`lean vera/proofs/<File>.lean`. Don't bump `vera/REV` in your PR; that happens when a release is cut (along with
writing user-facing device notes in `vera/notes/<version>.md` — see [AGENTS.md](AGENTS.md)).

By contributing you agree your work is licensed under GPL-3.0, like the rest of Vera.
