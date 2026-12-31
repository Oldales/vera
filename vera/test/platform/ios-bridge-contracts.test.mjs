// Contract tests for iOS Swift bridge <-> dxbi-tv.js / dxbi-engine.js (Wave A1-iOS: P2-1, P4-4c, P5-1b, P6-3).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { repoRoot } from "../repo.mjs";
import { stremioSwift as readStremioSwift } from "../ios.mjs";

const read = (rel) => readFileSync(resolve(repoRoot, rel), "utf8");
const stremioSwift = readStremioSwift();
const appSwift = read("ios/Dxbi/App.swift");
const pageSwift = read("ios/Dxbi/Engine/Page.swift");
const tvJs = read("tv/app/src/main/assets/dxbi-tv.js");

function extractParams(source, prefix) {
  const re = new RegExp(`${prefix}\\s*=\\s*\\(([^)]*)\\)\\s*=>`);
  const match = source.match(re);
  assert.ok(match, `expected definition for ${prefix}`);
  return match[1]
    .split(",")
    .map((p) => p.trim().replace(/\s*=.*$/, ""))
    .filter(Boolean);
}

function splitTopLevelArgs(argList) {
  const args = [];
  let depth = 0;
  let current = "";
  for (const ch of argList) {
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    if (ch === "," && depth === 0) {
      args.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) args.push(current.trim());
  return args;
}

function extractSwiftMethod(source, signaturePrefix) {
  const start = source.indexOf(signaturePrefix);
  assert.ok(start >= 0, `expected Swift method starting with ${signaturePrefix}`);
  let brace = source.indexOf("{", start);
  assert.ok(brace >= 0, `expected body for ${signaturePrefix}`);
  let depth = 0;
  for (let i = brace; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`unterminated method body for ${signaturePrefix}`);
}

describe("P2-1: iOS playbackId contract with dxbi-tv.js", () => {
  test("Stremio.swift passes quoted playbackId as 4th arg to tv.onProgress", () => {
    const jsParams = extractParams(tvJs, "tv\\.onProgress");
    assert.equal(jsParams[0], "timeMs");
    assert.equal(jsParams[1], "durationMs");
    assert.equal(jsParams[2], "paused");
    assert.equal(jsParams[3], "playbackId");
    // Allow optional 5th/6th args (e.g. creditsAtSec and/or seek = false)
    assert.ok(jsParams.length >= 4 && jsParams.length <= 6, `unexpected tv.onProgress arity: ${jsParams.join(", ")}`);

    const progressFn = extractSwiftMethod(stremioSwift, "func progress(");
    assert.match(progressFn, /seek:\s*Bool\s*=\s*false/);
    assert.match(progressFn, /Json\.quote\(playback\?\.payload\.string\("playbackId"\)\s*\?\?\s*""\)/);
    const call = progressFn.match(/window\.__dxbiTv\.onProgress\((.*)\)"\)/);
    assert.ok(call, "expected window.__dxbiTv.onProgress(...) call");
    const swiftArgs = splitTopLevelArgs(call[1]);
    assert.equal(swiftArgs.length, 6, `expected 6 args to onProgress (with creditsAtSec=0 and seek), got: ${swiftArgs.join(", ")}`);
    assert.match(swiftArgs[3], /playbackId/);
    assert.match(swiftArgs[5], /seek/);
  });

  test("Stremio.swift passes quoted playbackId as final arg to tv.onPartyTick", () => {
    const jsParams = extractParams(tvJs, "tv\\.onPartyTick");
    assert.deepEqual(jsParams, ["ms", "durationMs", "paused", "buffering", "rate", "playbackId"]);

    const partyFn = extractSwiftMethod(stremioSwift, "func partyTick(");
    assert.match(partyFn, /Json\.quote\(playback\?\.payload\.string\("playbackId"\)\s*\?\?\s*""\)/);
    const call = partyFn.match(/window\.__dxbiTv\.onPartyTick\((.*)\)"\)/);
    assert.ok(call, "expected window.__dxbiTv.onPartyTick(...) call");
    const swiftArgs = splitTopLevelArgs(call[1]);
    assert.equal(swiftArgs.length, jsParams.length, `expected ${jsParams.length} args to onPartyTick, got: ${swiftArgs.join(", ")}`);
    assert.match(swiftArgs[swiftArgs.length - 1], /playbackId/);
  });

  test("Stremio.swift closed() accepts payload override, forwards playbackId in pendingClose, and passes payload on .download/.otherApp", () => {
    // dxbi-tv.js reads c.playbackId from takePendingClose()
    assert.match(tvJs, /closeHandoff\([^)]*c\.hash,\s*c\.playbackId/);

    const closedFn = extractSwiftMethod(stremioSwift, "func closed(");
    assert.match(closedFn, /payload:\s*JSON\?\s*=\s*nil/);
    assert.match(closedFn, /atZero:\s*Bool\s*=\s*false/);
    assert.match(closedFn, /let\s+active\s*=\s*payload\s*\?\?\s*playback\?\.payload/);
    assert.match(closedFn, /"playbackId":\s*active\?\.string\("playbackId"\)\s*\?\?\s*""/);
    assert.match(closedFn, /if\s+atZero\s*\{\s*close\["veraAtZero"\]\s*=\s*true\s*\}/);
    assert.match(closedFn, /window\.__dxbiIos\.pendingClose\s*=/);
    assert.match(closedFn, /window\.__dxbiTv\.playerClosed\(\)/);

    const handOverFn = extractSwiftMethod(stremioSwift, "func handOver(");
    const downloadBlock = handOverFn.slice(handOverFn.indexOf("if target == .download"), handOverFn.indexOf("if target == .otherApp"));
    const otherAppBlock = handOverFn.slice(handOverFn.indexOf("if target == .otherApp"), handOverFn.indexOf("let playback = Playback("));
    assert.match(downloadBlock, /closed\([^)]*payload:\s*payload\)/);
    assert.match(otherAppBlock, /closed\([^)]*payload:\s*payload\)/);
  });
});

describe("P4-4c: iOS MetaDetails defaultVideoId fast-path & Discover guardrail", () => {
  test("Stremio.swift keeps streamsFor = id for canonical movies and sets guessStream: true for non-series non-canonical IDs", () => {
    const canonicalFn = extractSwiftMethod(stremioSwift, "func isCanonicalMovieId(");
    assert.match(canonicalFn, /guard\s+type\s*==\s*"movie"\s+else\s*\{\s*return\s+false\s*\}/);
    assert.match(canonicalFn, /\/tt\\d\+\//);
    assert.match(canonicalFn, /\/tmdb:\\d\+\//);

    const openFn = extractSwiftMethod(stremioSwift, "func open(");
    assert.match(openFn, /let\s+streamsFor\s*=\s*videoId\s*\?\?\s*\(isCanonicalMovieId\(type,\s*id\)\s*\?\s*id\s*:\s*nil\)/);
    assert.match(openFn, /"streamPath":\s*streamsFor\.map\s*\{\s*path\("stream",\s*type,\s*\$0\)\s*\}\s*\?\?\s*NSNull\(\)/);
    assert.match(openFn, /"guessStream":\s*streamsFor\s*==\s*nil\s*&&\s*type\s*!=\s*"series"/);
  });

  test("Guardrail: Stremio.swift keeps CatalogWithFilters (never CatalogWithFiltersSelection)", () => {
    assert.match(stremioSwift, /"model":\s*"CatalogWithFilters"/);
    assert.doesNotMatch(stremioSwift, /CatalogWithFiltersSelection/);
  });
});

describe("P5-1b: iOS Search viewer switch reset", () => {
  test("Stremio.swift resets search = [] on viewer change in refreshExtras and veraOnViewerSwitch", () => {
    const refreshExtrasFn = extractSwiftMethod(stremioSwift, "func refreshExtras()");
    const switchBlockStart = refreshExtrasFn.indexOf("if let whoTag, let prev = veraCacheViewer, whoTag != prev");
    assert.ok(switchBlockStart >= 0, "expected viewer-mismatch reset block in refreshExtras");
    const switchBlockEnd = refreshExtrasFn.indexOf("await loadHome()", switchBlockStart);
    assert.ok(switchBlockEnd > switchBlockStart);
    const switchBlock = refreshExtrasFn.slice(switchBlockStart, switchBlockEnd);
    assert.match(switchBlock, /\bsearch\s*=\s*\[\]/);
    for (const gone of ["library = []", "discover = nil", "details = nil", "pendingSearch = nil"]) assert.ok(switchBlock.includes(gone), gone);

    const onSwitchFn = extractSwiftMethod(stremioSwift, "func veraOnViewerSwitch(");
    assert.match(onSwitchFn, /\bsearchRequestId\s*\+=\s*1/);
    assert.match(onSwitchFn, /\bsearch\s*=\s*\[\]/);

    // P5-1 staleness gating: search() tags request + viewer, and apply("search") verifies both
    const searchFn = extractSwiftMethod(stremioSwift, "func search(_ query: String)");
    assert.match(searchFn, /searchRequestId \+= 1\s+search = \[\]\s+searchLoading = true/);
    assert.match(searchFn, /"veraSearchRequest":\s*reqId/);
    assert.match(searchFn, /"veraSearchViewer":\s*reqViewer/);
    const applyFn = extractSwiftMethod(stremioSwift, "private func apply(");
    assert.match(applyFn, /req\s*>\s*0\s*&&\s*req\s*==\s*searchRequestId\s*&&\s*data\.string\("viewer"\)\s*==\s*currentViewer/);
    assert.match(applyFn, /search = Row\.list\(data\)\s+searchLoading = false/);
    const browse = read("ios/Dxbi/UI/Search/SearchView.swift");
    assert.match(browse, /if old\.id == nil, new\.id != nil, !searched\.isEmpty \{ stremio\.search\(searched\) \}/);
    assert.match(browse, /\.onChange\(of: stremio\.ready\) \{ _, ready in\s+if ready, !searched\.isEmpty \{ stremio\.search\(searched\) \}/);
    assert.doesNotMatch(browse, /stremio\.search\.isEmpty/);
  });
});

describe("Wave A1 review regressions: iOS manual Next, live Seek/atZero, and non-canonical Play", () => {
  const playbackSwift = read("ios/Dxbi/Player/Playback.swift");
  const playerScreenSwift = read("ios/Dxbi/Player/PlayerScreen.swift");
  const mpvSwift = read("ios/Dxbi/Player/MPV.swift");
  const titleViewSwift = read("ios/Dxbi/UI/Title/TitleView.swift");

  test("manual Next defaults ended=false while Up Next card passes ended=true", () => {
    assert.match(playbackSwift, /func playNext\(ended:\s*Bool\s*=\s*false\)\s*\{\s*finish\(ended:\s*ended,\s*next:\s*true\)\s*\}/);
    assert.match(playerScreenSwift, /Button\s*\{\s*playback\.playNext\(\)\s*\}/, "manual Next button keeps ended=false");
    assert.match(playerScreenSwift, /Button\s*\{\s*playback\.playNext\(ended:\s*true\)\s*\}/, "Up Next card passes ended=true");
  });

  test("MPV + Playback propagate explicit seek=true and atZero rewind-to-zero to Stremio bridge", () => {
    const seek = extractSwiftMethod(mpvSwift, "func seek(to seconds: Double)");
    assert.match(seek, /pendingSeek = \(target, Date\(\)\)/);
    assert.match(mpvSwift, /seek\(to: \(pendingSeekTarget \?\? position\) \+ seconds\)/);
    assert.match(mpvSwift, /case MPV_EVENT_PLAYBACK_RESTART:[\s\S]*?mpv_get_property\(handle, "time-pos"[\s\S]*?abs\(target - settled\) < 1[\s\S]*?onSeekSettled\?\(settled\)/);
    assert.match(mpvSwift, /Date\(\)\.timeIntervalSince\(pendingSeek\.requested\) < 5/);
    assert.match(playbackSwift, /mpv\.onSeekSettled =[\s\S]*?keepPlace\(position, duration: mpv\.duration, paused: mpv\.paused \|\| buffering, seek: true\)/);
    assert.match(playbackSwift, /func keepPlace\([\s\S]*?stremio\?\.progress\(position: at, duration: duration, paused: paused, creditsAt: creditsStart \?\? 0, seek: seek\)/);
    assert.match(playbackSwift, /let seekTarget = mpv\.pendingSeekTarget/);
    assert.match(playbackSwift, /let at\s*=\s*\(!ended && error == nil && mpv\.started\)\s*\?\s*\(seekTarget \?\? position\)\s*:\s*position/);
    assert.match(playbackSwift, /let atZero\s*=\s*!ended\s*&&\s*error\s*==\s*nil\s*&&\s*mpv\.started\s*&&\s*at\s*<=\s*0/);
    assert.match(playbackSwift, /stremio\?\.closed\(position:\s*at,\s*duration:\s*length,\s*ended:\s*ended,\s*error:\s*error,\s*next:\s*next,\s*atZero:\s*atZero\)/);
  });

  test("TitleView promotes/matches waitingFor when non-canonical movie resolves defaultVideoId", () => {
    assert.match(titleViewSwift, /private func waitingMatches\(_ c: StreamChoices\) -> Bool/);
    assert.match(titleViewSwift, /\.onChange\(of:\s*details\?\.videoId\)/);
    assert.match(titleViewSwift, /\.onChange\(of:\s*current\?\.videoId\)/);
  });
});

describe("P6-3: iOS foreground phone.veraFreshen & Page.serverAnswers hardening", () => {
  test("Stremio.swift exposes internal func freshen() calling phone.veraFreshen", () => {
    const freshenFn = extractSwiftMethod(stremioSwift, "internal func freshen()");
    assert.match(freshenFn, /await\s+dx\("phone\.veraFreshen"\)/);
  });

  test("App.swift calls stremio.freshen() gated on phase == .active && stremio.ready", () => {
    const start = appSwift.indexOf(".onChange(of: scenePhase");
    assert.ok(start >= 0, "expected scenePhase onChange handler in App.swift");
    const end = appSwift.indexOf(".updateOffer(", start);
    assert.ok(end > start);
    const handler = appSwift.slice(start, end);
    assert.match(handler, /guard\s+phase\s*==\s*\.active\s+else\s*\{\s*return\s*\}/);
    assert.match(handler, /if\s+stremio\.ready\s*\{\s*stremio\.freshen\(\)\s*\}/);
  });

  test("Page.swift serverAnswers requires HTTP 2xx, no redirects, 64 KB cap, and top-level JSON dictionary with values", () => {
    const serverAnswersFn = extractSwiftMethod(pageSwift, "nonisolated static func serverAnswers(");
    assert.match(serverAnswersFn, /NetLoad\.run\(request,\s*\.init\(redirects:\s*nil,\s*limit:\s*64\s*\*\s*1024,\s*seconds:\s*6\)\)/);
    assert.match(serverAnswersFn, /\(200\.\.\.299\)\.contains\(answer\.status\)/);
    assert.match(serverAnswersFn, /JSONSerialization\.jsonObject\(with:\s*answer\.data\)\)\s+as\?\s+\[String:\s*Any\]/);
    assert.match(serverAnswersFn, /json\["values"\]\s+is\s+\[String:\s*Any\]/);
    assert.doesNotMatch(serverAnswersFn, /<\s*500/);
  });
});
