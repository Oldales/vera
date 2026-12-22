// The phone's account, profile and download fixes after REV 105's beta review (B4, B5, B7, B8, B9, C, D): the engine
// and plugin parts are run with fakes; the Kotlin and manifest parts are checked in the source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { createCoreHub } from "../../bridge/core-hub.js";
import { createEngineRpc } from "../../bridge/engine-rpc.js";
import { androidRoot, repoRoot } from "../repo.mjs";

const src = (path) => readFileSync(resolve(androidRoot, "tv/app/src", path), "utf8");
const plugin = () => readFileSync(resolve(repoRoot, "dxbi.plugin.js"), "utf8");
const between = (text, from, to) => {
  const a = text.indexOf(from), b = text.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `${from.trim()} … ${to.trim()}`);
  return text.slice(a, b);
};
const PHONE = "mobile/java/com/notdxbi/dxbi/tv/phone";

/** One of the plugin's phone API methods, as a function of (cloudSync, veraSearch) */
function phoneMethod(name) {
  const text = plugin();
  const start = text.indexOf(`      ${name}() {`);
  assert.ok(start >= 0, name);
  const end = text.indexOf("\n      },\n", start);
  const body = text.slice(start, end + "\n      },".length).replace(/,$/, "");
  return (context) => runInNewContext(`({ ${body} }).${name}()`, context);
}

function fakeSync({ busy = false, lastTry = 0, on = true } = {}) {
  const calls = [];
  return {
    calls,
    nextLook: Date.now() + 60_000,
    busy,
    lastTry,
    on: () => on,
    watch() { calls.push(["watch", this.nextLook]); },
    run() { calls.push(["run"]); },
  };
}

describe("Stremio's account changes reach the plugin at once (C)", () => {
  test("veraWatchAccount looks now, past the 5 s throttle, and again after a running sync", () => {
    const cloudSync = fakeSync({ busy: true });
    const timers = [];
    const answer = phoneMethod("veraWatchAccount")({ cloudSync, setTimeout: (fn, ms) => timers.push([fn, ms]) });
    assert.equal(answer.ok, true);
    assert.deepEqual(cloudSync.calls, [["watch", 0]]);
    assert.equal(timers.length, 1);
    cloudSync.nextLook = 99;
    timers[0][0]();
    assert.deepEqual(cloudSync.calls.at(-1), ["watch", 0]);
  });

  test("veraWatchAccount schedules nothing more when no sync is running", () => {
    const cloudSync = fakeSync();
    const timers = [];
    phoneMethod("veraWatchAccount")({ cloudSync, setTimeout: (fn, ms) => timers.push([fn, ms]) });
    assert.equal(timers.length, 0);
  });

  test("veraFreshen (the app back in front) runs the account watch and the profile sync, at most every 15 s", () => {
    const veraSearch = { freshen: () => ({ ok: true, freshened: true }) };
    const stale = fakeSync({ lastTry: Date.now() - 60_000 });
    assert.equal(phoneMethod("veraFreshen")({ cloudSync: stale, veraSearch, Date }).freshened, true);
    assert.deepEqual(stale.calls.map((c) => c[0]), ["watch", "run"]);
    const recent = fakeSync({ lastTry: Date.now() - 1000 });
    phoneMethod("veraFreshen")({ cloudSync: recent, veraSearch, Date });
    assert.deepEqual(recent.calls.map((c) => c[0]), ["watch"]);
    const busy = fakeSync({ busy: true, lastTry: 0 });
    phoneMethod("veraFreshen")({ cloudSync: busy, veraSearch, Date });
    assert.deepEqual(busy.calls.map((c) => c[0]), ["watch"]);
    // (a sync that throws never stops the library freshen)
    const broken = { ...fakeSync(), watch() { throw new Error("no"); } };
    assert.equal(phoneMethod("veraFreshen")({ cloudSync: broken, veraSearch, Date }).freshened, true);
  });

  test("the engine asks for the account watch on Stremio's account events, and only those", () => {
    const asked = [], timers = [];
    const win = {
      __dxbi: { phone: { veraWatchAccount: () => asked.push(1), veraSignedIn: () => {}, veraVerdict: () => true } },
      veraLog: {},
      core: { getState: async () => ({}), dispatch: async () => {} },
    };
    const hub = createCoreHub(win, { setTimeout: () => 0 });
    createEngineRpc({ win, send: () => {}, hub, setTimeout: (fn) => timers.push(fn), clearTimeout: () => {} });
    for (const event of ["UserLoggedOut", "SessionDeleted", "UserAuthenticated", "ProfilePushedToStorage", "LibraryItemsPushedToStorage", "AddonInstalled"]) {
      win.onCoreEvent({ name: "CoreEvent", args: { event, args: {} } });
    }
    assert.equal(timers.length, 4);
    timers.forEach((fn) => fn());
    assert.equal(asked.length, 4);
  });
});

