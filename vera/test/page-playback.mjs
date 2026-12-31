// The hidden page's playback hand-over (vera/bridge/playback.js) as an app runs it: an address with a real history
// (each change told a moment later, as a browser does), Stremio's core with profiles of its own, and a native player
// that keeps what it plays. For tests about who a playback belongs to and where the page is left.
import { createPlaybackHandoff } from "../bridge/playback.js";
import { createPlaybackSession } from "../bridge/playback-session.js";

export const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** Made-up streams: "#/player/a" plays the video "tt99999901", "#/player/b" "tt99999902", anything else "tt99999909" */
export const videoOf = (hash) => ({ a: "tt99999901", b: "tt99999902" })[String(hash).slice("#/player/".length)[0]] || "tt99999909";

const open = new Set();
/** Ends what a test left playing, so its polls stop */
export function endPlaybacks() {
  for (const h of open) h.tv.cancelHandoff();
  open.clear();
}

export function pagePlayback({
  viewer = "v1",
  profiles = { v1: "p1", v2: "p2" },
  phone = true,
  dx = {},
  engine = {},
  type = "movie",
  onLine = true,
  events = true,
  adultCheckMs,
  libraryMs = 0,
  start = "#/dxbi",
  player = null, // ((hash) -> what Stremio's core says of the player there, instead of the made-up video)
} = {}) {
  const listeners = {};
  const emit = (name) => { for (const fn of listeners[name] || []) fn({ type: name }); };
  const entries = [start];
  const moved = (name) => setTimeout(() => { emit(name); tell({ name: "NewState", args: ["player"] }); }, 0);
  const location = {
    get hash() { return entries[entries.length - 1]; },
    set hash(h) { if (h !== entries[entries.length - 1]) { entries.push(h); moved("hashchange"); } },
    get href() { return "https://vera.test/" + entries[entries.length - 1]; },
    replace(h) { if (h !== entries[entries.length - 1]) { entries[entries.length - 1] = h; moved("hashchange"); } },
  };
  const history = { back() { setTimeout(() => { if (entries.length > 1) { entries.pop(); emit("popstate"); emit("hashchange"); tell({ name: "NewState", args: ["player"] }); } }, 0); } };

  // Stremio's core: every write is kept with the profile it landed in
  const core = { profile: profiles[viewer] ?? "", writes: [], hold: null };
  const coreListeners = new Set();
  const tell = (event) => { for (const fn of [...coreListeners]) fn(event); };
  const ctx = () => ({
    profile: { settings: {} },
    userProfiles: Object.values(profiles).filter(Boolean).map((id) => ({ _id: id, selected: id === core.profile })),
  });
  const playerState = () => {
    if (player) return player(location.hash);
    const id = videoOf(location.hash);
    if (!/^#\/player\//.test(location.hash)) return { selected: null };
    const stream = { url: `https://files.test/${location.hash.slice(9)}.mkv`, name: "1080p" };
    return {
      selected: { stream, metaRequest: { path: { type, id } }, streamRequest: { base: "https://addon.test/manifest.json", path: { id } } },
      stream: { type: "Ready", content: { url: stream.url } },
      metaItem: { type: "Ready", content: { id, type, name: "Quiet Harbour", videos: [{ id, season: 1, episode: 1 }] } },
      libraryItem: { state: { video_id: id, timeOffset: libraryMs } },
      subtitles: [],
    };
  };

  const page = { viewer };
  const native = {
    active: "",
    pendingClose: "",
    played: [],
    controls: [],
    ended: [],
    offered: [],
    external: [],
    // (what the app does with a hand-over: play it, unless a test says otherwise)
    accept: true,
    play(json) { native.played.push(JSON.parse(json)); if (native.accept) native.active = json; },
    activePlayback: () => native.active,
    takePendingClose() { const c = native.pendingClose; native.pendingClose = ""; return c; },
    control(c) { native.controls.push(c); },
    veraNextEnd(token) { native.ended.push(token); },
    openExternal(url) { native.external.push(url); },
    veraOfferOtherApp(json, why) { native.offered.push(why); },
  };
  const win = {
    location,
    history,
    navigator: { onLine },
    document: { querySelectorAll: () => [] },
    addEventListener: (name, fn) => { (listeners[name] ||= []).push(fn); },
    dispatchEvent: () => true,
    __dxbi: {
      veraLinkVerdict: async () => "allow",
      settings: {},
      veraViewer: () => page.viewer,
      veraViewerProfile: () => profiles[page.viewer] || "",
      veraResumeGeneration: () => 1,
      ...dx,
    },
    __dxbiEngine: phone ? { veraRepush() {}, ...engine } : undefined,
  };
  win.core = {
    async getState(model) {
      if (core.hold) await core.hold(model);
      return model === "ctx" ? ctx() : playerState();
    },
    dispatch(action) { core.writes.push({ profile: core.profile, action }); },
  };
  const toasts = [];
  const session = createPlaybackSession();
  const tv = {};
  const ctrl = createPlaybackHandoff({
    host: { raw: {}, capabilities: { phone }, callbacks: { dismissTorrentPrompt() {} }, native },
    hub: {
      core: () => win.core,
      ...(events ? { onCoreEvent: (fn) => { coreListeners.add(fn); return () => coreListeners.delete(fn); } } : {}),
    },
    tv, readSettings: () => ({}), toast: (t) => toasts.push(t), session, win, adultCheckMs,
  });

  /** Lets the page and its events come to rest */
  const settle = async (ms = 40) => { await wait(ms); };
  open.add({ tv });
  return {
    tv, native, session, location, entries, toasts, core, win, ctrl, page, settle,
    /** Plays [hash] as the app asks for it, and gives what the native player got */
    async play(hash, token = 0) {
      const had = native.played.length;
      tv.playRoute(hash, token);
      for (let i = 0; i < 100 && native.played.length === had; i++) await wait(5);
      await settle(10);
      return native.played[had];
    },
    /** The player closed */
    async close(playback, fields = {}) {
      native.active = "";
      native.pendingClose = JSON.stringify({
        hash: playback.hash, playbackId: playback.playbackId, viewer: playback.viewer, timeMs: 0, durationMs: 3600000, ended: false, next: false, ...fields,
      });
      tv.playerClosed();
      await settle(60);
    },
    /** Stremio's core changes profile; Vera's own viewer only when [vera] is set */
    switchCore(profile, { vera = "", say = true } = {}) {
      core.profile = profile;
      if (vera) page.viewer = vera;
      if (!say) return;
      tell({ name: "NewState", args: ["ctx"] });
      tell({ name: "CoreEvent", args: { event: "ProfileSwitched", args: { uid: profile } } });
    },
    tell,
    /** The times written to each profile, and what else was */
    times: (profile) => core.writes.filter((w) => w.profile === profile && w.action.args?.args?.time > 0).map((w) => w.action.args.args.time),
    names: (profile) => core.writes.filter((w) => w.profile === profile).map((w) => w.action.args?.action),
  };
}
