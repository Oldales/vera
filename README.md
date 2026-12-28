<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="./.github/readme-images/lumi-still.svg" />
    <img src="./.github/readme-images/lumi.svg" alt="Vera. Next to the name, Lumi, a small white blob with a star on its head, hops and sends its star around a loop." width="100%" />
  </picture>
</p>

**A Stremio app for people who'd rather be watching than picking files.** Same account, same addons. Press Play and Vera sorts out the rest.

**Get it:** [Android](https://github.com/Oldales/vera/releases/latest/download/Vera-Android.apk) · [Android TV / Fire TV](https://github.com/Oldales/vera/releases/latest/download/Vera-TV.apk) · [Windows](https://github.com/Oldales/vera/releases/latest/download/Vera-Setup-x64.exe) · [iPhone / iPad](#installing) (that one takes some work)

<img src="./.github/readme-images/title-subtitles-moods-profiles.png" alt="Vera on an Android phone: a film's page, the subtitle menu while casting to a TV, Search with moods, and Who's watching with a Kids profile" width="100%" />

## You've probably run into these

**Forty streams, all called something like `2160p.WEB-DL.DV.HEVC`.** Press Play. Vera takes the best one your device can handle, in your language. If the link is dead, it goes to the next. The list is still there if you like lists.

**Subtitles that are two seconds late.** Vera listens to the voices and moves the subtitles to match. We tried it on seven episodes: 15% of the lines were on time before, 88% after. [Here's the test.](tv/README.md#subtitles-that-sync-themselves-phone-player-and-casts) *(Android phone)*

**You cast it, and the TV plays a silent film.** That's usually Dolby or DTS sound the TV can't handle. Vera converts it on your phone as it plays. *(Android phone)*

**It gets to the good part and starts buffering.** When your connection can't keep up, Vera finds a lighter copy and puts a button on the screen. One tap and you're back where you were. *(Android phone)*

**The perfect copy, dubbed in the wrong language.** Vera can borrow the sound from another copy and play it under the picture you've got. *(Android phone)*

**Your Continue Watching is full of someone else's cartoons.** Up to eight profiles, each with their own history and Home. Kids profiles get an age limit, and you get a PIN.

## Also in there

- **Downloads**, one episode or a whole season.
- **A Home you arrange yourself.** Move rows, hide rows, never see that one row again.
- **Skip intro, recap and credits.** The next episode is loaded before you need it.
- **Moods**, for when "I don't know, something cozy" is the whole plan.
- **Watch parties**, in sync, everyone on their own couch.
- **Anime signs** in their own fonts and colours, right where they belong.
- **Share your setup:** give a friend your addons with an 8-character code.
- **Watch stats** you may not want to see.
- **Lumi**, up there, who keeps you company while things load and owns several hats.

<img src="./.github/readme-images/home-party-stats-lumi.png" alt="Home, starting a watch party, watch stats, and dressing up Lumi" width="100%" />

## What works where

New things come to Android phones and tablets first.

| | Android | TV | Windows | iPhone, iPad |
| --- | :---: | :---: | :---: | :---: |
| Picks the stream for you | ✓ | ✓ | ✓ | ✓ |
| Subtitles start by themselves | ✓ | ✓ | ✓ | ✓ |
| Skip intro, next episode | ✓ | ✓ | ✓ | ✓ |
| Profiles, Kids, PINs | ✓ | ✓ | ✓ | ✓ |
| Moods and watch parties | ✓ | ✓ | ✓ | ✓ |
| Downloads | ✓ | | ✓ | ✓ |
| Subtitles that sync themselves | ✓ | | | |
| Sound from another copy | ✓ | | | |
| Casting | ✓ | | | |

There's no Mac or Linux app.

## Installing

You need a Stremio account with your own stream addons on it. Vera has no films in it. No addons, no movie night.

**Android phone or tablet** (Android 7 or newer)
1. Download [Vera-Android.apk](https://github.com/Oldales/vera/releases/latest/download/Vera-Android.apk) and open it.
2. If Android asks, let your browser install apps.
3. Sign in with Stremio. A short guide takes it from there.

**Android TV, Google TV, Fire TV**
1. Get [Vera-TV.apk](https://github.com/Oldales/vera/releases/latest/download/Vera-TV.apk) onto the TV. The *Downloader* app is the easy way.
2. Open it, and allow the install if the TV asks.

**Windows 10 or 11**
1. Run [Vera-Setup-x64.exe](https://github.com/Oldales/vera/releases/latest/download/Vera-Setup-x64.exe).
2. Windows will call it suspicious, because signing an app costs money every year and this one isn't signed. **More info → Run anyway**.

**iPhone or iPad** (iOS 18 or newer)
1. Set up [SideStore](https://docs.sidestore.io/docs/installation/install), AltStore or Sideloadly. You need a computer for this.
2. Install [Vera-iOS.ipa](https://github.com/Oldales/vera/releases/latest/download/Vera-iOS.ipa) with it.
3. With a free Apple Account, refresh it every 7 days or it stops opening. Vera reminds you.

[All releases](https://github.com/Oldales/vera/releases) has smaller files per processor, betas, and checksums if you'd like to verify a download.

### Profiles on your phone

Profiles are added and edited on a phone or tablet. Your TV shows them once they're saved.

1. Open **Vera** on your phone or tablet, signed in to the same Stremio account as your TV.
2. Open **Profile** (your picture at the bottom right), touch your picture there, then **Manage**.
3. Touch **Add profile**, or **Edit** and then a profile, to choose its name, picture, colour, PIN and Kids age limit.

<details>
<summary><b>API keys worth adding</b></summary>

None are needed. They go in *Settings → AI & API keys* on the phone, and in Vera's settings elsewhere.

- **TMDB** (free): the one to get. Better Search and Browse, cast pages, and recommendations from what you watch.
- **MDBList** (free): more ratings on title pages.
- **TVDB** (free): fills gaps in artwork and episode names.
- **OpenRouter** (paid): lets an AI order your recommendations.

</details>

<details>
<summary><b>What Vera knows about you</b></summary>

Cloud sync keeps your profiles, settings, moods and watch stats the same on every device. It's on once you sign in. Your Stremio session is checked with Stremio and never stored, and API keys stay on your device unless you turn on encrypted sync for them. [PRIVACY.md](PRIVACY.md) has the full list.

- **Turn it off:** *Settings → Privacy & sync → Cloud sync*.
- **Wipe it:** **Delete my data**, in *Settings → Privacy & sync* on Android, iPhone and iPad, on *Who's watching?* on Windows, and in *Who's watching? → Manage profiles* on TV. With Stremio profiles, only the account's main one can.
- **Run your own:** the server is [in this repo](tools/profile-sync/README.md) and runs on a Cloudflare account.

</details>

<details>
<summary><b>How updates work</b></summary>

The Android phone, Android TV, iPhone and iPad look for a new release at most once a day, and Windows at most once a week.
When one is out you see an **"Update available"** prompt showing what changed for your device (with download progress on Android phone),
your version and the new one. Android installs the right APK for your device, Windows downloads in the background and asks to restart, and the iPhone / iPad opens the release page so you can install the new `.ipa` over the old one. To check right away: *Profile → Check for updates* on the phone,
the profile menu on TV, or *Settings → Check for updates* on Windows.

The first time you open the new version, a **What's new** note lists what changed for your device. It shows once.

</details>

## Questions

**Can I keep Stremio?** Yes. On Android, iPhone and iPad they sit next to each other, on the same account. On Windows, Vera replaces dx.bi and keeps its settings.

**Where do the films come from?** Your addons. Vera hosts nothing and comes with no sources.

**Does it cost anything?** No, and there are no ads.

**Does it show 18+ titles?** Only if you turn them on, and Kids profiles can't. It goes by labels and file names, so a badly labeled file can still slip through.

**Where's the full list of features?** In the [changelog](CHANGELOG.md), in more detail than anyone asked for.

## Something broken?

[Open an issue](https://github.com/Oldales/vera/issues/new/choose) with your Vera version, your device and what you did. Ideas go there too. Security problems go through [SECURITY.md](SECURITY.md).

To work on Vera, start with [CONTRIBUTING.md](CONTRIBUTING.md). To buy Lumi another hat, there's [Ko-fi](https://ko-fi.com/oldales).

---

Vera is a fork of [dx.bi](https://github.com/notdxbi/dxbi-stremio), and wouldn't exist without it. Unofficial, and not affiliated with Stremio or dx.bi. [GPL-3.0](LICENSE), with third-party credits in [NOTICE.md](NOTICE.md).
