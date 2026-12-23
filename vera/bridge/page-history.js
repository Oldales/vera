// Keeps Stremio's own router on the page Vera opened (PageHistorySpec.lean).

// A page Stremio opens with a view transition is drawn by the transition's callback, some frames later. One for a page
// the browser has left by then would put that page back over the newer one: an episode's page over the player, which
// closed the player in Stremio's core and lost the place in the episode.
export function keepNewestPage(document, location) {
  const native = document?.startViewTransition;
  if (typeof native !== "function" || !location) return;
  document.startViewTransition = function (update, ...rest) {
    if (typeof update !== "function") return native.call(document, update, ...rest);
    const href = location.href;
    return native.call(document, () => (location.href === href ? update() : undefined), ...rest);
  };
}

const EPISODE_PAGE = /^#\/(?:detail|metadetails)\/[^/?]+\/[^/?]+\/[^/?]+/;

// An episode's page opened by its address: Stremio's router slips the show's page in under it, unless its entry says
// `fromVideos`. That can happen after the player opened (over it), and Back then stops at the same title page again.
export function episodeState(hash, state) {
  if (!EPISODE_PAGE.test(String(hash || "")) || state?.usr?.fromVideos === true) return state;
  return { ...(state || { idx: null }), usr: { ...state?.usr, fromVideos: true } };
}

// Every app but Windows (Vera draws the pages itself there, so the show's page is never wanted under an episode's). Runs
// before Stremio's scripts: its router reads the state in its own popstate listener, after this one.
export function markEpisodePages(window) {
  const { history, location } = window;
  if (!history || !location) return;
  const hashOf = (url) => {
    const at = url == null || url === "" ? location.hash : String(url);
    return at.includes("#") ? at.slice(at.indexOf("#")) : "";
  };
  const replace = history.replaceState;
  for (const method of ["pushState", "replaceState"]) {
    const original = history[method];
    if (typeof original !== "function") continue;
    history[method] = function (state, title, url) {
      const marked = episodeState(hashOf(url), state);
      return url === undefined ? original.call(this, marked, title) : original.call(this, marked, title, url);
    };
  }
  const mark = () => {
    const state = episodeState(location.hash, history.state);
    if (state !== history.state && typeof replace === "function") replace.call(history, state, "");
  };
  window.addEventListener("popstate", mark, true);
  mark();
}
