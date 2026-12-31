import { veraDiaryContract } from "./contract.js";
import { veraFinished } from "./finished.js";

// Turns playback into diary lines.
//
// createDiaryRecorder(host, parts). The second and third are window.__dxbi methods too (PLUGIN_PLAYBACK_API.diagnostics);
// what window.__dxbi.diaryStart is told comes through plays.js.
//   diaryStart({ playbackId, metaId, type, name, videoId, season, episode, viewer, veraAdult, streamMarked, streamStub,
//               streamStubCut, from })
//     Playback was handed to a player. Saves the open session, so a WebView restart before the first tick can still
//     build the line. viewer is the one it started for, never the current one later on. streamMarked is
//     veraStreamAdultMarked's answer, when it is the same whatever the title turns out to be or the title's meta was ready;
//     else streamStub has what of its names holds a marker (STUB_CHARS). A name that didn't fit sets streamStubCut: if
//     what was kept has no marker in it, the line stays "legacy". The stub is added to the line's streamStubs, never put
//     over an earlier one: each stream a line was played from is checked, and one marked stream marks the line. More than
//     STUBS of them: the last one kept is marked cut. veraAdult is only ever told as true, and the line waits as
//     classPending until the title's details are there. from: the addresses of the addons that gave the stream and the title.
//     An 18+ one marks the line. When nobody can say in ANSWER_MS, or there is no address, it stays "legacy".
//   diaryProgress({ playbackId, timeMs, durationMs, playedMs })
//     playedMs: what this playback has really played so far. When it is less than before, its counter started again.
//     Ignored after that playbackId was closed.
//   diaryClose({ playbackId, timeMs, durationMs, playedMs, ended, creditsAt, finished, resumed, veraAdult, streamMarked, retry })
//     finished is veraFinished's answer. retry: a retry or quality switch, so the line stays open JOIN_MS for the next
//     playbackId of the same video and viewer. That one's entry takes the place of the old open:<playbackId> in one write.
//     resumed: restored after a WebView restart; playedMs is then the player's own count, of the whole playback.
//   flush() -> void
//     Saves the open session on this device. It is saved every 30 seconds while it plays too: nothing flushes on the web TV
//     app, or while mpv or VLC plays on Windows. Never uploads, never throws, and returns before it is saved.
//     store.patchSession answers:
//       "saved"    open:<playbackId> notes that the line was saved (again), and is only taken away once the line is closed.
//       "refused"  nothing is lost and nothing new starts. The line and its open:<playbackId> stay as they are, and the next
//                  flush saves all of it, since a save always has the whole session. A closed line keeps its entry too, for
//                  the next flush or closeStale. Only when the account isn't the one the session started under any more is
//                  the session dropped (reset).
//       "over"     the line was deleted, found 18+ or taken by a Delete all, here or on another device. Playback goes on, so
//                  a new line starts at that moment, for the same playbackId and viewer: its own start and so its own id,
//                  only what is played from then on, and the streamStubs and labels of the old one. Its class is that of the
//                  row under rawAgain(the old raw id), if there is one (the title was found 18+), else the old one's. It is
//                  saved in open:<playbackId> before anything else, and it too exists from MIN_WATCH_SECONDS on. When
//                  diaryClose or closeStale saved the line, nothing starts, and the entry goes.
//     What is told goes one after the other, so an answer is always for the line as it is.
//     Accepted: when the stream wasn't checked, a lookup that makes the row clean while it still plays is undone by the next
//     save, and the line waits for the next lookup.
//     When a stream turns out to be marked after the line was saved as clean, the save makes the row "legacy" at most
//     (store.js, Class), so the recorder calls store.reclassify after it, with "adult". The next save is "over" then. The
//     entry keeps that the line was marked, so an app killed in between does it at the next flush or closeStale.
//     Accepted: that viewing is then two lines on this device, with the time split between them, and counts as two.
//   A page behind the player goes to sleep: after five minutes Android's WebView still runs what the player tells it, but the
//     database and the timers stand still until the page is seen again, so nothing told is saved. Once the first of it has
//     waited for BEHIND_MS, all that waits is noted in localStorage, which does answer. A page that finds such a note at its
//     start (the app was closed meanwhile) does what it says before anything else (WatchDiarySpec, last_is_enough). It can have
//     been closed after the page had done some of it: an entry keeps what of the note it has (has: page -> number, saved with
//     the entry), and nothing is done twice (done_again). One that is over leaves { gone } behind for a day: localStorage can
//     be seconds late on the disk, so a note can come back after it was cleared.
//   deleted(viewers, until = now) -> Promise<void>
//                  Delete all, here or on another device: what is kept of sessions from before it goes too, with its titles.
//                  What plays goes on in a new line.
//   closeStale() -> Promise<void>
//     At startup: closes open sessions older than JOIN_MS, by their last saved tick. Their entry stays for a day: Android can
//     close Vera while a paused video waits in the background, and what is played after that goes on in the same line. Then it
//     looks up the titles of lines that wait for their class (at most RECLASSIFY_PER_LAUNCH).
//   reset() -> void      account switch: what plays now belongs to the account that left
//   idle() -> Promise<void>      once everything told so far is done
// A line exists from MIN_WATCH_SECONDS on, joined time included. Its numbers are rounded to whole ones. Nothing is
// recorded while Watch stats is off. Its cast, year and class come from one lookup, once it exists.
// Answers are always undefined: nothing in playback may wait for the diary.
export function createDiaryRecorder(host, parts) {
  const C = veraDiaryContract, { MIN_WATCH_SECONDS, JOIN_MS, GAVE_UP_MS, STUBS, STUB_CHARS, NAME_CHARS } = C.NUMBERS;
  const DAY = 86400000, MISSED_MS = 30000, SAVE_MS = 30000, ANSWER_MS = 5000, BEHIND_MS = 10000, NOTE = "dxbi.diaryTold";
  const open = new Map(); // playbackId → what open:<playbackId> keeps (fresh, below)
  let changed = new Set(), over = new Set(), missed = new Map(), asked = new WeakMap();
  let era = 0, told = Promise.resolve(), savedAt = 0;
  let waiting = [], notedAt = null; // what was told and isn't done yet
  let left = null; // … to the page before this one; null: not looked at yet
  const page = Math.random().toString(36).slice(2);
  let count = 0; // of what this page was told

  const on = () => !!host.settings()?.watchStats;
  // One after the other, each with the time it was told at
  const then = (body, at = host.now()) => {
    const mine = era, alive = () => era === mine;
    if (!left) {
      const kept = noteOf();
      left = Array.isArray(kept?.told) && kept.account === parts.store.account() ? kept.told : [];
      if (left.length) then((_at, still) => catchUp(still));
    }
    told = told.then(() => (alive() ? body(at, alive) : null)).catch((error) => host.log("diary: the recorder:", error?.name, error?.message));
    return told;
  };

  const noteOf = (value) => {
    try {
      const storage = host.localStorage();
      if (value === undefined) return JSON.parse(storage?.getItem(NOTE) ?? "null");
      if (value) storage?.setItem(NOTE, JSON.stringify(value));
      else storage?.removeItem(NOTE);
    } catch (error) { host.log("diary: what waits isn't noted:", error?.name); }
    return null;
  };
  const note = (at) => {
    notedAt = at;
    // Of a playback's ticks only the last one: each has the whole count, and so has a close, mostly
    const later = new Set(), list = [...waiting].reverse().filter(({ what, about: { playbackId, playedMs } }) => {
      if (what === "progress" && later.has(playbackId)) return false;
      if (what === "start") later.delete(playbackId);
      else if (number(playedMs) !== null) later.add(playbackId);
      return true;
    });
    noteOf({ account: parts.store.account(), told: [...left || [], ...list.reverse()] });
  };
  const tell = (what, about) => {
    const mine = era, one = { what, about, counts: on(), at: host.now(), page, n: ++count }, body = doing[what](about, one);
    waiting.push(one);
    if (Math.abs(one.at - waiting[0].at) >= BEHIND_MS && (what !== "progress" || notedAt === null || Math.abs(one.at - notedAt) >= SAVE_MS)) note(one.at);
    then(body, one.at).then(() => {
      if (era !== mine) return;
      waiting.shift();
      if (waiting.length || notedAt === null) return;
      // The note goes once all of it is saved
      then((_at, alive) => saveOpen(alive)).then(() => {
        if (era !== mine || waiting.length || changed.size) return;
        notedAt = null;
        if (!left.length) noteOf(null);
      });
    });
  };
  /** That it has this one. A playback can be told of by a few pages, one after the other. */
  const has = (one, { page: from, n }) => { one.has = Object.fromEntries([...Object.entries(one.has || {}).filter(([key]) => key !== from).slice(-3), [from, n]]); };
  /** What an earlier page was told and didn't get to. */
  const catchUp = async (alive) => {
    const list = left.filter((one) => Object.hasOwn(doing, one?.what) && one.about?.playbackId && Number.isFinite(one.at));
    const ids = new Set(list.map((one) => one.about.playbackId));
    // (as they were saved: the count is the one of that page)
    const kept = new Map(await parts.store.sessions());
    for (const [id, one] of kept) if (ids.has(id) && !one.closed && !one.retry) open.set(id, one);
    for (const one of list) {
      if (!alive()) return;
      const id = one.about.playbackId, entry = open.get(id) || kept.get(id);
      if (!entry?.gone && !(entry?.has?.[one.page] >= one.n)) await doing[one.what](one.about, one)(one.at, alive);
    }
    await saveOpen(alive);
    if (!alive()) return;
    for (const id of ids) { open.delete(id); over.delete(id); }
    missed.clear();
    const failed = [...ids].some((id) => changed.has(id)); // (then the next page tries again)
    changed = new Set([...changed].filter((id) => !ids.has(id)));
    if (failed) return;
    left = [];
    if (notedAt === null) noteOf(null);
  };

  // ---- What is known of a line ----

  const rawOf = (one) => C.rawSession(one.device, one.start, one.titleId, one.season, one.episode);
  // unsure: a stream whose name was cut had no marker in what was kept
  const classOf = (one) => (one.title === "adult" || one.marked ? "adult" : one.title !== "clean" || one.stubs.length || one.unsure ? "legacy" : "clean");
  const addStub = (one, text, cut) => {
    if (typeof text !== "string" || (!text && !cut)) return;
    const stub = { text: text.slice(0, STUB_CHARS), ...((cut || text.length > STUB_CHARS) && { cut: true }) };
    if (one.stubs.some((had) => had.text === stub.text && !!had.cut === !!stub.cut)) return;
    if (one.stubs.length < STUBS) one.stubs = [...one.stubs, stub];
    else one.stubs = [...one.stubs.slice(0, -1), { ...one.stubs[one.stubs.length - 1], cut: true }];
  };
  /** What a start or a close says of the title and the stream. */
  const heard = (one, id, { veraAdult, streamMarked, streamStub, streamStubCut }, fromAdult = false) => {
    if (veraAdult === true) one.title = "adult";
    if (fromAdult) one.marked = true;
    else if (fromAdult === null) one.unsure = true;
    if (typeof streamMarked === "boolean") {
      if (streamMarked) one.marked = true;
      // This playback's stream was judged after all
      if (one.waits?.id === id) one.stubs = one.stubs.filter((stub) => stub.text !== one.waits.text);
      delete one.waits;
    } else if (typeof streamStub === "string") {
      if (one.stubs.length < STUBS && !one.stubs.some((stub) => stub.text === streamStub)) one.waits = { id, text: streamStub.slice(0, STUB_CHARS) };
      addStub(one, streamStub, streamStubCut);
    }
  };
  /** By the title's details: its class with these streams, or null when they don't say. */
  const judge = (meta, stubs, videoId) => {
    const title = host.adultTitleClass(meta);
    if (title === "unknown") return null;
    const marked = title !== "adult" && stubs.some((stub) => host.streamAdultMarked({ title: stub.text }, meta, videoId || ""));
    return { title, marked, unsure: !marked && title !== "adult" && stubs.some((stub) => stub.cut) };
  };
  const nameOf = (name) => (typeof name === "string" ? Array.from(name).slice(0, NAME_CHARS).join("") : "");
  const learn = (one, meta) => {
    one.facts = parts.metaFetch.facts(meta);
    one.name ||= nameOf(meta.name);
    const said = judge(meta, one.stubs, one.videoId);
    if (!said) return;
    if (one.title !== "adult") one.title = said.title;
    one.marked ||= said.marked;
    one.unsure ||= said.unsure;
    one.stubs = [];
    delete one.waits;
  };

  // ---- Saving ----

  const secondsOf = (one) => Math.round(one.sum / 1000);
  const fieldsOf = (one) => ({
    titleId: one.titleId, ...(one.videoId && { videoId: one.videoId }), ...(one.season !== null && { season: one.season, episode: one.episode }),
    type: one.type, name: one.name, day: one.day, start: one.start, end: Math.max(one.start, one.end), seconds: secondsOf(one),
    ...(one.durationMs > 0 && { duration: Math.round(one.durationMs / 1000) }), ...one.facts,
    finished: one.finished, source: "vera", adult: classOf(one), ...(one.stubs.length && { streamStubs: one.stubs }),
  });
  /** The line, when there is enough of it: "saved", "over", "refused", or "short". */
  const saveLine = async (one, alive) => {
    if (secondsOf(one) < MIN_WATCH_SECONDS) return "short";
    const raw = rawOf(one), adult = classOf(one);
    const answer = await parts.store.patchSession(one.viewer, raw, fieldsOf(one), { again: one.saved });
    if (answer !== "saved" || !alive()) return answer;
    const first = !one.saved;
    one.saved = true;
    // (the old stats go on counting it too: next to the diary only what they had before it says something)
    host.stats().veraCutover(one.viewer, one.day, one.before);
    one.before = null;
    // A save never makes a row's class cleaner, and "adult" is reclassify's to write
    if (adult === "adult" || one.unsure || (!first && one.said !== adult)) {
      // (not saved: this line isn't done, or an 18+ one would stay on the server)
      if (!(await parts.store.reclassify(one.viewer, raw, adult))) return "refused";
      if (alive()) one.said = adult;
    } else one.said = adult;
    return answer;
  };
  /** The line is over and playback isn't: a new one from here on. */
  const startOver = async (id, one, alive, after = one.start) => {
    const again = await parts.store.get(one.viewer, C.rawAgain(rawOf(one)));
    if (!alive()) return;
    if (again?.adult === "adult") one.title = "adult";
    const start = Math.max(host.now(), after + 1);
    Object.assign(one, { start, end: start, day: host.dayKey(new Date(start)), sum: 0, saved: false, said: null, finished: false, before: null });
    await parts.store.saveSession(id, one);
  };
  const trace = (one) => ({ viewer: one.viewer, at: host.now(), closed: true, gone: true });
  const forget = (id, one) => { open.delete(id); changed.delete(id); return parts.store.saveSession(id, one ? trace(one) : null); };
  /** One that closed. It goes once its line is kept, or there is none. */
  const finish = async (id, one, alive) => {
    one.closed = true;
    const answer = await saveLine(one, alive);
    if (!alive()) return;
    if (answer !== "refused") await forget(id, one);
    else {
      changed.add(id);
      await parts.store.saveSession(id, one);
    }
  };
  const saveOpen = async (alive) => {
    savedAt = host.now();
    for (const id of [...changed]) {
      const one = open.get(id);
      changed.delete(id);
      if (!one) continue;
      if (one.closed) { await finish(id, one, alive); continue; }
      const answer = await saveLine(one, alive);
      if (!alive()) return;
      if (answer === "refused") changed.add(id);
      if (answer === "over") {
        if (one.retry) await forget(id, one);
        else await startOver(id, one, alive);
      } else await parts.store.saveSession(id, one);
      if (!alive()) return;
    }
  };

  // ---- The title's details ----

  const ask = (id, one) => {
    if (one.facts || secondsOf(one) < MIN_WATCH_SECONDS) return;
    const had = asked.get(one) || { times: 0, going: false };
    if (had.going || had.times >= 2) return;
    asked.set(one, { times: had.times + 1, going: true });
    parts.metaFetch.meta(one.type, one.titleId, { why: "record" }).then((meta) => then(async (_at, alive) => {
      asked.set(one, { times: had.times + 1, going: false });
      if (!meta || one.joined) return;
      learn(one, meta);
      if (open.get(id) === one) { changed.add(id); await saveOpen(alive); }
      else if (one.saved && await saveLine(one, alive) === "refused" && alive()) { // (closed meanwhile)
        delete one.rest;
        one.closed = true;
        await parts.store.saveSession(id, one); // (18+ after all, perhaps: the next start tries again)
      }
    })).catch((error) => host.log("diary: a title's details:", error?.name));
  };

  // ---- What is told ----

  /** Whether an 18+ addon gave it; null when nobody could say. What is told after it waits, with the time it was told at. */
  const adultOf = async (from) => {
    if (from === undefined) return false;
    if (!from.length) return null;
    let timer;
    const late = new Promise((resolve) => {
      // (a page that slept: the timer is long due when it wakes, and the answer didn't have its time yet)
      const wait = (since) => { timer = setTimeout(() => (host.now() - since > 2 * ANSWER_MS ? wait(host.now()) : resolve(null)), ANSWER_MS); };
      wait(host.now());
    });
    const said = await Promise.race([(async () => host.adultAddons(from))().catch(() => null), late]);
    clearTimeout(timer);
    return typeof said === "boolean" ? said : null;
  };

  const number = (value) => (Number.isFinite(value) && value >= 0 ? value : null);
  const same = (one, other) => one.viewer === other.viewer && C.videoOf(one) === C.videoOf(other);

  /** The session of a playback, also of one that began before the page restarted. */
  const find = async (id, at) => {
    if (over.has(id)) return null;
    if (open.has(id)) return open.get(id);
    if (missed.has(id) && Math.abs(at - missed.get(id)) < MISSED_MS) return null;
    const kept = await parts.store.meta(`open:${id}`);
    if (!kept || kept.closed || kept.retry) { missed.set(id, at); return null; }
    kept.played = 0; // (the page's count began again with it)
    delete kept.rest;
    open.set(id, kept);
    return kept;
  };
  const tick = (id, one, at, { timeMs, durationMs, playedMs, resumed }, counts) => {
    const played = number(playedMs);
    if (played !== null) {
      const more = resumed ? Math.max(0, played - one.own) : played >= one.played ? played - one.played : played;
      one.played = played;
      one.own += more;
      if (counts && more > 0) {
        one.sum += more;
        one.end = Math.max(one.end, at);
      }
    }
    if (number(timeMs) !== null) one.timeMs = Math.round(timeMs);
    if (number(durationMs)) one.durationMs = Math.round(durationMs);
    one.at = at;
    changed.add(id);
  };
  const fresh = (session, at) => {
    const whole = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null), text = (value) => (typeof value === "string" ? value : "");
    const [season, episode] = [whole(session.season), whole(session.episode)], numbered = season !== null && episode !== null;
    return {
      viewer: session.viewer, device: host.stats().device(), titleId: session.metaId, type: session.type,
      name: nameOf(session.name),
      videoId: text(session.videoId) === session.metaId ? "" : text(session.videoId),
      season: numbered ? season : null, episode: numbered ? episode : null,
      start: at, end: at, day: host.dayKey(new Date(at)),
      sum: 0,               // ms played in this line, joined ones too
      own: 0, played: 0,    // … by this playbackId, and its count at the last tick
      timeMs: 0, durationMs: 0, finished: false,
      title: "unknown", marked: false, unsure: false, stubs: [], facts: null,
      saved: false, said: null, // whether the line is in the store, and as what class
      before: session.before ?? null, // the old stats' titles when it began (legacy.js, veraBefore)
      at,
    };
  };

  // What each of the three does, in its turn. at: when it was told. noted: what tell knows of it
  const doing = {
    start(session, noted) {
      const answer = adultOf(session.from);
      return async (at, alive) => {
        const id = session.playbackId, adult = await answer, there = await find(id, at);
        if (over.has(id) || !alive()) return;
        if (there) { heard(there, id, session, adult); has(there, noted); changed.add(id); return; }
        const next = fresh(session, at);
        // A retry, another quality, the TV, or the page came back with a new playback: the line goes on
        const kept = new Map(await parts.store.sessions());
        for (const [key, one] of open) kept.set(key, one);
        if (!alive()) return;
        const [before, old] = [...kept].filter(([key, one]) => key !== id && !one.closed && !one.rest && same(one, next) && Math.abs(at - one.at) <= JOIN_MS)
          .sort(([, a], [, b]) => b.at - a.at)[0] || [];
        const one = old ? { ...old, own: 0, played: 0, at } : next;
        delete one.retry;
        delete one.waits;
        heard(one, id, session, adult);
        has(one, noted);
        if (old) {
          old.joined = true;
          over.add(before);
          open.delete(before);
          changed.delete(before);
        }
        open.set(id, one);
        await parts.store.saveSession(id, one, before, old && trace(old));
      };
    },
    progress(now, noted) {
      const id = now.playbackId;
      return async (at, alive) => {
        const one = await find(id, at);
        if (!one) return;
        tick(id, one, at, now, noted.counts);
        has(one, noted);
        ask(id, one);
        // (by the clock of now: what waited for an hour is one save, not hundreds)
        if (Math.abs(host.now() - savedAt) >= SAVE_MS) await saveOpen(alive);
      };
    },
    close(end, noted) {
      const id = end.playbackId;
      return async (at, alive) => {
        const one = await find(id, at);
        over.add(id);
        if (!one || !alive()) return;
        tick(id, one, at, end, noted.counts);
        has(one, noted);
        heard(one, id, { veraAdult: end.veraAdult, streamMarked: end.streamMarked });
        one.finished ||= !!end.finished;
        if (end.retry) {
          one.retry = true;
          await saveOpen(alive);
        } else await finish(id, one, alive);
        ask(id, one);
      };
    },
  };

  const self = {
    diaryStart(session) {
      if (!on() || !session?.playbackId || !session.metaId || !session.type || !session.viewer) return;
      tell("start", { ...session, before: host.stats().veraBefore(session.viewer) });
    },
    diaryProgress(now) { if (now?.playbackId) tell("progress", now); },
    diaryClose(end) { if (end?.playbackId) tell("close", end); },
    flush() {
      if (changed.size || waiting.length) then((_at, alive) => saveOpen(alive));
    },
    closeStale() {
      return then(async (at, alive) => {
        for (const [id, one] of await parts.store.sessions()) {
          if (!alive()) return;
          const age = Math.abs(at - one.at);
          if (one.gone) {
            if (age > DAY && !left.length) await parts.store.saveSession(id, null);
            continue;
          }
          if (open.has(id) || (age <= JOIN_MS && !one.closed)) continue; // (closed: only its save failed)
          if (age > GAVE_UP_MS) { await parts.store.saveSession(id, null); continue; }
          if (!one.rest) {
            // (a close was told, a retry's too)
            if (!one.closed && !one.retry) one.finished ||= veraFinished(one.timeMs, one.durationMs, false, null, []);
            const answer = await saveLine(one, alive);
            if (answer === "refused" || !alive()) continue;
            ask(id, one);
            if (answer === "over") { await parts.store.saveSession(id, trace(one)); continue; }
            one.rest = true;
            await parts.store.saveSession(id, one.closed || one.retry || age > DAY ? trace(one) : one);
          } else if (age > DAY) await parts.store.saveSession(id, null);
        }
        if (alive()) checkPending(alive).catch((error) => host.log("diary: the lines without a class:", error?.name));
      });
    },
    deleted(viewers, until = host.now()) {
      return then(async (_at, alive) => {
        const kept = new Map(await parts.store.sessions());
        for (const [id, one] of open) kept.set(id, one);
        for (const [id, one] of kept) {
          if (!alive()) return;
          if (!viewers.includes(one.viewer) || one.start > until) continue;
          if (open.has(id) && !one.closed && !one.retry) await startOver(id, one, alive, until);
          else {
            one.joined = true; // (a title's lookup that is on its way doesn't write it back)
            await forget(id);
          }
        }
      });
    },
    idle() { return told; },
    reset() {
      era++;
      open.clear();
      [changed, over, missed, asked, waiting, notedAt, left] = [new Set(), new Set(), new Map(), new WeakMap(), [], null, []];
      noteOf(null);
    },
  };

  // Not in the line of what is told: these lookups can take minutes
  async function checkPending(alive) {
    const titles = new Map();
    for (const row of await parts.store.pending()) {
      if (!row.titleId) continue;
      const key = `${row.type} ${row.titleId}`;
      titles.set(key, [...(titles.get(key) || []), row]);
    }
    // From anywhere in the list, or titles that nobody knows would take every turn
    const list = [...titles.values()], from = Math.floor(Math.random() * list.length);
    for (const rows of [...list.slice(from), ...list.slice(0, from)].slice(0, parts.metaFetch.budget("reclassify"))) {
      if (!alive()) return;
      const meta = await parts.metaFetch.meta(rows[0].type, rows[0].titleId, { why: "reclassify" });
      if (!meta || !alive()) continue;
      await then(async () => {
        const playing = new Set([...open.values()].map(rawOf));
        for (const row of rows) {
          const said = !playing.has(row.rawId) && judge(meta, row.streamStubs || [], row.videoId);
          if (!said) continue;
          const adult = said.title === "adult" || said.marked ? "adult" : said.unsure ? "legacy" : "clean";
          await parts.store.reclassify(row.viewer, row.rawId || row.id, adult);
        }
      });
    }
  }

  // The app goes to the background: what plays is saved, whether or not anything else tells it to
  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("visibilitychange", () => { if (document.hidden) self.flush(); });
  }
  return self;
}
