// Stremio Enhanced API shim and built-in Vera plugin loader for Android TV, Android Phone, and iOS.
// Shared across mobile and TV targets; TV-only alert/prompt dialogs are injected at the seam.

export const PLUGIN_FILENAME = "dxbi.plugin.js";
export const PLUGIN_KEY = PLUGIN_FILENAME.replace(/\.plugin\.js$/, "");

// Options for desktop's in-page player, which Android TV / Phone / iOS don't use (they have native players).
export const DESKTOP_ONLY_SETTINGS = new Set([
  "playerExtras",
  "enhance",
  "seekPreviews",
  "subtitleStyle",
  "subtitleFont",
  "subtitleCustomFont",
  "convertVideo",
  "subtitlesStart",
  "hdrSubtitles",
  "pictureSound",
  "streamStats",
  "preloadNext",
  "skipFiller",
  "rememberPlayback",
  "playerKeys",
  "pip",
  "externalPlayer",
  "remainingTime",
]);

/** Words written for a computer or TV, adapted for phone or TV display. */
export function forDeviceText(text, isPhone) {
  if (typeof text !== "string") return text;
  const own = isPhone ? "this phone" : "this TV";
  let out = text.replace(/\bthis PC\b/g, own).replace(/\bthis computer\b/g, own);
  if (!isPhone) return out;
  return out
    .replace(/ On a TV, only[^.]*\./, "")
    .replace(/\bthis TV's\b/g, "this phone's")
    .replace(/\bthis TV\b/g, "this phone")
    .replace(/\b(?:Vera|dx\.bi) TV\b/g, "Vera")
    .replace(/\bdx\.bi\b(?!'s developer)/g, "Vera")
    .replace(/under your profile menu → /g, "in Profile → ")
    .replace(/in your profile menu\b/g, "in Profile");
}

export function createPluginHost({
  native,
  voiceSearch = null,
  showAlert = () => Promise.resolve(-1),
  showPrompt = () => Promise.resolve(null),
  isPhone = false,
  win: window = globalThis,
  doc: document = globalThis.document,
} = {}) {
  const schemas = {};
  const savedListeners = {};

  function readSettings(plugin) {
    try {
      return JSON.parse(native.getSettings(plugin) || "{}") || {};
    } catch (_) {
      return {};
    }
  }

  const api = {
    info: (plugin, message) => console.log(`[${plugin}]`, message),
    warn: (plugin, message) => console.warn(`[${plugin}]`, message),
    error: (plugin, message) => console.error(`[${plugin}]`, message),
    getSetting: async (plugin, key) => {
      const value = readSettings(plugin)[key];
      return value === undefined ? null : value;
    },
    getSettings: async (plugin) => readSettings(plugin),
    saveSetting: async (plugin, key, value) => {
      native.saveSetting(plugin, key, JSON.stringify(value === undefined ? null : value));
      const listeners = savedListeners[plugin];
      if (listeners && listeners.length) {
        const all = readSettings(plugin);
        for (const callback of listeners) {
          try { callback(all); } catch (err) { console.error(err); }
        }
      }
      return true;
    },
    // a promise, like Stremio Enhanced's (dx.bi chains on it: without one it stopped before loading
    // the TV's saved settings, so changes in Vera settings never took effect)
    registerSettings: async (plugin, schema) => { schemas[plugin] = schema; },
    onSettingsSaved: (plugin, callback) => { (savedListeners[plugin] = savedListeners[plugin] || []).push(callback); },
    showAlert,
    showPrompt,
    // dx.bi's "Open in mpv / VLC" goes to the app's own player here
    launchExternalPlayer: async (player, url) => {
      native.play(JSON.stringify({ url, title: document.title || "Vera", hash: window.location.hash }));
      return { success: true };
    },
    getExternalPlayerPaths: async () => ({ vlc: null, mpv: null }),
    applyTheme: () => {},
    getGpuRenderer: async () => "auto",
    veraCheckUpdates: () => native.veraCheckUpdates(),
    veraVoiceSearch: voiceSearch || null,
    setGpuRenderer: async () => {},
  };

  window.StremioEnhancedAPI = api;

  function listPhoneSettings() {
    const values = readSettings(PLUGIN_KEY);
    return (schemas[PLUGIN_KEY] || [])
      .filter((o) => !DESKTOP_ONLY_SETTINGS.has(o.key) && o.key !== "focusColour")
      .map((o) => ({
        key: o.key,
        type: o.type,
        label: forDeviceText(o.label, isPhone),
        description: forDeviceText(o.description || "", isPhone),
        sharedBy: window.__dxbi?.keySharedBy(o.key) || "",
        group: o.group || "",
        options: (o.options || []).map((x) => ({ value: x.value, label: x.label })),
        value: values[o.key] === undefined ? o.defaultValue : values[o.key],
      }));
  }

  function savePhoneSetting(key, value) {
    return api.saveSetting(PLUGIN_KEY, key, value);
  }

  function loadInlinePlugin() {
    const PLUGIN = PLUGIN_FILENAME;
    if (!document || document.getElementById(PLUGIN)) return;
    const source = native.pluginSource();
    if (!source) return;
    const script = document.createElement("script");
    script.id = PLUGIN;
    // (REV 189: everything before the plugin on its first line, so an error's stack line is the plugin's own line)
    const key = JSON.stringify(PLUGIN_KEY);
    script.textContent = `(function () { if (window.__veraPluginLoaded) return; window.__veraPluginLoaded = true; ` +
      `const StremioEnhancedAPI = { ` +
      `logger: { info: (m) => window.StremioEnhancedAPI.info(${key}, m), warn: (m) => window.StremioEnhancedAPI.warn(${key}, m), ` +
      `error: (m) => window.StremioEnhancedAPI.error(${key}, m) }, ` +
      `getSetting: (key) => window.StremioEnhancedAPI.getSetting(${key}, key), ` +
      `getSettings: () => window.StremioEnhancedAPI.getSettings(${key}), ` +
      `saveSetting: (key, value) => window.StremioEnhancedAPI.saveSetting(${key}, key, value), ` +
      `registerSettings: (schema) => window.StremioEnhancedAPI.registerSettings(${key}, schema), ` +
      `onSettingsSaved: (cb) => window.StremioEnhancedAPI.onSettingsSaved(${key}, cb), ` +
      `showAlert: window.StremioEnhancedAPI.showAlert, ` +
      `showPrompt: (t, m, d) => window.StremioEnhancedAPI.showPrompt(${key}, t, m, d) }; ` +
      `try { ${source}
      } catch (err) {
        console.error("[dx.bi TV] plugin crashed", err);
      }
    })();
//# sourceURL=${PLUGIN}`;
    (document.body || document.head || document.documentElement).append(script);
  }

  function loadPlugin(onReady) {
    const finish = () => {
      if (typeof onReady === "function") {
        const cb = onReady;
        onReady = null;
        cb();
      }
    };
    const PLUGIN = PLUGIN_FILENAME;
    if (!document || document.getElementById(PLUGIN)) { finish(); return; }
    const scriptUrl = typeof window.__veraPluginUrl === "string" && window.__veraPluginUrl ? window.__veraPluginUrl : "";
    if (scriptUrl) {
      let settled = false;
      let timer = null;
      const script = document.createElement("script");
      script.id = PLUGIN;
      script.src = scriptUrl;
      const fallback = () => {
        if (settled) return;
        settled = true;
        if (timer !== null && typeof clearTimeout === "function") clearTimeout(timer);
        try { script.remove(); } catch (_) { /* ignore */ }
        if (!window.__veraPluginLoaded) loadInlinePlugin();
        finish();
      };
      script.onload = () => {
        if (settled) return;
        if (!window.__veraPluginLoaded) { fallback(); return; }
        settled = true;
        if (timer !== null && typeof clearTimeout === "function") clearTimeout(timer);
        finish();
      };
      script.onerror = fallback;
      if (typeof setTimeout === "function") timer = setTimeout(fallback, 3000);
      (document.head || document.body || document.documentElement).append(script);
      return;
    }
    loadInlinePlugin();
    finish();
  }

  return {
    api,
    schemas,
    readSettings,
    listPhoneSettings,
    savePhoneSetting,
    loadPlugin,
  };
}
