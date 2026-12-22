// The diary's contract: what one line looks like, its ids, the Worker's /diary API and the numbers every stats module
// uses. Runs in the plugin (all targets) and, as plain script, in the sync Worker, so it is one frozen object and
// adds no other name to either.
//
// THE LINE (on the wire, and in the local store)
//   id          opaque id: hex SHA-256 of the account's salt + the raw id
//   viewer      the viewer the playback started for. The key is [viewer, id]; raw ids hold no viewer
//   titleId     raw title id ("tt1160419", "kitsu:1"), at most 80 bytes
//   videoId     raw video id, series only, at most 120 bytes
//   season, episode
//   type        "movie", "series", …
//   name        at most 100 characters
//   day         local date the session started, "YYYY-MM-DD" ("" for an opinion-only line or an undated estimate)
//   start, end  the recording device's own clock in ms, never changed after the line is made (0 when undated)
//   shift       only on the wire: what to add to start and end to put them on the sender's clock (may be negative).
//               wireLine works it out for every line with a serverStart, this device's own too: its clock may have been
//               put right since. The Worker uses it, and never stores or returns it
//   seconds     time really played
//   duration    the player's length in seconds. Every number on a line is a whole one
//   year, runtime (minutes), cast (3), directors, genres (3)    each may be missing
//   finished    veraFinished's answer (vera/bridge/playback-session.js)
//   opinion, opinionAt    "like", "dislike" or "" (cleared), and when
//   opinionBy, editedBy   the device that wrote that field group, when it isn't `device` (the tie rule needs it). A
//               tombstone has no `device`, so a clear on one always names its own
//   editedAt    when the session fields were last written
//   deletedAt   when the row was deleted. Never removed again, or a late session write would bring the line back
//   device      stats.device() of the device that recorded it
//   source      "vera", "estimated" or "opinion"
//   adult       "clean", "adult" or "legacy" (veraAdultStored); only "clean" lines ever leave the device
// Two rows carry a deletedAt:
//   a tombstone             no titleId and only TOMBSTONE_FIELDS (isTombstone): nothing about what the line was, its class
//                           included. Its opinion can only be a clear newer than the delete, kept so that an older like
//                           can't win later. It stays whatever a Delete all covers, or the line could come back
//   an opinion-only line    source "opinion": a like or dislike newer than the delete brought the row back, without its
//                           session
// The Worker adds, on lines it hands out:
//   seq         its accept order: the pull cursor, and what emptiedSeq is compared with. Never used to merge. Two rows
//               that become one on a device keep the higher
//   serverStart, serverEnd, serverOpinionAt, serverEditedAt, serverDeletedAt    the times in server time; merges compare
//               these. serverStart is the one accepted first. A device keeps them as they are (TIMES, below)
//   madeUnder   the id the line was made under, when that viewer was merged into `viewer` since. The device keeps it (and
//               sets it when it merges two viewers itself), and sends the line under it again: a Delete all belongs to
//               the ids it was pressed for. Two rows of one id that meet in a merge keep the one with the older Delete
//               all, and with equal ones the kept viewer. Not on a tombstone
// `name` and `type` are labels of the title, not part of the merge: from the session when the row has one, else from the
// opinion. Two devices may name one title differently, so a device takes the Worker's.
// Kept on the device, never sent:
//   rawId       so a new salt can re-hash the row. null for a pulled row whose id no candidate matches (rawIdCandidates): a
//               tombstone of a line this device never had, or an opinion that came back on one. A new salt drops such a row;
//               the device that has the raw id sends it, and the rating is on the title's own row too. A pull never takes
//               away a rawId the row has
//   classPending     waiting for a title lookup
//   streamStubs      [{ text, cut? }], one for each stream the line was played from before the title's class was known
//                    (at most 10, 300 characters each). All of them are checked. cut: it didn't fit, so without a marker
//                    in any of them the line stays "legacy" for good
//   rejected    the Worker's reason; the line stays here and is not sent again until something it was refused for can have
//               changed: a newer write to the line, its viewer restored, or a new salt
//   unsent      which parts have a write the Worker hasn't accepted yet: "session", "opinion", "delete" (UNSENT)
//   local       true on a tombstone that is never sent, because no server can have had its line. It goes, for good, when the
//               row meets a clean one, a tombstone without it, or a pulled one; "delete" is unsent then
//
// TIMES ON A DEVICE. A clock can be put right at any moment, so nothing pulled is ever turned into the device's clock and
// kept that way. skew is the server's now - this device's now, from the latest answer (0 before the first).
//   A part's true time is its server… stamp when the row has one, else its own stamp + skew. A session's start: serverStart,
//   else start + skew. Everything that compares times uses these: merges, Delete all, overlaps.
//   A write on this device sets the part's own stamp and takes its server… stamp off (editedAt: serverEditedAt and
//   serverEnd). serverStart stays, whatever is written. An accepted part gets its server… stamp from the answer (store.js,
//   settle), and the next pull brings the Worker's own.
//   Sending: wireLine(line, skew) turns the server… stamps back, with the skew of an answer of the same run (sync.js, run).
//   Still wrong, and accepted: a stamp of this device that no server has seen when the clock is put right.
//
// THE WORKER API: POST /diary, next to /sync (workerTransport().post(PATH, …)), body { v: 1, op, sentAt, … }
//   upload        { lines }              -> { results: [{ id, viewer, status, reason?, seq? }], quota: "ok" | "full" }
//                                           status "accepted" | "rejected" (reason: REJECT) | "full". Tombstones are
//                                           applied even over the quota. A session write to a deleted line is
//                                           "accepted" and changes nothing. viewer is the id the line was made under,
//                                           merged away or not: that id's own deletedAt is the one it is checked against.
//                                           results repeat the viewer as it was sent
//   pull          { cursor }             -> { lines, viewers: [{ viewer, state, stateAt, deletedAt, emptiedSeq, seq }],
//                                           aliases: [{ from, to, emptiedSeq, seq }],
//                                           markers: [{ viewer, device, name, at, seq }],
//                                           cursor, more }. Every changed row has a seq of its own, or a page that ends
//                                           between two equal ones would skip the second. A page is the next changes of all
//                                           four lists together, in seq order, and cursor the last one's. A device applies
//                                           them in that order too, as one list.
//                                           emptiedSeq: the seq of the viewer's last hard delete. It stays after a restore,
//                                           so a device that was away for both still drops what went: that viewer's rows with
//                                           a seq at or before it. A row with a deletedAt leaves its tombstone, and one with
//                                           something unsent stays. On an alias: the same for the rows still held under
//                                           from, dropped before the others are moved; the latest hard delete of any viewer
//                                           that from ended at before
//   deleteAll     { viewers, at? }       -> { deletedAt }  (at: the device's time, for a delete made offline; deletedAt:
//                                           the same in server time). viewers is the list of ids it was pressed for: the
//                                           viewer and every id this device knew was merged into it, fixed at the press
//                                           and the same on every retry. The Worker adds none: an id merged in later, or
//                                           unknown here, keeps its lines. Each listed id's own deletedAt becomes the
//                                           later of the two, and the lines made under it lose the sessions that started
//                                           at or before `at` and the opinions given until then. A newer opinion on an
//                                           older line stays, as an opinion-only line. To a new server each id goes alone,
//                                           with its own time. A tombstone stays but loses a clear given until then
//                                           (accepted: only a like older than that clear, made under an id that was merged in
//                                           and not listed, can come back)
//   rekeyViewer   { from, to }           -> {}             (idempotent; the alias is kept for later uploads). Each moved
//                                           line gets a new seq. Each id keeps its own deletedAt and markers. When two
//                                           devices merge a pair in opposite directions the first one counts: the other
//                                           device pulls that alias and drops its own
//   hideViewer    { viewer }             -> {}             (soft; the Worker deletes 30 days after it heard of it, so a new
//                                           server starts the 30 days over. Hiding a hidden one again keeps the first time.
//                                           Tombstones stay after that, without a clear: they name nothing, and a line
//                                           deleted by hand must not come back with a restored viewer)
//   restoreViewer { viewer }             -> {}             (also after the hard delete: it starts empty then)
//   mark          { viewer, marker, device?, at? } -> { at, first }  (MARKERS; first: this call wrote it). Belongs to the
//                                           id it was set for: a kept viewer's import is done when it and every id merged
//                                           into it are marked
// Every 2xx answer also has { ok: true, v: 1, now, salt }: the server's clock, and the account's salt (made on the first
// call). A salt that differs from the stored one means another server or a pruned account: re-hash and send everything
// again, that is every row held here that wireLine has an answer for (pulled ones and tombstones too), each id's deletedAt,
// the aliases, which viewers are hidden, and the markers.
// An operation without a well-formed viewer (or viewers, from and to) is a 400. Any other status is { error } and, like
// a network error, keeps the lines and retries with backoff.
// Times: anything later than sentAt counts as sentAt; the Worker shifts start, end, opinionAt, editedAt, deletedAt and at
// by (its now - sentAt) and caps them at its now. So sentAt is stamped again on every attempt, and the lines are made for
// it again (wireLine). A line's shift is added to
// its start and end first. A start still later than its sentAt shows a clock that was set back: for an id with a deletedAt
// that session is refused (BEFORE_DELETE), unless the line was accepted before: its first start is the one that counts.
//
// BRIDGE ANSWERS (vera/stats/api.js, the same names on window.__dxbi.phone): DRAFTS until the mockups are approved.
//   statsV3({ v: 3, year?, weekStart })   { v: 3, off?, year, years, watching, totals, chart, topTitles, liked, people,
//                                           genres, decades, habits, dropped, imported?, quota }
//   statsHistory({ page })                { off?, rows: [{ id, type, name, day, lines: [line] }], more }
//   statsStory({ year })                  { year, ready, slides }
//   statsDecadeTitles({ decade })         { items: [{ id, type, name, year }] }
//   statsDeleteLine({ id }), statsSetOpinion({ id, type, kind }), statsHide({ id, hidden }), statsDeleteAll(),
//   statsRemoveImport()                   { ok, reason? }
// Only topTitles, liked, dropped, rows and items hold titles, so only those go through phone.veraKeep.
export const veraDiaryContract = (() => {
  const NUMBERS = Object.freeze({
    LINE_BYTES: 700,
    UPLOAD_LINES: 200,
    PULL_LINES: 2000,
    HISTORY_ROWS: 200,
    QUOTA_BYTES: 20 * 1024 * 1024,        // DIARY_QUOTA_BYTES on the main Worker
    PUBLIC_QUOTA_BYTES: 5 * 1024 * 1024,  // … and on env.public
    SIDE_ROWS: 1000,                      // aliases, viewer records and markers, each, per account
    UPLOAD_EVERY_MS: 2 * 60 * 1000,
    IMPORT_TITLES: 300,                   // per run
    HIDDEN_TITLES: 2000,                  // statsHidden:<viewer>: refuses a new hide; merging two lists may go over it
    POSTER_LOOKUPS: 20,                   // per page open
    META_AT_ONCE: 2,
    META_PER_MINUTE: 30,
    RECLASSIFY_PER_LAUNCH: 20,
    MIN_WATCH_SECONDS: 5 * 60,
    JOIN_MS: 10 * 60 * 1000,              // a retry or restart of the same video continues its line
    GAVE_UP_MS: 7 * 86400000,
    DROPPED_MS: 30 * 86400000,
    HARD_DELETE_MS: 30 * 86400000,        // after hideViewer
    STORY_MIN_WATCHES: 10,
    STORY_FROM: "12-01",
    STORY_TO: "01-15",
    NAME_CHARS: 100,
    TITLE_ID_BYTES: 80,                   // (as JSON) a line with ids this long still fits LINE_BYTES
    VIDEO_ID_BYTES: 120,
    STUB_CHARS: 300,
    STUBS: 10,
    CAST: 3,
    DIRECTORS: 3,
    GENRES: 3,
  });
  const SOURCES = Object.freeze(["vera", "estimated", "opinion"]);
  const OPINIONS = Object.freeze(["like", "dislike", ""]);
  const CLASSES = Object.freeze(["clean", "adult", "legacy"]);
  const MARKERS = Object.freeze({ IMPORT: "import", OPINIONS: "opinions", CUTOVER: "cutover" }); // (cutover: per device)
  const VIEWER_STATES = Object.freeze(["hidden", "restored", "deleted"]);
  const OPS = Object.freeze(["upload", "pull", "deleteAll", "rekeyViewer", "hideViewer", "restoreViewer", "mark"]);
  const REJECT = Object.freeze({
    BAD: "bad-line",
    BIG: "too-big",
    NOT_CLEAN: "not-clean",
    BEFORE_DELETE: "before-delete",
    VIEWER_DELETED: "viewer-deleted",
  });
  const WIRE_FIELDS = Object.freeze([
    "id", "viewer", "titleId", "videoId", "season", "episode", "type", "name", "day", "start", "end", "shift", "seconds",
    "duration", "year", "runtime", "cast", "directors", "genres", "finished", "opinion", "opinionAt", "opinionBy",
    "editedAt", "editedBy", "deletedAt", "device", "source", "adult",
  ]);
  const SERVER_FIELDS = Object.freeze([
    "seq", "serverStart", "serverEnd", "serverOpinionAt", "serverEditedAt", "serverDeletedAt", "madeUnder",
  ]);
  const DEVICE_FIELDS = Object.freeze(["rawId", "classPending", "streamStubs", "rejected", "unsent", "local"]);
  const UNSENT = Object.freeze(["session", "opinion", "delete"]);
  const TOMBSTONE_FIELDS = Object.freeze(["id", "viewer", "deletedAt", "opinion", "opinionAt", "opinionBy"]);
  // A part's own stamp, and the server's for it
  const STAMPS = Object.freeze({ opinionAt: "serverOpinionAt", editedAt: "serverEditedAt", deletedAt: "serverDeletedAt" });

  // Raw ids. There is no parser: title ids hold colons themselves ("kitsu:1").
  const video = (titleId, season, episode) =>
    (season == null || episode == null ? `${titleId}` : `${titleId}:${season}:${episode}`);
  const rawSession = (device, start, titleId, season, episode) => `${device}:${start}:${video(titleId, season, episode)}`;
  const rawImport = (titleId, season, episode) => `import:${video(titleId, season, episode)}`;
  const rawLegacy = (titleId) => `legacy:${titleId}`;
  const rawOpinion = (titleId) => `opinion:${titleId}`;
  // The new id of a line that was deleted on the server for its class (store.js). No device id has a "-", so it can't be
  // another line's. A second time makes one that only this device can rebuild
  const rawAgain = (raw) => `again-${raw}`;

  // The raw ids a pulled line can have been made from; the one whose opaqueId is the line's id is its rawId.
  const rawIdCandidates = (line) => {
    if (!line || !line.titleId) return [];
    const raws = line.source === "opinion" ? [rawOpinion(line.titleId)]
      : line.source === "estimated" ? [rawImport(line.titleId, line.season, line.episode), rawLegacy(line.titleId)]
        : [rawSession(line.device, line.start, line.titleId, line.season, line.episode)];
    return [...raws, ...raws.map(rawAgain)];
  };

  // An empty salt is allowed: a device that never reached a server uses "" and re-hashes when it gets one.
  const opaqueId = async (salt, raw, subtle = crypto.subtle) => {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(`${salt || ""}${raw}`));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  };

  const missing = (v) => v == null;
  const isTombstone = (line) => !missing(line.deletedAt) && missing(line.titleId);

  const lineBytes = (line) => new TextEncoder().encode(JSON.stringify(line)).length;

  // What is sent for a stored line: only wire fields, under the id it was made under, and shortened to fit (cast first,
  // then directors, genres, videoId, name). null: the line may not leave this device. A deleted line is sent as its
  // tombstone, whatever the row still holds, unless an opinion brought it back; a tombstone goes under the row's viewer.
  // skew: the server's clock - this device's (TIMES, above); what has a server… stamp is sent as that time on this clock.
  const wireLine = (line, skew = 0) => {
    if (line.local) return null;
    const out = {};
    const gone = !missing(line.deletedAt) && !(line.source === "opinion" && line.titleId && line.opinion);
    if (!gone && line.adult !== "clean") return null;
    for (const key of gone ? TOMBSTONE_FIELDS : WIRE_FIELDS) if (key !== "shift" && line[key] != null) out[key] = line[key];
    const here = (serverTime) => Math.max(1, serverTime - skew);
    for (const [key, stamp] of Object.entries(STAMPS)) if (out[key] != null && line[stamp]) out[key] = here(line[stamp]);
    if (!gone) {
      out.viewer = line.madeUnder || line.viewer;
      const shift = line.start && line.serverStart ? here(line.serverStart) - line.start : 0;
      if (shift) out.shift = shift;
    }
    if (gone && out.opinion === "") out.opinionBy = line.opinionBy || line.device;
    else if (gone) for (const key of ["opinion", "opinionAt", "opinionBy"]) delete out[key];
    for (const key of ["cast", "directors", "genres", "videoId"]) {
      if (lineBytes(out) <= NUMBERS.LINE_BYTES) return out;
      delete out[key];
    }
    while (out.name && lineBytes(out) > NUMBERS.LINE_BYTES) out.name = Array.from(out.name).slice(0, -1).join("");
    return out;
  };

  // Numbers and ids have a longest form, so the longest line there can be is known to fit
  const whole = (n, max = 9999999999999) => Number.isSafeInteger(n) && n >= 0 && n <= max;
  const amount = (n) => whole(n, 99999999);
  const text = (s, max) => typeof s === "string" && s.length <= max;
  const fits = (s, max) => typeof s === "string" && s !== "" && lineBytes(s) - 2 <= max;
  const names = (list, max) => Array.isArray(list) && list.length <= max && list.every((s) => text(s, 100) && s !== "");
  const deviceId = (s) => typeof s === "string" && /^[a-z0-9]{1,16}$/.test(s);
  const viewerId = (s) => typeof s === "string" && /^[\w-]{1,40}$/.test(s);
  const stubs = (list) => Array.isArray(list) && list.length <= NUMBERS.STUBS && list.every((stub) =>
    stub && text(stub.text, NUMBERS.STUB_CHARS) && (missing(stub.cut) || typeof stub.cut === "boolean"));
  const unsent = (list) => Array.isArray(list) && new Set(list).size === list.length && list.every((part) => UNSENT.includes(part));
  const day = (s) => s === "" || (typeof s === "string" && /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(s));

  const shaped = (l) => {
    if (typeof l.id !== "string" || !/^[0-9a-f]{64}$/.test(l.id) || !viewerId(l.viewer)) return false;
    if ((!missing(l.madeUnder) && !viewerId(l.madeUnder)) || (!missing(l.deletedAt) && !whole(l.deletedAt))) return false;
    if (!missing(l.opinionBy) && !deviceId(l.opinionBy)) return false;
    if (missing(l.opinion) !== missing(l.opinionAt)) return false;
    if (!missing(l.opinion) && (!OPINIONS.includes(l.opinion) || !whole(l.opinionAt))) return false;
    if (isTombstone(l)) {
      return !l.opinion && missing(l.opinion) === missing(l.opinionBy) && missing(l.madeUnder)
        && WIRE_FIELDS.every((key) => missing(l[key]) || TOMBSTONE_FIELDS.includes(key));
    }
    if (!missing(l.local)) return false;
    if (!CLASSES.includes(l.adult) || !deviceId(l.device) || !SOURCES.includes(l.source)) return false;
    if (!missing(l.editedBy) && !deviceId(l.editedBy)) return false;
    if (!missing(l.deletedAt) && !(l.source === "opinion" && l.opinion)) return false;
    if (!whole(l.editedAt)) return false;
    if (!fits(l.titleId, NUMBERS.TITLE_ID_BYTES) || !fits(l.type, 20)) return false;
    if (Array.from(typeof l.name === "string" ? l.name : "").length > NUMBERS.NAME_CHARS || typeof l.name !== "string") return false;
    if (!missing(l.videoId) && !fits(l.videoId, NUMBERS.VIDEO_ID_BYTES)) return false;
    if (missing(l.season) !== missing(l.episode)) return false;
    if (!missing(l.season) && !(amount(l.season) && amount(l.episode))) return false;
    if (!day(l.day) || !whole(l.start) || !whole(l.end) || l.end < l.start || !amount(l.seconds)) return false;
    if (!missing(l.shift) && !(Number.isSafeInteger(l.shift) && (!l.start || (whole(l.start + l.shift) && whole(l.end + l.shift))))) return false;
    if (typeof l.finished !== "boolean") return false;
    for (const key of ["duration", "year", "runtime"]) if (!missing(l[key]) && !amount(l[key])) return false;
    if (!missing(l.cast) && !names(l.cast, NUMBERS.CAST)) return false;
    if (!missing(l.directors) && !names(l.directors, NUMBERS.DIRECTORS)) return false;
    if (!missing(l.genres) && !names(l.genres, NUMBERS.GENRES)) return false;
    // A session has a start and a day; a line that only carries an opinion must carry one
    if (l.source === "vera") return l.start > 0 && l.day !== "";
    return l.source !== "opinion" || !missing(l.opinion);
  };

  // { ok: true } or { ok: false, reason } (REJECT). `upload`: the Worker's reading of a line it was sent, which also
  // refuses fields that must not leave a device, server fields and any class but "clean" (a tombstone has none). A stored
  // row has no shift.
  const validateLine = (line, { upload = false } = {}) => {
    const no = (reason) => ({ ok: false, reason });
    if (!line || typeof line !== "object" || Array.isArray(line)) return no(REJECT.BAD);
    const known = upload ? WIRE_FIELDS : [...WIRE_FIELDS, ...SERVER_FIELDS, ...DEVICE_FIELDS];
    if (!Object.keys(line).every((key) => known.includes(key)) || (!upload && "shift" in line)) return no(REJECT.BAD);
    if (!missing(line.streamStubs) && !stubs(line.streamStubs)) return no(REJECT.BAD);
    if (!missing(line.unsent) && !unsent(line.unsent)) return no(REJECT.BAD);
    if (!shaped(line)) return no(REJECT.BAD);
    if (upload && !isTombstone(line) && line.adult !== "clean") return no(REJECT.NOT_CLEAN);
    if (upload && lineBytes(line) > NUMBERS.LINE_BYTES) return no(REJECT.BIG);
    return { ok: true };
  };

  // The stamp of an opinion write: always newer than the one it replaces. Both on this device's clock: for a row with a
  // serverOpinionAt, previous is serverOpinionAt - skew.
  const nextOpinionAt = (stamp, previous) => Math.max(stamp, (previous || 0) + 1);

  return Object.freeze({
    VERSION: 1, PATH: "/diary", NUMBERS, SOURCES, OPINIONS, CLASSES, MARKERS, VIEWER_STATES, OPS, REJECT,
    WIRE_FIELDS, SERVER_FIELDS, DEVICE_FIELDS, TOMBSTONE_FIELDS, UNSENT,
    rawSession, rawImport, rawLegacy, rawOpinion, rawAgain, rawIdCandidates, opaqueId,
    isTombstone, lineBytes, wireLine, validateLine, nextOpinionAt,
  });
})();
