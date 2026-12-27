// The iPhone app's fixes from the review of area 9. Swift can't run here, so these read the source: what has to be
// there, and in which order. The first real check of the code is the build on GitHub's Mac.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { repoRoot } from "../repo.mjs";
import { stremioSwift } from "../ios.mjs";

const read = (rel) => (existsSync(resolve(repoRoot, rel)) ? readFileSync(resolve(repoRoot, rel), "utf8") : "");
const mpv = read("ios/Dxbi/Player/MPV.swift");
const playback = read("ios/Dxbi/Player/Playback.swift");
const playerHost = read("ios/Dxbi/Player/PlayerHost.swift");
const downloads = read("ios/Dxbi/Player/Downloads.swift");
const stremio = stremioSwift();
const link = read("ios/Dxbi/Engine/StremioLink.swift");
const app = read("ios/Dxbi/App.swift");
const navigation = read("ios/Dxbi/UI/Base/Navigation.swift");

/** The code between the braces that follow [start] */
function whole(source, start) {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `no "${start}"`);
  let depth = 0;
  for (let i = source.indexOf("{", from + start.length - 1); i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) {
      return source.slice(from, i + 1);
    }
  }
  return assert.fail(`"${start}" doesn't end`);
}

/** The same without its comments */
const body = (source, start) => whole(source, start).replace(/^\s*\/\/.*$/gm, "").replace(/^\s*(\/\*\*|\*).*$/gm, "");

/** Each of [parts] is in [text], one after the other */
function inOrder(text, ...parts) {
  let at = 0;
  for (const part of parts) {
    const found = text.indexOf(part, at);
    assert.ok(found >= 0, `"${part}" isn't there, or comes too early, in:\n${text}`);
    at = found + part.length;
  }
}