describe("Profile: kids sign-out and a guest's sign-in (B4, B5)", () => {
  const profile = () => src(`${PHONE}/ui/ProfileScreen.kt`);
  test("Sign out goes through the parental PIN gate", () => {
    assert.match(profile(), /"Sign out", "The whole Stremio account, every profile"\) \{ veraGate \{ veraSignOut = true \} \}/);
  });
  test("a guest's Sign in only shows the sign-in screen", () => {
    const line = profile().split("\n").find((l) => l.includes('"Sign in", "Your library'));
    assert.ok(line.includes("stremio.guestSignIn()"), line);
    assert.ok(!line.includes("signOut"), line);
    const stremio = src(`${PHONE}/Stremio.kt`);
    const guestSignIn = between(stremio, "    fun guestSignIn() {", "\n    }");
    assert.ok(!/signOut|veraClearAccountState|ask\(/.test(guestSignIn), guestSignIn);
    // (cleared as another account's would be, once one signs in)
    assert.match(stremio, /classifyAccountTransition\(prev, a, fromGuest = veraFromGuest\)/);
    assert.match(stremio, /val switchingAccounts = transition == AccountTransition\.SwitchedAccount/);
    assert.match(src(`${PHONE}/Models.kt`), /val action = if \(prev\.key\.isNotEmpty\(\) \|\| fromGuest\) AccountTransition\.SwitchedAccount else AccountTransition\.SignedIn/);
  });
  test("sign-out keeps whether the last profile was a kids one", () => {
    const saved = src(`${PHONE}/ui/library/VeraSaved.kt`);
    const onSignOut = between(saved, "    fun onSignOut(context: Context) {", "\n    }\n");
    assert.match(onSignOut, /if \(kids\) edit\.putBoolean\("lastKids", true\)/);
    const ui = src(`${PHONE}/ui/DownloadUi.kt`);
    assert.match(ui, /if \(offline && VeraSaved\.offlineDownloadsBlocked\(context\)\) \{/);
  });
});

describe("Downloads (B7, B8, C)", () => {
  test("Download season runs on an app-wide scope, not the page's", () => {
    const ui = src(`${PHONE}/ui/DownloadUi.kt`);
    const remember = between(ui, "fun rememberDownloader(stremio: Stremio): Downloader {", "\n}\n");
    assert.ok(!remember.includes("rememberCoroutineScope"), remember);
    assert.match(remember, /downloadScope\.launch/);
  });
  test("Try again adds the download over itself (its saved parts stay)", () => {
    const downloads = src("mobile/java/com/notdxbi/dxbi/tv/Downloads.kt");
    const retry = between(downloads, "    fun retry(context: Context, item: Item) {", "\n    }\n");
    assert.ok(!retry.includes("sendRemoveDownload"), retry);
    assert.match(retry, /sendAddDownload/);
  });
  test("a missing memory card is noticed, and downloads wait for it", () => {
    const downloads = src("mobile/java/com/notdxbi/dxbi/tv/Downloads.kt");
    assert.match(downloads, /_storageMissing\.value = place == null && wanted != 0/);
    assert.match(downloads, /if \(_storageMissing\.value\) m\.pauseDownloads\(\)/);
    assert.match(downloads, /if \(unfinished && !_storageMissing\.value\)/);
  });
  test("a torrent's downloads are kept per file, and its folder goes only when nothing uses it", () => {
    const torrent = src("main/java/com/notdxbi/dxbi/tv/TorrentEngine.kt");
    assert.ok(!/kept\[hash\]/.test(torrent), "kept keyed by hash");
    assert.match(torrent, /kept\[key\] = a/);
    assert.match(torrent, /fun drop\(context: Context, uri: String, dir: File, inUse: Boolean = false\)/);
    const drop = between(torrent, "    fun drop(context: Context, uri: String", "\n    /** Clears out torrents");
    assert.ok(drop.indexOf("if (keptOf(hash).isNotEmpty())") < drop.indexOf("deleteRecursively()"), "the folder is deleted before checking the other downloads");
    const downloads = src("mobile/java/com/notdxbi/dxbi/tv/Downloads.kt");
    assert.ok(!/TorrentEngine\.drop\([^)]*\bit, torrentDir/.test(downloads), "a drop by hash is left in Downloads.kt");
  });
});

describe("The phone's main screen (B9, C, D)", () => {
  const manifest = () => src("mobile/AndroidManifest.xml");
  const mainEntry = () => between(manifest(), 'android:name=".MainActivity"', "</activity>");
  test("the phone APK isn't offered on a TV's launcher", () => {
    assert.ok(!manifest().includes("LEANBACK_LAUNCHER"));
  });
  test("folding, split screen and a display-size change don't reload the app", () => {
    const changes = mainEntry().match(/android:configChanges="([^"]+)"/)[1].split("|");
    for (const c of ["orientation", "screenSize", "smallestScreenSize", "screenLayout", "density"]) assert.ok(changes.includes(c), c);
  });
  test("a stremio:// addon link goes to the native Addons screen, and leaves an open player open", () => {
    const main = src("main/java/com/notdxbi/dxbi/tv/MainActivity.kt");
    assert.match(between(main, "    private fun openStremioLink(uri: Uri) {", "\n    }\n"), /if \(Phone\.addonLink\(uri\)\) return/);
    const link = src("mobile/java/com/notdxbi/dxbi/tv/VeraLink.kt");
    const kept = between(link, "if (PlaybackBus.player != null", "return\n");
    assert.ok(!kept.includes("CLEAR_TOP"), kept);
    assert.match(src(`${PHONE}/PhoneApp.kt`), /VeraAddonLink\.pending\.collect \{[\s\S]{0,450}veraGate\([\s\S]{0,350}nav\.navigate\(Tab\.Addons\.route\)/);
    assert.match(src("tv/java/com/notdxbi/dxbi/tv/Phone.kt"), /fun addonLink\(link: android\.net\.Uri\) = false/);
  });
  test("a page crash on a phone says phone, and waits for an open player to close", () => {
    const main = src("main/java/com/notdxbi/dxbi/tv/MainActivity.kt");
    assert.match(main, /stopped twice in a row on this phone/);
    assert.match(main, /if \(BuildConfig\.PHONE_UI && PlaybackBus\.player != null\) \{\n\s+veraRestartAgain = again/);
  });
});

describe("The addon list and rules come back after an account change (REV 106 review, F2)", () => {
  const engine = () => src("mobile/assets/dxbi-engine.js");
  function sideChannels() {
    const sent = [];
    const ctx = { profile: { addons: [{ transportUrl: "https://a/manifest.json", manifest: { id: "a" } }] }, userProfiles: [] };
    const win = {
      __dxbi: {
        veraViewer: () => "v",
        veraViewerProfile: () => "",
        phone: { veraVerdict: () => true, veraRulesSnapshot: () => ({ viewerId: "v" }) },
      },
      core: { getState: async () => ctx, dispatch: async () => {} },
    };
    const hub = createCoreHub(win, { setTimeout: () => 0 });
    const rpc = createEngineRpc({ win, send: (m) => { if (m.type === "rules" || m.type === "addons") sent.push(m.type); }, hub, setTimeout: () => 0, clearTimeout: () => {} });
    return { sent, pushRules: () => rpc.veraPushRules(), pushAddonsFromCore: () => rpc.veraPushAddons(), resend: () => rpc.veraResendSideChannels() };
  }

  test("the page sends both again when asked, though they read the same as last time", async () => {
    const page = sideChannels();
    await new Promise((r) => setTimeout(r, 0));
    page.sent.length = 0;
    page.pushRules();
    await page.pushAddonsFromCore();
    assert.deepEqual(page.sent, []);
    page.resend();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(page.sent, ["rules", "addons"]);
    // (and the check goes on from there)
    page.pushRules();
    await page.pushAddonsFromCore();
    assert.equal(page.sent.length, 2);
  });

  test("the app asks for them on clearing its copies, and every account event resets the duplicate check", () => {
    const kotlin = src(`${PHONE}/Engine.kt`);
    const clear = between(kotlin, "    fun clearSideChannels() {", "\n    }\n");
    assert.match(clear, /resendSideChannels\(\)/);
    assert.match(kotlin, /window\.__dxbiEngine\.veraResendSideChannels\(\)/);
    const accountEvents = between(engine(), "if (VERA_ACCOUNT_EVENTS.has(event.args.event)) {", "setTimeout(");
    assert.match(accountEvents, /veraRulesSnapLast = null;\s+veraAddonsSnapLast = null;/);
  });

  test("Home and Search ask again while they wait", () => {
    const stremio = src(`${PHONE}/Stremio.kt`);
    assert.equal(stremio.match(/= veraAwaitSideChannels \{|\n\s+veraAwaitSideChannels \{/g)?.length, 2);
    assert.match(between(stremio, "private suspend fun <T> veraAwaitSideChannels", "\n    }\n"), /engine\.resendSideChannels\(\)/);
  });
});
