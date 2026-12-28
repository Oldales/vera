# Easier Vera installs on iPhone and iPad

Updated 2026-12-28. Direct install prototype in [install/index.html](install/index.html). No public rollout yet. Keep the native app free to install with SideStore. The web app is a separate idea for later.

## Rollout order

1. Prove the direct install on an iPad mini and iPhone from one HTTPS page. Tapping **Install Vera** starts installation. SideStore may ask for confirmation.
2. Add the guided first install and recovery pages. Keep help available in a browser even when neither app opens.
3. Add the in-app update button, then the optional stable source. Keep the existing beta source working.
4. Add cross-device sharing and QR codes once the destination works end to end.

## Direct install trial

[Open the HTTPS trial](https://trial.vera-install.pages.dev/) in Safari. The Cloudflare Pages project `vera-install` serves only `ios/install/` on its `trial` branch. The preview is public by link and asks search engines to skip it. The production site and the player are separate. Before promotion, remove the trial's noindex rule from the production response and verify the production address.

The redesigned page places Lumi in a dusk landscape with setup and expandable help below the install button. When the artwork changes, copy `vera/branding/lumi-banner-mark.png` into `ios/install/` again. The two WOFF2 fonts are full FontTools conversions of `bricolage_grotesque_700.ttf` and `inter_400.ttf` in `tv/app/src/main/res/font/`. Keep both OFL notices with the fonts.

On 2026-12-27 Chrome and WebKit on Windows loaded the preview at widths of 320, 390, 744, 1133 and 1440 CSS pixels. Both opened the help sections and exposed the manual IPA. Adding a different URL to the query string left the SideStore destination unchanged. The handoff and installation still need the devices below.

Keep the stable button pointed at GitHub's latest release. Since 2026-12-28 that is 2.38.633, the first one with the iPhone changes in #146 and #151 and the refresh reminder (#154).

Start with the official setup instructions. On 2026-12-27 [SideStore's latest release](https://github.com/SideStore/SideStore/releases/latest) resolved to 0.7.0-alpha. Record what the installer actually supplies before writing version-specific instructions or taking screenshots.

| Device | OS / SideStore / date | Install and upgrade | Recovery and data retained |
|---|---|---|---|
| iPhone | Pending | Pending | Pending |
| iPad mini, including desktop mode | Pending | Pending | Pending |

For the upgrade test, use a test device without an existing Vera installation. Install [Vera 2.38.631](https://github.com/Oldales/vera/releases/download/v2.38.631/Vera-iOS.ipa) through SideStore, sign in with a test account, change a setting and save a download. Tap **Install Vera** in Safari using the same signing account. Confirm the version advanced to the latest stable release and check all three items. Never downgrade a personal installation. If both devices have personal installations, use a spare device or leave the upgrade test pending. Repeat from [Vera 2.38.632](https://github.com/Oldales/vera/releases/download/v2.38.632/Vera-iOS.ipa).

Verify the VPN name and manual **My Apps → +** steps against the installed SideStore version on both devices. In Safari try SideStore open, closed and absent. Try the local VPN on and off, cancel if offered and retry. Compare the latest link with the version-specific IPA. Record prompts, taps and errors. Pass when both devices install without copying a link, upgrades retain sign-in, settings and downloads, and each failure leaves an accessible next step.

## Start with one button

Give users one permanent HTTPS address. Link it from the README, release download table and in-app sharing. Show a QR code for the same address on desktop. Suggest the right platform automatically and keep a manual switch visible, especially for iPads requesting desktop sites. On iPad and iPhone, lead with **Install Vera** and explain that it opens SideStore. Put **Install Vera Beta** and manual downloads under **More options** after the trial. Explain that SideStore, Vera and Vera Beta together use all three free app slots.

1. On tap, open `sidestore://install?url=` plus `encodeURIComponent("https://github.com/Oldales/vera/releases/latest/download/Vera-iOS.ipa")`. Remind people to connect to Wi-Fi and turn on the SideStore local VPN before installing or updating. SideStore downloads and signs the app. Leave any confirmation to SideStore. No copying a URL, saving to Files or adding a source first.
2. Keep **First time? Set up SideStore** visible. Open the guided setup below. Never collect Apple credentials or pairing files.
3. If nothing opens, offer the official IPA and manual steps. Check iOS/iPadOS 18+ up front in the copy. Explain seven-day free signing and how to check refresh status separately from installing new versions.

## Guided first install

The [Windows and Mac trial guide](https://trial.vera-install.pages.dev/setup) is a wizard: one thing to do per screen, one picture, one button that stands out, and help for that step on the step itself. All the computer's work comes first (7 steps on Windows, 6 on a Mac), then a QR code moves the reader to the iPhone or iPad for the rest (15 steps, 11 with LocalDevVPN or StosVPN). SideStore's own page sets up the VPN before the computer part. The guide does it after, because only SideStore itself needs the VPN, not iloader. Confirm that order on a real device.

`setup.js` works out Back, Next and the count from the computer and VPN someone has. Each step is an address, and the last one is remembered (`vera.setup.step`, with `vera.setup.computer` and `vera.setup.vpn`), so opening the plain address after a restart offers to continue. Start over clears all three. `device.js` tells an iPhone or iPad from a computer, since SideStore links do nothing on a computer. No Apple credentials or pairing files go to Vera. The calendar download schedules a reminder at 10 am local time every six days, starting six days after download. Import it once after installing. It does not refresh the apps.

Every refresh after setup is **My Apps → Refresh All**, so SideStore's own date moves along with Vera's. Vera can't see SideStore's date, and once that runs out it takes the computer again. Check the button's name in the SideStore version under test. Stable Vera has its own reminders since 2.38.633 (PR #154), so remove the calendar button next: two reminders with different times confuse.

The landing page uses the default Little Lumi tap sequence from the iPhone app. One tap gives a smiling hop. Three taps, at most 1.4 seconds apart, trigger a cheer. A second tap blends from the current pose over 115 ms. With Reduce Motion on, Lumi stays still as in the app. The hop samples in `lumi.js` come from `LumiSpiralHop.swift`. Recheck them when the app changes.

The trial uses labeled illustrations for [Allow & Restart](https://support.apple.com/en-us/118254) and the [EMProxy switch](https://docs.sidestore.io/docs/installation/install). Leave an already trusted account alone. Capture the prompt only during a first install.

Before promotion, verify both computer paths, Calendar import and SideStore on physical devices. Replace reference screenshots with verified captures from those runs, including the personal trust prompt, the EMProxy switch, the WireGuard tunnel switch (all three are drawings now), and signing in to iloader and SideStore (no picture yet). Rebuild `install-qr.png` and `qr-trust.png` for the production URL (the second opens the first step on the device), update the trial addresses in the guide and verify each decoded destination. The trial uses manual refresh. The screenshots in `install/screens/` are published examples from Apple, iloader, Proton VPN, AltStore, Expo and LibShortcut linked in their captions. The example crops and highlights use the original image coordinates. Check each highlight and the full-size link when replacing an image. The publishers’ own red and blue boxes were removed from the Proton VPN, AltStore and LibShortcut pictures so every highlight looks the same. Never include a tester’s credentials or pairing data.

Link to the [official instructions](https://docs.sidestore.io/docs/installation/install) throughout. Check the screenshots against the current stable tools before publishing.

1. Choose Windows or Mac. Explain that a computer and USB data cable are needed for setup. Show a short address to open on the computer if the user started on a phone.
2. Link directly to the official installer and prerequisites for that computer.
3. Connect and unlock the iPhone or iPad, then accept the trust prompt.
4. Install the tested SideStore version with the official tool. Walk through Apple Account sign-in, developer trust, Developer Mode, restart and local VPN setup in the order shown by SideStore.
5. Complete the first manual refresh and show where to check the expiry counter. Walk through automatic refresh if supported by the tested setup. Offer an optional calendar reminder before the seven-day expiry and show how to refresh manually if automation fails.
6. Scan the computer's QR code or return to **Install Vera** on the same device. Confirm in SideStore, open Vera and sign in. Show where to check that both apps have time left.

## Help when something goes wrong

| What the user sees | What the guide should offer |
|---|---|
| Nothing opens | Check that SideStore opens, retry in Safari, then offer setup or the manual IPA. |
| SideStore sign-in failed | Check for a SideStore update using the official instructions before trying again. |
| Refresh failed | Check Wi-Fi and the local VPN, retry manually and verify both expiry counters. Link to the [SideStore FAQ](https://docs.sidestore.io/docs/faq) if the error persists. |
| Signing expired | If SideStore opens, try refreshing Vera. If SideStore also expired, explain how to use the computer to restore it first. Avoid deleting Vera or its downloads. |
| Install failed or was cancelled | Keep the current version in place. Check Wi-Fi and the local VPN. Let the user retry, check free app slots and available storage, or choose another installer. Show the actual error when available. |

## Inside Vera

- On iPhone and iPad, keep **Profile → Check for updates** and the existing automatic offer. Show the new version, what's new, **Update Vera** and **Later**. Remind viewers to use Wi-Fi and turn on the local VPN. Explain that SideStore will open. Skip the browser on success. Leave first-time setup off the normal update screen.
- Under **Settings → About Vera**, link **Check for updates** to each platform's existing update flow. Reuse existing entries where present. On iPhone and iPad keep Profile → Help instead of adding an About section.
- On Android phones and tablets, Windows and TV, add **Settings → About Vera → Install Vera on another device**. Show a QR code and readable HTTPS address. Let users copy the link where practical. On TV, make the code readable from the couch and Back return to the same row.
- Add **Share Vera** under **Profile → Help** on iPhone and iPad and **Settings → About Vera** elsewhere. Use the system share sheet where available, otherwise the same QR and address. Share only the public install page. Keep this separate from Share your setup. Never include account data, tokens, viewer IDs or settings. Let the receiving device choose its platform.

## Make updates easy

- In `ios/Dxbi/Engine/Updates.swift`, derive the IPA URL from the fixed repository, strictly validated X.Y.Z release version and expected asset name. Pin the version shown in the offer so a newer release cannot silently replace it. Preserve the existing GitHub checks. In `ios/Dxbi/UI/Notices/UpdateOffer.swift`, open the SideStore install link on tap. If the handoff fails, offer the HTTPS guide and existing GitHub release page. Keep a manual option for other installers. Opening SideStore only proves the handoff. Verify the installed version next launch before claiming success. Keep beta on its own update path.
- Then extend `ios/source.mjs` and `.github/workflows/build.yml` to publish a stable source with each release at `releases/latest/download/vera.json`. Use the built app's actual identifier, three-part version, permissions, size and version-specific IPA URL. Use a separate stable mode. Generate the feed before checksums and cover it in vera/FILES, attestations and tests. Preserve the separate four-part beta flow and [existing beta source](https://github.com/Oldales/vera/releases/download/vera-beta-ios/vera-beta.json).
- Offer **Get updates in SideStore** via `sidestore://source?url=` with the encoded feed URL. [SideStore documents two separate actions](https://docs.sidestore.io/docs/advanced/url-schema). Test whether adding the source recognizes an existing direct install. Test an install from the source over the existing app without deleting it and verify data survives. If it requires reinstalling, offer source-first installation for people who want managed updates. Do not promise automatic upgrades.

## What users can skip

Research checked 2026-12-26. These are proposed flows, pending physical device tests.

- **Already has SideStore.** One tap in Vera or Safari starts the handoff. Prompts vary by version. [SideStore's 0.7.0-alpha code](https://github.com/SideStore/SideStore/blob/0.7.0-alpha/SideStore/DeepLinks/InstallAppDialog.swift#L29-L42) shows an Install or Cancel dialog. Test the version supplied by the official installer and record it in the trial table. The [documented links](https://docs.sidestore.io/docs/advanced/url-schema) do not combine source subscription and install. Start with the direct link. Only surface the optional feed once its behavior is verified.
- **First free install.** The [official setup](https://docs.sidestore.io/docs/installation/install) still requires a computer, USB pairing, Apple Account sign-in and device setup. Show the guide on the computer with a QR code that returns the iPad to the install step. Let users reopen it without an account or progress token. Explain how to check the expiry counter and recover a missed refresh using the [SideStore FAQ](https://docs.sidestore.io/docs/faq). A refresh renews signing and does not guarantee an upgrade.
- **No computer.** For a public stable app, the simplest user experience is an App Store link. For a genuinely limited audience, [unlisted distribution](https://developer.apple.com/support/unlisted-app-distribution/) gives a normal App Store install via a link or QR code. Anyone with the link can access it. Apple must approve both the app and the distribution request. Before investing in this route, check [Apple's review requirements for third-party streaming and downloads](https://developer.apple.com/help/app-review/before-submitting-for-review/complete-review/) and gather rights documentation. Use Apple's own updates for store builds.

## Before shipping

- Walk through the wizard from both Windows and Mac, including an iPad in desktop mode. Test resuming after restart and each recovery path. Check that a scheduled refresh advances the counters before recommending it. Record any steps that still require a computer.
- Test URL encoding, release redirects, missing assets, malformed feeds, stable and beta isolation, and QR destination. Check the release file list and checksum rules. Update README, CHANGELOG and iOS docs.
- On a real iPad mini and iPhone, test Safari with and without SideStore, cancellation, first install, refresh and an upgrade over an older build. Verify sign-in, settings and downloads survive. Check that beta stays separate. Record taps and failures. If SideStore cannot follow GitHub redirects, generate a version-specific link at release time and retest.
- Test Update Vera from the automatic offer and Profile, with SideStore installed, missing and cancelled. Scan the Android, Windows and TV codes on iPad. Check the shared URL from every platform on a signed-out device. Verify large text, VoiceOver, TV remote navigation and the manual fallback.
- Roll back by restoring the release-page links. Keep published sources reachable for existing subscribers.

## If first-time setup is still too much

For external beta testers, evaluate [TestFlight](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/) with a public invitation. [Testers](https://testflight.apple.com/) install TestFlight, accept the invite and install Vera. They can enable automatic updates. No computer or weekly signing is required for testers. Budget for [Apple Developer Program membership](https://developer.apple.com/programs/whats-included/) ($99 USD per year), external beta review and replacement builds before 90 days.
