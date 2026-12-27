// Vera TV2 Core — Theme accent sync, viewport/visibility helpers, icons, viewer signature, and voice input.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  const parts = (globalThis.__veraTv2CoreParts = globalThis.__veraTv2CoreParts || {});

  const STREMIO_THEME_ACCENTS = {
    blueberry: "#7b5bf5",
    lime: "#d1f600",
    night: "#7b5bf5",
    ocean: "#5b7ff5",
    vulcano: "#bb3d24",
  };

  const icons = {
    play: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M8 5.14v14l11-7-11-7z"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
    filter: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M7 12h10M10 18h4"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 19v3M8 22h8"/></svg>',
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 1 1 8 0v4"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>',
    chevRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>',
    streams: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
    film: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 12h18"/></svg>',
    share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>',
  };

  function hexRgb(hex) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(hex || "").trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function hexLuminance(hex) {
    const rgb = hexRgb(hex);
    if (!rgb) return 0;
    const lin = rgb.map((c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  }

  function themeAccentFromCtx(ctx) {
    const p = ctx && ctx.profile;
    if (!p || !p.hasPremium) return "";
    const name = String((p.settings && p.settings.interfaceTheme) || "").trim().toLowerCase();
    return STREMIO_THEME_ACCENTS[name] || "";
  }

  const esc = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

  const px = (n) => `${Math.round((n / 1.5) * 100) / 100}px`;

  // Cap oversized TMDB / MetaHub artwork URLs so low-RAM TV sticks never decode 4K textures for small cards.
  function capImg(url, kind = "card") {
    const s = String(url || "").trim();
    if (!s) return "";
    if (kind === "poster") {
      return s
        .replace(/^(https?:\/\/image\.tmdb\.org\/t\/p\/)(?:original|w1280|w780|w500)(\/)/i, "$1w342$2")
        .replace(/^(https?:\/\/images\.metahub\.space\/poster\/)large(\/)/i, "$1medium$2");
    }
    if (kind === "backdrop") {
      return s.replace(/^(https?:\/\/image\.tmdb\.org\/t\/p\/)original(\/)/i, "$1w1280$2");
    }
    return s
      .replace(/^(https?:\/\/image\.tmdb\.org\/t\/p\/)(?:original|w1280)(\/)/i, "$1w780$2")
      .replace(/^(https?:\/\/images\.metahub\.space\/background\/)large(\/)/i, "$1medium$2");
  }

  // Stremio keeps previously visited routes mounted in #app with 0x0 hidden nav bars earlier in DOM order.
  // Require a genuinely visible element so callers can fall through when only hidden nodes match.
  function isElVisible(el) {
    if (!el || el.isConnected === false) return false;
    try {
      if (el.style && (el.style.display === "none" || el.style.visibility === "hidden")) return false;
      if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        const cs = window.getComputedStyle(el);
        if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false;
      }
      if (typeof el.getBoundingClientRect === "function") {
        const r = el.getBoundingClientRect();
        return !!(r && r.width > 0 && r.height > 0);
      }
      return el.offsetParent !== null;
    } catch (_) {
      return false;
    }
  }

  function pickVisible(selector, root = document) {
    if (!root) return null;
    const list = typeof root.querySelectorAll === "function"
      ? [...root.querySelectorAll(selector)]
      : (typeof root.querySelector === "function" ? [root.querySelector(selector)].filter(Boolean) : []);
    for (const el of list) {
      if (isElVisible(el)) return el;
    }
    return null;
  }

  function hasNavMenu() {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return false;
    if (pickVisible(".vera-tv2-menu")) return true;
    const activeNav = pickVisible('#app nav[class*="horizontal-nav-bar"], #app nav[class*="vertical-nav-bar"]');
    const sel = '[class*="popup-menu-container"], [class*="menu-container"][class*="open"], [class*="menu-container"][class*="menu-direction"]';
    if (activeNav && pickVisible(sel, activeNav)) return true;
    for (const el of document.querySelectorAll(sel)) {
      if (!isElVisible(el)) continue;
      const nav = typeof el.closest === "function" ? el.closest('#app nav[class*="horizontal-nav-bar"], #app nav[class*="vertical-nav-bar"]') : null;
      if (nav) {
        if (nav === activeNav) return true;
        continue;
      }
      const parent = el.parentElement || el.parentNode;
      const isPortaled = parent === document.body
        || (parent && parent.id === "app")
        || (typeof el.closest === "function" && !!el.closest('[class*="nav-menu"], [class*="portal"], [data-portal]'));
      if (isPortaled) return true;
    }
    return false;
  }

  function viewerSig() {
    const gen = (typeof sharedSettings !== "undefined" && sharedSettings && Number.isFinite(sharedSettings.generation))
      ? sharedSettings.generation
      : 0;
    const auth = (typeof cloudSync !== "undefined" && cloudSync && typeof cloudSync.auth === "function")
      ? cloudSync.auth()
      : null;
    const acct = (auth && (auth.id || auth.self)) ? String(auth.id || auth.self) : "";
    const v = (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function") ? viewers.current() : null;
    const vid = (v && v.id) ? String(v.id) : "";
    const stremioId = (v && v.stremioId) ? String(v.stremioId) : "";
    const guard = (typeof restrict !== "undefined" && restrict)
      ? restrict
      : (typeof parental !== "undefined" ? parental : null);
    const kidsAge = (guard && typeof guard.kidsAge === "function")
      ? Number(guard.kidsAge() || 0)
      : Number((v && (v.kidsAge || v.kids)) || 0);
    const unlocked = (guard && guard.unlocked) ? 1 : 0;
    return `${gen}|${acct}|${vid}|${stremioId}|${kidsAge}|${unlocked}`;
  }

  // Whether 18+ is on. Not part of viewerSig: a change there closes sheets and clears what was typed, and the switch is in
  // a sheet itself. A screen with addon titles looks at both.
  function adultOn() {
    return typeof veraAdultOptIn === "function" && veraAdultOptIn() === true;
  }

  function hasVoiceInput() {
    if (typeof window === "undefined") return false;
    const api = window.StremioEnhancedAPI || {};
    if (typeof api.veraVoiceSearch === "function" || typeof api.voiceSearch === "function") return true;
    return typeof (window.SpeechRecognition || window.webkitSpeechRecognition) === "function";
  }

  parts.createTheme = function createTheme({ isOn }) {
    let cachedThemeAccent = "";
    let ctxAccentPromise = null;
    let lastAppliedAccentKey = "";
    let voiceSeq = 0;
    let activeVoiceSeq = 0;
    let activeSpeechRec = null;
    let cancelWebSpeech = null;

    function resolveAccentHex() {
      const v = typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" ? viewers.current() : null;
      const ownRaw = v && v.accent;
      const ownKey = ownRaw === "crimson" ? "red" : ownRaw;
      const ownHex = ownKey && typeof ACCENTS !== "undefined" && ACCENTS && ACCENTS[ownKey] ? ACCENTS[ownKey] : "";
      if (ownHex) return ownHex;
      const setRaw = typeof settings !== "undefined" && settings ? settings.accent : "";
      const setKey = setRaw === "crimson" ? "red" : setRaw;
      const setHex = setKey && setKey !== "amber" && typeof ACCENTS !== "undefined" && ACCENTS && ACCENTS[setKey] ? ACCENTS[setKey] : "";
      if (setHex) return setHex;
      if (cachedThemeAccent) return cachedThemeAccent;
      return "#e5a93c";
    }

    function applyAccentProps(hex) {
      const rootStyle = typeof document !== "undefined" && document.documentElement && document.documentElement.style;
      if (!rootStyle || typeof rootStyle.setProperty !== "function") return hex;
      const focusIsAccent = typeof settings !== "undefined" && settings && settings.focusColour === "accent";
      const key = `${hex}|${focusIsAccent ? 1 : 0}`;
      if (key === lastAppliedAccentKey) return hex;
      lastAppliedAccentKey = key;
      const rgb = hexRgb(hex) || [229, 169, 60];
      const L = hexLuminance(hex);
      const contrastWhite = 1.05 / (L + 0.05);
      const contrastDark = (L + 0.05) / (0.005605 + 0.05);
      const onAccent = contrastWhite >= 4.5 || contrastWhite >= contrastDark ? "#ffffff" : "#111111";
      rootStyle.setProperty("--vera-accent", hex);
      rootStyle.setProperty("--dx-accent", hex);
      rootStyle.setProperty("--tv2-on-accent", onAccent);
      rootStyle.setProperty("--tv2-accent-soft", `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.18)`);
      rootStyle.setProperty("--tv2-accent-mid", `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.32)`);
      rootStyle.setProperty("--tv2-accent-ring", `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.6)`);
      if (focusIsAccent) {
        rootStyle.setProperty("--dx-focus", hex);
      }
      return hex;
    }

    function clearAccentProps() {
      lastAppliedAccentKey = "";
      cachedThemeAccent = "";
      const rootStyle = typeof document !== "undefined" && document.documentElement && document.documentElement.style;
      if (!rootStyle || typeof rootStyle.removeProperty !== "function") return;
      for (const prop of ["--vera-accent", "--tv2-on-accent", "--tv2-accent-soft", "--tv2-accent-mid", "--tv2-accent-ring"]) {
        rootStyle.removeProperty(prop);
      }
    }

    function syncAccent(ctxOverride) {
      if (!isOn()) return "";
      if (ctxOverride !== undefined) {
        cachedThemeAccent = themeAccentFromCtx(ctxOverride);
        return applyAccentProps(resolveAccentHex());
      }
      const hex = applyAccentProps(resolveAccentHex());
      if (typeof core === "function" && !ctxAccentPromise) {
        try {
          const c = core();
          if (c && typeof c.getState === "function") {
            ctxAccentPromise = Promise.resolve(c.getState("ctx")).then((ctx) => {
              const nextTheme = themeAccentFromCtx(ctx);
              if (nextTheme !== cachedThemeAccent) {
                cachedThemeAccent = nextTheme;
                if (isOn()) applyAccentProps(resolveAccentHex());
              }
            }).catch(() => {}).finally(() => { ctxAccentPromise = null; });
          }
        } catch (_) {
          ctxAccentPromise = null;
        }
      }
      return hex;
    }

    const isReducedMotion = () => {
      try {
        if (settings.liteMode === "on") return true;
        if (typeof lite !== "undefined" && lite && lite.on) return true;
        if (typeof document !== "undefined" && document.documentElement
          && typeof document.documentElement.hasAttribute === "function"
          && document.documentElement.hasAttribute("data-dx-lite")) return true;
        if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return true;
      } catch (_) {}
      return false;
    };

    function stopWebSpeech() {
      activeVoiceSeq = 0;
      if (activeSpeechRec) {
        const r = activeSpeechRec;
        activeSpeechRec = null;
        try { r.abort(); } catch (_) { try { r.stop(); } catch (__) {} }
      }
      if (cancelWebSpeech) {
        const fn = cancelWebSpeech;
        cancelWebSpeech = null;
        try { fn(); } catch (_) {}
      }
    }

    function listenWebSpeech(isCancelled) {
      const SR = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);
      if (typeof SR !== "function") return Promise.resolve({ text: "", error: "unavailable" });
      return new Promise((resolve) => {
        let settled = false;
        let rec = null;
        const done = (res) => {
          if (settled) return;
          settled = true;
          if (activeSpeechRec === rec) activeSpeechRec = null;
          if (cancelWebSpeech === onCancel) cancelWebSpeech = null;
          resolve(res);
        };
        const onCancel = () => done({ text: "", error: "cancelled" });
        cancelWebSpeech = onCancel;
        try {
          rec = new SR();
          activeSpeechRec = rec;
          rec.lang = (typeof navigator !== "undefined" && navigator.language) || "en-US";
          rec.interimResults = false;
          rec.maxAlternatives = 1;
          rec.onresult = (ev) => {
            const spoken = String((ev && ev.results && ev.results[0] && ev.results[0][0] && ev.results[0][0].transcript) || "").trim();
            if (isCancelled && isCancelled()) return done({ text: "", error: "cancelled" });
            done(spoken ? { text: spoken, error: "" } : { text: "", error: "no_match" });
          };
          rec.onerror = (ev) => {
            const code = String((ev && ev.error) || "");
            if (code === "aborted") done({ text: "", error: "cancelled" });
            else if (code === "no-speech") done({ text: "", error: "no_speech" });
            else done({ text: "", error: "unavailable" });
          };
          rec.onend = () => done({ text: "", error: "cancelled" });
          rec.start();
        } catch (_) {
          done({ text: "", error: "unavailable" });
        }
      });
    }

    // Shared voice input across Search, Create Mood, and Report:
    // native Android TV RecognizerIntent first, browser SpeechRecognition fallback, single-flight guard.
    async function voiceInput({ prompt = "", isCancelled = null } = {}) {
      if (activeVoiceSeq) return { text: "", error: "busy" };
      const mySeq = ++voiceSeq;
      activeVoiceSeq = mySeq;
      try {
        const api = (typeof window !== "undefined" && window.StremioEnhancedAPI) || {};
        if (typeof api.veraVoiceSearch === "function") {
          let res = null;
          try {
            res = await api.veraVoiceSearch(String(prompt || ""));
          } catch (_) {
            res = { text: "", error: "unavailable" };
          }
          if (activeVoiceSeq !== mySeq || (isCancelled && isCancelled())) return { text: "", error: "cancelled" };
          if (res && typeof res.text === "string" && res.text.trim()) {
            return { text: res.text.trim(), error: "" };
          }
          if (res && res.error === "unavailable") {
            const webRes = await listenWebSpeech(isCancelled);
            if (activeVoiceSeq !== mySeq || (isCancelled && isCancelled())) return { text: "", error: "cancelled" };
            return webRes;
          }
          return { text: "", error: String((res && res.error) || "cancelled") };
        }
        if (typeof api.voiceSearch === "function") {
          try {
            const spoken = await api.voiceSearch();
            if (activeVoiceSeq !== mySeq || (isCancelled && isCancelled())) return { text: "", error: "cancelled" };
            const clean = String(spoken || "").trim();
            return clean ? { text: clean, error: "" } : { text: "", error: "cancelled" };
          } catch (_) {
            if (activeVoiceSeq !== mySeq || (isCancelled && isCancelled())) return { text: "", error: "cancelled" };
            return await listenWebSpeech(isCancelled);
          }
        }
        const webRes = await listenWebSpeech(isCancelled);
        if (activeVoiceSeq !== mySeq || (isCancelled && isCancelled())) return { text: "", error: "cancelled" };
        return webRes;
      } finally {
        if (activeVoiceSeq === mySeq) stopWebSpeech();
      }
    }

    return {
      syncAccent,
      clearAccentProps,
      esc,
      px,
      isReducedMotion,
      capImg,
      isElVisible,
      pickVisible,
      hasNavMenu,
      icons,
      viewerSig,
      adultOn,
      hasVoiceInput,
      stopWebSpeech,
      voiceInput,
      isVoiceBusy: () => activeVoiceSeq !== 0,
    };
  };
})();
}
