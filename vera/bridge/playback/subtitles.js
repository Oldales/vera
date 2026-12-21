// Subtitle language normalization, bounded addon wait, and per-language selection for native playback.

export function subtitleLabel(lang) {
  // OpenSubtitles' own code, which Intl doesn't recognize.
  if (/^pob$/i.test(lang || "")) return "Portuguese (Brazil)";
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(lang) || lang; } catch (_) { return lang; }
}

export function sameLanguage(a, b) {
  if (!a || !b) return false;
  const norm = (x) => { x = String(x).toLowerCase(); return /^(pob|pb|pt-br)$/.test(x) ? "por" : x; };
  a = norm(a); b = norm(b);
  return a === b || subtitleLabel(a).toLowerCase() === subtitleLabel(b).toLowerCase();
}

export function createSubtitleHelper({
  core,
  api,
  playerState,
  loc,
  win = globalThis,
  isPhone = false,
} = {}) {
  async function profileSettings() {
    try {
      const ctx = await core().getState("ctx");
      return (ctx && ctx.profile && ctx.profile.settings) || {};
    } catch (_) {
      return {};
    }
  }

  // The phone has its own switch, "Start subtitles automatically" (on unless turned off); the desktop's
  // "Subtitles when a video starts" (off by default) isn't shown there, so it never decides the phone's.
  function subtitlesAutoStart() {
    const settings = api.diagnostics.settings();
    if (isPhone) return !(settings && settings.veraSubtitlesAutoStart === false);
    return !(settings && settings.subtitlesStart === "off");
  }

  async function startSubtitleLanguage(profile = null) {
    if (!subtitlesAutoStart()) return "";
    return ((profile || (await profileSettings())).subtitlesLanguage) || "";
  }

  async function subtitlesSoon(state, language, hash, ms) {
    if (!language) return state;
    const subs = (s) => (s && s.subtitles || []).filter((x) => x && x.url);
    const has = (s) => subs(s).some((x) => sameLanguage(x.lang, language));
    if (has(state)) return state;
    const cap = Math.min(ms || 800, 800);
    const until = Date.now() + cap;
    const subscribe = win && typeof win.__veraOnCoreEvent === "function" ? win.__veraOnCoreEvent : null;
    let off = null;
    let wake = null;
    let dirty = false;
    try {
      if (subscribe) {
        try {
          off = subscribe((ev) => {
            if (ev && ev.name === "NewState" && (!Array.isArray(ev.args) || ev.args.includes("player"))) {
              dirty = true;
              if (wake) {
                const w = wake;
                wake = null;
                w();
              }
            }
          });
        } catch (_) {}
      }
      const wait = (waitMs) => {
        if (dirty) { dirty = false; return Promise.resolve(); }
        return new Promise((resolve) => {
          let done = false;
          let t = null;
          const finish = () => {
            if (done) return;
            done = true;
            if (t !== null && typeof clearTimeout === "function") clearTimeout(t);
            if (wake === finish) wake = null;
            resolve();
          };
          wake = finish;
          if (typeof setTimeout === "function") t = setTimeout(finish, waitMs);
          else finish();
        });
      };
      for (let ticks = 0; ticks < 60 && Date.now() < until && loc.hash === hash; ticks++) {
        dirty = false;
        const next = await playerState(until);
        if (loc.hash !== hash) break;
        if (next) state = next;
        if (has(state)) break;
        const left = until - Date.now();
        if (left <= 0) break;
        await wait(Math.min(250, left));
      }
    } finally {
      if (off) { try { off(); } catch (_) {} }
    }
    return state;
  }

  // Keep up to 3 in start/second/English and 2 in every other language (capped at 120),
  // marking the first match in start language (or second language fallback) to auto-enable.
  async function pickSubtitles(list, language, veraSecond, count = {}, profile = null) {
    const preferred = language || (profile || (await profileSettings())).subtitlesLanguage || "";
    const rank = (lang) => (sameLanguage(lang, preferred) ? 0 : (veraSecond && sameLanguage(lang, veraSecond)) || /^(eng|en)$/.test(lang) ? 1 : 2);
    const out = [];
    let started = false;
    for (const sub of list.filter((x) => x && x.url).sort((a, b) => rank(a.lang || "") - rank(b.lang || ""))) {
      const lang = sub.lang || "";
      if ((count[lang] || 0) >= (rank(lang) < 2 ? 3 : 2)) continue;
      count[lang] = (count[lang] || 0) + 1;
      const pick = { url: sub.url, lang, label: subtitleLabel(lang) + (count[lang] > 1 ? ` ${count[lang]}` : ""), source: sub.source || "addon" };
      if (language && !started && sameLanguage(lang, language)) pick.start = started = true;
      out.push(pick);
      if (out.length >= 120) break;
    }
    if (language && !started && veraSecond) {
      const second = out.find((x) => sameLanguage(x.lang, veraSecond));
      if (second) second.start = true;
    }
    return out;
  }

  return {
    subtitleLabel,
    sameLanguage,
    profileSettings,
    startSubtitleLanguage,
    subtitlesAutoStart,
    subtitlesSoon,
    pickSubtitles,
  };
}
