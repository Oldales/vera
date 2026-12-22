// The diary's contract: what one line looks like, its ids, the Worker's /diary API and the numbers every stats module
// uses. Runs in the plugin (all targets) and, as plain script, in the sync Worker, so it is one frozen object and
// adds no other name to either.
//
// THE LINE (on the wire, and in the local store)
//   id          opaque id: hex SHA-256 of the account's salt + the raw id
//   viewer      the viewer the playback started for. The key is [viewer, id]; raw ids hold no viewer
//   titleId     raw title id ("tt1160419", "kitsu:1")
//   videoId     raw video id, series only
//   season, episode
//   type        "movie", "series", …
//   name        at most 100 characters
//   day         local date the session started, "YYYY-MM-DD" ("" for an opinion-only line or an undated estimate)
//   start, end  the device's own clock in ms, never changed after the line is made (0 when undated)
//   seconds     time really played
//   duration    the player's length in seconds
//   year, runtime (minutes), cast (3), directors, genres (3)    each may be missing
//   finished    veraFinished's answer (vera/bridge/playback-session.js)
//   opinion, opinionAt    "like", "dislike" or "" (cleared), and when
//   opinionBy, editedBy   the device that wrote that field group, when it isn't `device` (the tie rule needs it)
//   editedAt    when the session fields were last written
//   deletedAt   when the row was deleted. Never removed again, or a late session write would bring the line back
//   device      stats.device() of the device that recorded it
//   source      "vera", "estimated" or "opinion"
//   adult       "clean", "adult" or "legacy" (veraAdultStored); only "clean" lines ever leave the device
// Two rows carry a deletedAt:
//   a tombstone             no titleId and only TOMBSTONE_FIELDS (isTombstone). Its opinion can only be a clear newer than
//                           the delete, kept so that an older like can't win later
//   an opinion-only line    source "opinion": a like or dislike newer than the delete brought the row back, without its
//                           session
// The Worker adds, on lines it hands out:
//   seq         its accept order. Only a pull cursor, never used to merge
//   serverStart, serverEnd, serverOpinionAt, serverEditedAt, serverDeletedAt    the times in server time; merges compare
//               these. serverStart is the one accepted first
// Kept on the device, never sent:
//   rawId       so a new salt can re-hash the row. null for a pulled row whose id no candidate matches: a tombstone of a
//               line this device never had, or an opinion that came back on one
//   classPending, streamStub    waiting for a title lookup; the stub is at most 300 characters
//   streamStubCut    the stub didn't fit: without a marker in it the line stays "legacy" for good
//   rejected    the Worker's reason; the line stays here and is not sent again
// A pulled row's opinionAt, editedAt and deletedAt are turned into this device's clock when it is stored, so sending it
// again (a new server) shifts them right. start and end stay as they are: the id is made from start.
//
// THE WORKER API: POST /diary, next to /sync (workerTransport().post(PATH, …)), body { v: 1, op, sentAt, … }
//   upload        { lines }              -> { results: [{ id, viewer, status, reason?, seq? }], quota: "ok" | "full" }
//                                           status "accepted" | "rejected" (reason: REJECT) | "full". Tombstones are
//                                           applied even over the quota. A session write to a deleted line is
//                                           "accepted" and changes nothing. viewer is the id the line was made under,
//                                           merged away or not: that id's own deletedAt is the one it is checked against
//   pull          { cursor }             -> { lines, viewers: [{ viewer, state, stateAt, deletedAt, seq }],
//                                           aliases: [{ from, to, seq }], markers: [{ viewer, device, name, at, seq }],
//                                           cursor, more }
//   deleteAll     { viewer, at }         -> { deletedAt }  (at: the device's time, for a delete made offline). Takes the
//                                           sessions that started at or before it and the opinions given until then, for
//                                           the viewer and everyone merged into it. A newer opinion on an older line stays,
//                                           as an opinion-only line
//   rekeyViewer   { from, to }           -> {}             (idempotent; the alias is kept for later uploads). Moved lines
//                                           get a new seq. Each id keeps its own deletedAt and markers
//   hideViewer    { viewer, at? }        -> {}             (soft; the Worker deletes 30 days later. Hiding a hidden one
//                                           again keeps the first time)
//   restoreViewer { viewer }             -> {}             (also after the hard delete: it starts empty then)
//   mark          { viewer, marker, device?, at? } -> { at, first }  (MARKERS; first: this call wrote it). Belongs to the
//                                           id it was set for: a kept viewer's import is done when it and every id merged
//                                           into it are marked
// Every 2xx answer also has { ok: true, v: 1, now, salt }: the server's clock, and the account's salt (made on the first
// call). A salt that differs from the stored one means another server or a pruned account: re-hash and send everything
// again, that is every clean row held here (pulled ones too), each viewer's deletedAt, the aliases, the hidden viewers with
// their times, and the markers.
// Any other status is { error } and, like a network error, keeps the lines and retries with backoff.
// Times: anything later than sentAt counts as sentAt; the Worker shifts start, end, opinionAt, editedAt, deletedAt and at
// by (its now - sentAt) and caps them at its now. So sentAt is stamped again on every attempt. A start later than its
// sentAt shows a clock that was set back: for a viewer with a deletedAt that session is refused (BEFORE_DELETE).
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
    STUB_CHARS: 300,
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
    "id", "viewer", "titleId", "videoId", "season", "episode", "type", "name", "day", "start", "end", "seconds",
    "duration", "year", "runtime", "cast", "directors", "genres", "finished", "opinion", "opinionAt", "opinionBy",
    "editedAt", "editedBy", "deletedAt", "device", "source", "adult",
  ]);
  const SERVER_FIELDS = Object.freeze([
    "seq", "serverStart", "serverEnd", "serverOpinionAt", "serverEditedAt", "serverDeletedAt",
  ]);
  const DEVICE_FIELDS = Object.freeze(["rawId", "classPending", "streamStub", "streamStubCut", "rejected"]);
  const TOMBSTONE_FIELDS = Object.freeze([
    "id", "viewer", "deletedAt", "opinion", "opinionAt", "opinionBy", "device", "source", "adult",
  ]);

  // Raw ids. There is no parser: title ids hold colons themselves ("kitsu:1").
  const video = (titleId, season, episode) =>
    (season == null || episode == null ? `${titleId}` : `${titleId}:${season}:${episode}`);
  const rawSession = (device, start, titleId, season, episode) => `${device}:${start}:${video(titleId, season, episode)}`;
  const rawImport = (titleId, season, episode) => `import:${video(titleId, season, episode)}`;
  const rawLegacy = (titleId) => `legacy:${titleId}`;
  const rawOpinion = (titleId) => `opinion:${titleId}`;

  // The raw ids a pulled line can have been made from; the one whose opaqueId is the line's id is its rawId.
  const rawIdCandidates = (line) => {
    if (!line || !line.titleId) return [];
    if (line.source === "opinion") return [rawOpinion(line.titleId)];
    if (line.source === "estimated") return [rawImport(line.titleId, line.season, line.episode), rawLegacy(line.titleId)];
    return [rawSession(line.device, line.start, line.titleId, line.season, line.episode)];
  };

  // An empty salt is allowed: a device that never reached a server uses "" and re-hashes when it gets one.
  const opaqueId = async (salt, raw, subtle = crypto.subtle) => {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(`${salt || ""}${raw}`));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  };

  const missing = (v) => v == null;
  const isTombstone = (line) => !missing(line.deletedAt) && missing(line.titleId);

  const lineBytes = (line) => new TextEncoder().encode(JSON.stringify(line)).length;

  // What is sent for a stored line: only wire fields, and shortened to fit (cast first, then directors, genres, name).
  // A deleted line is sent as its tombstone, whatever the row still holds, unless an opinion brought it back.
  const wireLine = (line) => {
    const out = {};
    const gone = !missing(line.deletedAt) && !(line.source === "opinion" && line.titleId && line.opinion);
    for (const key of gone ? TOMBSTONE_FIELDS : WIRE_FIELDS) if (line[key] != null) out[key] = line[key];
    if (gone && out.opinion !== "") for (const key of ["opinion", "opinionAt", "opinionBy"]) delete out[key];
    for (const key of ["cast", "directors", "genres"]) {
      if (lineBytes(out) <= NUMBERS.LINE_BYTES) return out;
      delete out[key];
    }
    while (out.name && lineBytes(out) > NUMBERS.LINE_BYTES) out.name = Array.from(out.name).slice(0, -1).join("");
    return out;
  };

  const whole = (n) => Number.isSafeInteger(n) && n >= 0;
  const amount = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  const text = (s, max) => typeof s === "string" && s.length <= max;
  const names = (list, max) => Array.isArray(list) && list.length <= max && list.every((s) => text(s, 100) && s !== "");
  const deviceId = (s) => typeof s === "string" && /^[a-z0-9]{1,16}$/.test(s);
  const day = (s) => s === "" || (typeof s === "string" && /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(s));

  const shaped = (l) => {
    if (typeof l.id !== "string" || !/^[0-9a-f]{64}$/.test(l.id) || typeof l.viewer !== "string" || !/^[\w-]{1,40}$/.test(l.viewer)) return false;
    if (!CLASSES.includes(l.adult) || (!missing(l.deletedAt) && !whole(l.deletedAt))) return false;
    if (!missing(l.editedBy) && !deviceId(l.editedBy)) return false;
    if (!missing(l.opinionBy) && !deviceId(l.opinionBy)) return false;
    if (missing(l.opinion) !== missing(l.opinionAt)) return false;
    if (!missing(l.opinion) && (!OPINIONS.includes(l.opinion) || !whole(l.opinionAt))) return false;
    if (!deviceId(l.device) || !SOURCES.includes(l.source)) return false;
    if (isTombstone(l)) return !l.opinion && WIRE_FIELDS.every((key) => missing(l[key]) || TOMBSTONE_FIELDS.includes(key));
    if (!missing(l.deletedAt) && !(l.source === "opinion" && l.opinion)) return false;
    if (!whole(l.editedAt)) return false;
    if (!text(l.titleId, 120) || !l.titleId || !text(l.type, 20) || !l.type) return false;
    if (Array.from(typeof l.name === "string" ? l.name : "").length > NUMBERS.NAME_CHARS || typeof l.name !== "string") return false;
    if (!missing(l.videoId) && !text(l.videoId, 160)) return false;
    if (missing(l.season) !== missing(l.episode)) return false;
    if (!missing(l.season) && !(whole(l.season) && whole(l.episode))) return false;
    if (!day(l.day) || !whole(l.start) || !whole(l.end) || l.end < l.start || !amount(l.seconds)) return false;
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
  // refuses fields that must not leave a device, server fields and any class but "clean".
  const validateLine = (line, { upload = false } = {}) => {
    const no = (reason) => ({ ok: false, reason });
    if (!line || typeof line !== "object" || Array.isArray(line)) return no(REJECT.BAD);
    const known = upload ? WIRE_FIELDS : [...WIRE_FIELDS, ...SERVER_FIELDS, ...DEVICE_FIELDS];
    if (!Object.keys(line).every((key) => known.includes(key))) return no(REJECT.BAD);
    if (!missing(line.streamStub) && !text(line.streamStub, NUMBERS.STUB_CHARS)) return no(REJECT.BAD);
    if (!shaped(line)) return no(REJECT.BAD);
    if (upload && line.adult !== "clean") return no(REJECT.NOT_CLEAN);
    if (upload && lineBytes(line) > NUMBERS.LINE_BYTES) return no(REJECT.BIG);
    return { ok: true };
  };

  // The stamp of an opinion write: always newer than the one it replaces.
  const nextOpinionAt = (stamp, previous) => Math.max(stamp, (previous || 0) + 1);

  return Object.freeze({
    VERSION: 1, PATH: "/diary", NUMBERS, SOURCES, OPINIONS, CLASSES, MARKERS, VIEWER_STATES, OPS, REJECT,
    WIRE_FIELDS, SERVER_FIELDS, DEVICE_FIELDS, TOMBSTONE_FIELDS,
    rawSession, rawImport, rawLegacy, rawOpinion, rawIdCandidates, opaqueId,
    isTombstone, lineBytes, wireLine, validateLine, nextOpinionAt,
  });
})();
