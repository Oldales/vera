// Pure Stremio state projection views for native phone/iOS screens.
// Zero DOM access, zero implicit globals: all Kids/viewer/nextUp rules are injected at the seam.

import { veraAdultTitleMarked } from "../core/adult-safety.js";

const VERA_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

export const loadable = (l) => (!l ? "None" : l.type);

/** Text that an addon sent with HTML entities ("A&apos;zion"), decoded to plain text. */
export const veraText = (s) => (
  typeof s !== "string" || !s.includes("&")
    ? s
    : s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (all, e) => {
        const k = e.toLowerCase();
        if (k[0] !== "#") return VERA_ENTITIES[k] || all;
        const n = k[1] === "x" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
        return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
      })
);

export const linksOf = (links, category) => (
  (links || []).filter((l) => l.category === category).map((l) => veraText(l.name))
);

/** The first argument that is a non-negative integer (0 counts: specials), else null. */
export const epNum = (...xs) => {
  for (const x of xs) {
    const n = typeof x === "string" ? (x.trim() ? Number(x) : NaN) : x;
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return null;
};

export const imdbOf = (links) => {
  const l = (links || []).find((x) => x.category === "imdb");
  return l ? l.name : null;
};

// Vera (REV 140): Stremio's core marks the episode Continue Watching moves on to with a 1 ms place in it
// (its "up next" mark: library_item.rs advance_to_video, and the player's load of another episode), never a start:
// a place under a second (a progress under 0.01%, Stremio's in percent) is none.
export const veraPlace = (ms) => (Number(ms) >= 1000 ? Number(ms) : 0);
export const veraProgress = (p) => (Number(p) >= 0.01 ? Number(p) : 0);

/**
 * Where Play and Resume start. A finished episode (90%+ or marked watched) moves on to the next one
 * that is out, via injected `nextUp(videos, videoId)`.
 */
export function veraResume(m, lib, nextUp) {
  const r = { videoId: lib.video_id || null, timeOffset: veraPlace(lib.timeOffset), duration: lib.duration || 0 };
  try {
    if (!m || !r.videoId || typeof nextUp !== "function") return r;
    const p = r.duration > 0 ? (r.timeOffset / r.duration) * 100 : 0;
    const videos = (m.videos || []).map((v) => (
      v.id === r.videoId ? Object.assign({}, v, { progress: Math.max(Number(v.progress) || 0, p) }) : v
    ));
    const next = nextUp(videos, r.videoId);
    return next && next.id ? { videoId: next.id, timeOffset: 0, duration: 0 } : r;
  } catch (_) {
    return r;
  }
}

export function preview(m) {
  return {
    id: m.id,
    type: m.type,
    name: m.name,
    poster: m.poster || null,
    background: m.background || null,
    logo: m.logo || null,
    shape: m.posterShape || "poster",
    year: m.releaseInfo || null,
    runtime: m.runtime || null,
    imdb: m.imdbRating || imdbOf(m.links),
    genres: linksOf(m.links, "Genres"),
    description: veraText(m.description) || null,
    inLibrary: !!m.inLibrary,
    watched: !!m.watched,
    trailer: (m.trailerStreams && m.trailerStreams[0] && m.trailerStreams[0].ytId) || null,
    // (what a card doesn't draw but its list goes by: AdultSafetySpec.lean section 13)
    ...(veraAdultTitleMarked(m) ? { adult: true } : {}),
  };
}

export function streamView(s) {
  const hints = s.behaviorHints || {};
  return {
    name: s.name || "",
    description: s.description || s.title || "",
    url: s.url || null,
    infoHash: s.infoHash || null,
    ytId: s.ytId || null,
    externalUrl: s.externalUrl || null,
    filename: hints.filename || null,
    bingeGroup: hints.bingeGroup || null,
    headers: (hints.proxyHeaders && hints.proxyHeaders.request) || null,
    progress: veraProgress(s.progress) || null,
    play: (s.deepLinks && s.deepLinks.player) || null,
    lastUsed: s.lastUsed == null ? null : !!s.lastUsed,
  };
}

export function addonView(a) {
  const m = a.manifest || {};
  const hints = m.behaviorHints || {};
  return {
    transportUrl: a.transportUrl,
    id: m.id,
    name: m.name || m.id || "",
    version: m.version || "",
    description: m.description || "",
    logo: m.logo || null,
    types: m.types || [],
    official: !!(a.flags && a.flags.official),
    protected: !!(a.flags && a.flags.protected),
    configurable: !!hints.configurable,
    configurationRequired: !!hints.configurationRequired,
    installed: !!a.installed,
  };
}

export function normalizeCatalogExtra(c) {
  if (Array.isArray(c && c.extra)) {
    return c.extra.filter((e) => e && e.name).map((e) => {
      const out = { name: String(e.name), isRequired: !!e.isRequired };
      if (out.name === "genre" && Array.isArray(e.options)) {
        out.options = e.options.filter((v) => v != null).map((v) => String(v));
      }
      return out;
    });
  }
  const supported = Array.isArray(c && c.extraSupported) ? c.extraSupported : [];
  const req = new Set(Array.isArray(c && c.extraRequired) ? c.extraRequired : []);
  const out = supported.filter(Boolean).map((name) => ({ name: String(name), isRequired: req.has(name) }));
  for (const name of req) {
    if (name && !supported.includes(name)) out.push({ name: String(name), isRequired: true });
  }
  return out;
}

/** The profile Vera wants is the one Stremio has loaded, and its addons aren't still on their way (Track B F-3). */
export function addonsSettled(ctxState, want = "") {
  const profiles = Array.isArray(ctxState.userProfiles) ? ctxState.userProfiles : [];
  const selected = profiles.find((p) => p && p.selected);
  return (!want || ((selected && selected._id) || "") === want) && !ctxState.profile?.addonsLoading;
}

/**
 * Projects a raw ctx state into the compact native HTTP addon snapshot.
 * `settled` is addonsSettled(): includes Track B F-3 (`!ctxState.profile?.addonsLoading`).
 */
export function projectAddonsSnapshot(ctxState, { viewer = "", want = "", wantProfile = "" } = {}) {
  want = want || wantProfile;
  const profiles = Array.isArray(ctxState.userProfiles) ? ctxState.userProfiles : [];
  const sel = profiles.find((p) => p && p.selected) || null;
  const stremioProfileId = (sel && sel._id) || "";
  const settled = addonsSettled(ctxState, want);
  const addons = ((ctxState.profile && ctxState.profile.addons) || []).map((a) => {
    const m = (a && a.manifest) || {};
    return {
      transportUrl: (a && a.transportUrl) || "",
      manifest: {
        id: m.id || "",
        ...(veraAdultTitleMarked(m) ? { adult: true } : {}),
        name: m.name || m.id || "",
        types: Array.isArray(m.types) ? m.types : [],
        idPrefixes: m.idPrefixes === undefined ? null : m.idPrefixes,
        resources: Array.isArray(m.resources) ? m.resources : [],
        catalogs: (Array.isArray(m.catalogs) ? m.catalogs : []).map((c) => ({
          id: (c && c.id) || "",
          type: (c && c.type) || "",
          name: (c && c.name) || (c && c.id) || "",
          ...(veraAdultTitleMarked(c) ? { adult: true } : {}),
          extra: normalizeCatalogExtra(c),
        })),
      },
    };
  });
  return { viewer, stremioProfileId, settled, addons };
}

/**
 * Builds the Stremio model views object with explicit dependency injection.
 */
export function createEngineViews({
  keep = (items) => items,
  allowAdult = () => false,
  undecided = () => false,
  titleState = () => null,
  nextUp = null,
  getViewer = () => "",
  getViewerProfile = () => "",
} = {}) {
  function markedCatalog(row) {
    const manifest = row?.addon?.manifest;
    if (veraAdultTitleMarked(manifest) || veraAdultTitleMarked(row)) return true;
    // A projected catalog may omit the mark carried by its manifest entry.
    const id = row?.id || row?.request?.path?.id;
    const type = row?.type || row?.request?.path?.type;
    return Array.isArray(manifest?.catalogs) && manifest.catalogs.some((c) =>
      veraAdultTitleMarked(c) && (!type || !c.type || c.type === type) &&
      (id ? c.id === id : !!row?.name && c.name === row.name));
  }

  function catalogs(state, checking) {
    return {
      catalogs: (state.catalogs || []).map((c, index) => {
        const ready = !!(c.content && c.content.type === "Ready");
        const marked = markedCatalog(c);
        if (marked && !allowAdult()) return null;
        const all = ready ? c.content.content.map((m) => preview(marked ? { ...m, adult: true } : m)) : [];
        return {
          index,
          // the key Customise Home saves rows under
          key: `${(c.addon && c.addon.manifest && c.addon.manifest.id) || ""}/${c.type}/${c.id}`,
          id: c.id,
          name: c.name,
          type: c.type,
          addon: (c.addon && c.addon.manifest && c.addon.manifest.name) || "",
          // Discover for this row (See All)
          discover: (c.deepLinks && c.deepLinks.discover) || null,
          state: checking && ready && undecided(all) ? "Loading" : loadable(c.content),
          items: ready ? keep(all) : [],
        };
      }).filter(Boolean),
    };
  }

  return {
    ctx(c) {
      const auth = c.profile && c.profile.auth;
      const user = auth && auth.user;
      return {
        signedIn: !!user,
        veraShareAccount: user ? user.parent_id || user._id || "" : "",
        user: user ? { email: user.email, avatar: user.avatar || null } : null,
        addons: ((c.profile && c.profile.addons) || []).map((a) => ({
          id: a.manifest.id,
          name: a.manifest.name,
          logo: a.manifest.logo || null,
          transportUrl: a.transportUrl,
        })),
        settings: (c.profile && c.profile.settings) || {},
        premium: !!(c.profile && c.profile.hasPremium),
        veraViewer: (() => {
          const want = getViewerProfile() || "";
          if (want) {
            const sel = Array.isArray(c.userProfiles) ? c.userProfiles.find((p) => p && p.selected) : null;
            if (!sel || sel._id !== want) return "__unsettled__";
          }
          return getViewer() || "";
        })(),
      };
    },
    board: catalogs,
    search: (state) => catalogs(state, true),
    continue_watching_preview(s) {
      return {
        items: keep((s.items || []).map((i) => ({
          id: i._id,
          type: i.type,
          name: i.name,
          poster: i.poster || null,
          shape: i.posterShape || "poster",
          progress: veraProgress(i.progress),
          videoId: (i.state && i.state.videoId) || null,
          notifications: i.notifications || 0,
          play: (i.deepLinks && i.deepLinks.player) || null,
        }))),
      };
    },
    meta_details(s) {
      const meta = s.metaItem && s.metaItem.content;
      const m = meta && meta.type === "Ready" ? meta.content : null;
      if (veraAdultTitleMarked(m) && !allowAdult()) {
        return { selected: s.selected || null, state: "Err", meta: null, resume: null, streams: [] };
      }
      const lib = s.libraryItem && s.libraryItem.state;
      return {
        selected: s.selected || null,
        state: loadable(meta),
        vera: titleState(s.selected && s.selected.metaPath),
        meta: m && Object.assign(preview(m), {
          // (whether it's out at all: comingWhen)
          status: m.status || null,
          released: m.released || null,
          cast: linksOf(m.links, "Cast"),
          directors: linksOf(m.links, "Directors"),
          videos: (m.videos || []).map((v) => ({
            id: v.id,
            title: v.title || v.name || "",
            // (some addons and Cinemeta entries give the episode as "number", or only in the id)
            season: epNum(v.season, v.seriesInfo && v.seriesInfo.season, (/:(\d+):\d+$/.exec(v.id || "") || [])[1]),
            episode: epNum(v.episode, v.number, v.seriesInfo && v.seriesInfo.episode, (/:\d+:(\d+)$/.exec(v.id || "") || [])[1]),
            thumbnail: v.thumbnail || null,
            released: v.released || null,
            overview: v.overview || v.description || null,
            watched: !!v.watched,
            progress: veraProgress(v.progress) || null,
            upcoming: !!v.upcoming,
          })),
        }),
        resume: lib ? veraResume(m, lib, nextUp) : null,
        streams: (s.streams || []).filter((g) => !veraAdultTitleMarked(g.addon?.manifest) || (allowAdult() && veraAdultTitleMarked(m))).map((g) => ({
          addon: (g.addon && g.addon.manifest && g.addon.manifest.name) || "",
          state: g.content?.type === "Err" && (g.content.content === "EmptyContent" || g.content.content?.type === "EmptyContent") ? "Ready" : loadable(g.content),
          items: g.content && g.content.type === "Ready" ? g.content.content.map(streamView) : [],
        })),
      };
    },
    // See All / Categories: one catalog, its genres and its pages
    discover(s) {
      const marked = markedCatalog(s.catalog);
      const content = marked && !allowAdult() ? null : s.catalog && s.catalog.content;
      const selectable = s.selectable || {};
      const genre = (selectable.extra || []).find((e) => e.name === "genre");
      return {
        request: (s.selected && s.selected.request) || null,
        types: (selectable.types || []).map((t) => ({ type: t.type, selected: !!t.selected, link: (t.deepLinks && t.deepLinks.discover) || null })),
        catalogs: (selectable.catalogs || []).filter((c) => allowAdult() || !markedCatalog(c)).map((c) => ({ name: c.name, addon: (c.addon && c.addon.manifest && c.addon.manifest.name) || "", selected: !!c.selected, link: (c.deepLinks && c.deepLinks.discover) || null })),
        genres: genre ? genre.options.map((o) => o.value).filter((v) => v && (allowAdult() || !veraAdultTitleMarked({ genre: v }))) : [],
        state: loadable(content),
        items: content && content.type === "Ready" ? keep(content.content.map((m) => preview(marked ? { ...m, adult: true } : m))) : [],
        nextPage: !!selectable.nextPage,
      };
    },
    // Whether the streaming server (for torrents) answers, and where it is
    streaming_server(s) {
      return { url: (s.selected && s.selected.transportUrl) || null, state: loadable(s.settings) };
    },
    // Addons: the ones installed, and Stremio's Official and Community lists
    installed_addons(s) {
      return { items: (s.catalog || []).map(addonView) };
    },
    remote_addons(s) {
      const content = s.catalog && s.catalog.content;
      return {
        catalogs: ((s.selectable && s.selectable.catalogs) || []).map((c) => ({ name: c.name, selected: !!c.selected, id: (c.deepLinks && c.deepLinks.addons || "").split("/").pop() })),
        state: loadable(content),
        items: content && content.type === "Ready" ? content.content.map(addonView) : [],
      };
    },
    library(s) {
      return {
        selected: s.selected || null,
        items: keep((s.catalog || []).map((i) => ({
          id: i._id,
          type: i.type,
          name: i.name,
          poster: i.poster || null,
          shape: i.posterShape || "poster",
          progress: veraProgress(i.progress),
          watched: !!i.watched,
        }))),
        nextPage: !!(s.selectable && s.selectable.nextPage),
      };
    },
  };
}