describe("mpv is let go only once nobody uses it", () => {
  test("the handle is only reached through the lock", () => {
    assert.match(mpv, /private var handle: OpaquePointer\? \{\s*lock\.lock\(\)\s*defer \{ lock\.unlock\(\) \}\s*return opened\s*\}/);
    const outside = mpv.replace(whole(mpv, "private var handle: OpaquePointer?"), "").replace(whole(mpv, "func quit()"), "");
    assert.deepEqual(outside.match(/\bopened\b(?!")[^)\n]*/g), ["opened: OpaquePointer?", "opened = mpv"], "the property, and init before anything else runs");
  });

  test("quit: taken away first, ended after both queues, and never on the main thread", () => {
    const quit = body(mpv, "func quit()");
    inOrder(quit, "lock.lock()", "opened = nil", "lock.unlock()", "mpv_set_wakeup_callback(mpv, nil, nil)", "control.async {", "events.async {", "mpv_terminate_destroy(mpv)");
    assert.match(quit, /let events = queue\b/);
    assert.doesNotMatch(quit, /\.sync\b|self\b/);
  });
});

describe("calls and headphones", () => {
  test("both are listened for while a video is open, and not after", () => {
    const watch = body(playback, "private func watchSound()");
    assert.match(watch, /AVAudioSession\.interruptionNotification/);
    assert.match(watch, /AVAudioSession\.routeChangeNotification/);
    assert.match(watch, /RouteChangeReason\.oldDeviceUnavailable/);
    assert.match(body(playback, "private func start()"), /watchSound\(\)/);
    assert.match(body(playback, "func finish("), /for watch in soundWatch \{ NotificationCenter\.default\.removeObserver\(watch\) \}/);
  });

  test("a call pauses it; after, it goes on only if it was playing and iOS says so", () => {
    inOrder(body(playback, "private func soundTaken()"), "guard !mpv.paused else { return }", "mpv.pause()", "cutOff = true");
    inOrder(body(playback, "private func soundBack("), "let was = cutOff", "cutOff = false", "if was, resume, mpv.paused { mpv.play() }");
    assert.match(body(playback, "private func headphonesGone()"), /if !mpv\.paused \{ mpv\.pause\(\) \}/);
  });

  test("the app's sound is switched on again before it plays, from wherever Play was pressed", () => {
    inOrder(body(mpv, "func play()"), "beforePlay?()", "property(\"pause\", \"no\")");
    inOrder(body(playback, "mpv.beforePlay ="), "cutOff = false", "setActive(true)");
  });
});

describe("one video at a time, and nothing of it after it closes", () => {
  test("the one before ends before another takes its place", () => {
    inOrder(body(stremio, "func handOver("), "playback?.finish(ended: false)", "window.__dxbiIos.active =", "self.playback = playback");
    inOrder(body(stremio, "func play(download item"), "self.playback?.finish(ended: false)", "Playback(payload: payload, stremio: self)", "self.playback = playback");
  });

  test("the artwork can't bring the lock screen's player back", () => {
    assert.match(body(playback, "private func loadArtwork()"), /artworkTask = Task \{ \[weak self\] in/);
    inOrder(body(playback, "private func nowPlaying()"), "guard !closing else { return }", "nowPlayingInfo = info");
    inOrder(body(playback, "func finish("), "closing = true", "artworkTask?.cancel()", "clearRemoteCommands()");
  });

  test("a player that can't come on screen ends the video", () => {
    const present = body(playerHost, "private static func present(");
    assert.match(present, /guard tries < 40 else \{ return playback\.finish\(ended: false, error: "[^"]+"\) \}/);
    const [before, after] = present.split("top.present(host, animated: true) {");
    assert.equal(before.match(/\breturn\b/g).length, 3, "not shown any more, ended, or waiting: no other way out");
    assert.match(after, /^\s*guard shown === host else \{ return \}/, "gone while it came up: it doesn't turn the app sideways");
  });

  test("a download keeps its place while it plays, and nothing else happens to it then", () => {
    inOrder(body(playback, "private func keepPlace("), 'if let id = payload.text("offline")', "Downloads.shared.reached(id", "stremio?.progress(");
    for (const part of ["private func tick()", "func flushProgress()"]) assert.match(body(playback, part), /keepPlace\(/);
    assert.doesNotMatch(body(downloads, "func reached("), /applyAutoDelete|watchedAt/);
    assert.match(app, /if phase == \.background \{ stremio\.playback\?\.flushProgress\(\) \}/);
  });

  test("a download doesn't start while the profile changes, nor unchecked on a kids profile", () => {
    const play = body(stremio, "func play(download item");
    assert.match(play, /func stillValid\(\) -> Bool \{\s*veraSwitchDepth == 0 &&/);
    assert.match(play, /case \.playOffline: if kidsNow \{ return show\(Self\.adultVerify\) \}/);
  });
});

describe("downloads belong to the account that made them", () => {
  test("only their own are listed and played", () => {
    assert.match(downloads, /private var all: \[Item\]/);
    assert.match(downloads, /var items: \[Item\] \{ all\.filter \{ owns\(\$0\) \} \}/);
    assert.match(downloads, /func owns\(_ item: Item\) -> Bool \{ item\.account == nil \|\| item\.account == account \}/);
    assert.match(body(downloads, "func playback("), /guard owns\(item\), item\.state == \.done/);
    assert.match(body(stremio, "func play(download item"), /Downloads\.shared\.owns\(item\) else \{ return \}/);
  });

  test("the owner is kept with the download, and one from before goes to the first account signed in", () => {
    assert.match(body(downloads, "private func load()"), /account: o\["account"\] as\? String/);
    assert.match(body(downloads, "private func save("), /"account": item\.account \?\? NSNull\(\)/);
    assert.match(body(downloads, "func add("), /state: \.downloading, account: account\)/);
    const set = body(downloads, "func setAccount(");
    inOrder(set, "if all[i].account == nil {", "guard !id.isEmpty else { continue }", "all[i].account = id");
    inOrder(set, "!owns(all[i]), all[i].state == .downloading", "stop(all[i].id)", ".failed");
    assert.doesNotMatch(set, /removeItem|remove\(/, "no file goes");
  });

  test("the same stream in two accounts is two downloads", () => {
    assert.match(body(downloads, "func add("), /all\.contains \{ \$0\.id == plain \} \? own : plain/);
  });

  test("they follow the account the page says is signed in, and the sign-out at once", () => {
    const apply = body(stremio, "private func apply(");
    assert.match(apply, /if !signedIn \{ Downloads\.shared\.setAccount\(""\) \}\s*else if let id = nextAccount\?\.accountId, !id\.isEmpty \{ Downloads\.shared\.setAccount\(id\) \}/);
    assert.match(body(stremio, "func signOut()"), /Downloads\.shared\.setAccount\(""\)/);
  });
});

describe("accounts", () => {
  test("a guest's things don't go along into the account they sign in to", () => {
    inOrder(body(stremio, "private func apply("), "signedIn && !nextKey.isEmpty && prevKey.isEmpty && ready {", "veraClearAccountState(signingOut: false)", "needsReload = true", "if !signedIn {");
  });

  test("a sign-out is saved first, and kept over a restart", () => {
    inOrder(body(stremio, "func signOut()"), 'cache.set(true, forKey: "signingOut")', "veraSigningOut = true", "veraClearAccountState(signingOut: true)", "veraFinishSignOut()");
    inOrder(body(stremio, "    init()"), 'veraSigningOut = cache.bool(forKey: "signingOut")', 'apply("ctx"');
  });

  test("a signed-in account isn't taken meanwhile; no one signed in ends it, cleared once more (heldSignOut)", () => {
    inOrder(body(stremio, "private func apply("), 'if veraSigningOut, field == "ctx", !data.bool("signedIn") { veraSignedOut() }', "if veraSigningOut { return }", "cache.set(");
    inOrder(body(stremio, "private func veraSignedOut()"), "veraSigningOut = false", "veraClearAccountState(signingOut: true)", 'cache.removeObject(forKey: "signingOut")');
    assert.equal(stremio.match(/veraSigningOut = false/g).length, 2, "the property, and the page's own word");
  });

  test("the page is asked until it has, before anything of the account loads", () => {
    inOrder(body(stremio, "private func veraFinishSignOut()"), "while veraSigningOut, ready {", 'dx("phone.veraSignOut")', 'ask("signOut")', "addingTimeInterval(10)");
    inOrder(body(stremio, "private func started()"), "Self.parked", "await veraFinishSignOut().value", "refreshExtras()", "loadHome()");
  });

  test("signing in and going on without an account wait for it", () => {
    assert.match(body(stremio, "func veraSignOutSettled()"), /addingTimeInterval\(20\)/);
    for (const [start, then] of [["func signIn(email", 'ask("signIn"'], ["func continueAsGuest()", "phone.veraContinueAsGuest"]]) {
      inOrder(body(stremio, start), "guard await veraSignOutSettled() else { return Self.signOutPending }", then);
    }
  });
});

describe("stremio:// links", () => {
  test("only an addon's manifest over https, or a title", () => {
    const fn = body(link, "static func read(");
    inOrder(fn, 'url.scheme?.lowercased() == "stremio"', "parts.user == nil, parts.password == nil", '.hasSuffix("/manifest.json")', 'parts.scheme = "https"', "NetGuard.webURL(");
    assert.match(fn, /isWord\(path\[1\]\), isWord\(path\[2\]\)/);
    assert.match(read("ios/project.yml"), /CFBundleURLSchemes:\s*- stremio/);
  });

  test("the app takes them, and nothing installs without the viewer's tap, nor on a kids profile", () => {
    assert.match(app, /\.onOpenURL \{ openLink\(\$0\) \}/);
    assert.doesNotMatch(body(app, "private func openLink("), /install\(/);
    inOrder(body(app, "private func askAddon("), "guard stremio.viewer?.kids == false", "AddonPrompt.ask(address)", "guard install, stremio.viewer?.kids == false else { return }", "stremio.install(link: address)");
    assert.equal(app.match(/\.install\(/g).length, 1);
    assert.match(body(app, "static func ask("), /title: "Install", style: \.default\) \{ _ in answer\(true\) \}/);
    assert.match(body(app, "private var addonDue"), /guard quiet, news == nil, stremio\.ready, stremio\.viewer != nil/);
  });

  test("a title opens on Home", () => {
    inOrder(body(app, "private func openLink("), "stremio.pendingTitle = TitleRef(type: type, id: id)", "tab = .home");
    assert.match(app, /Stack\(opened: Binding\(get: \{ stremio\.pendingTitle \}/);
    assert.match(navigation, /path\.append\(\.title\(ref\)\)/);
  });
});
