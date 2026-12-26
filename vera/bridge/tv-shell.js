// TV-only WebView shell (viewport, modals, settings sheet, server scanner UI, remote input lock, Back ladder).
// Excluded from the mobile bundle at the module-graph level (imported only by TV / universal entries).

import { DESKTOP_ONLY_SETTINGS, PLUGIN_KEY, forDeviceText } from "./plugin-loader.js";
import { CREDENTIAL_KEYS } from "../core/credentials.js";

const STYLE = `
    div[class*="web-update-banner-"] { display: none !important; }
    .dxtv-modal { position: fixed; inset: 0; z-index: 2147483600; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,.72); font-family: Inter, system-ui, sans-serif; }
    .dxtv-sheet { width: min(640px, 86vw); max-height: 84vh; overflow: auto; padding: 28px 30px; border-radius: 14px; background: #1c1c1c; color: #fff; box-shadow: 0 24px 80px rgba(0,0,0,.6); }
    .dxtv-sheet h2 { margin: 0 0 10px; font-size: 24px; font-weight: 700; }
    .dxtv-sheet p { margin: 0 0 18px; color: #c8c8c8; font-size: 16px; line-height: 1.5; white-space: pre-line; }
    .dxtv-sheet input:is([type=text], [type=password]) { width: 100%; box-sizing: border-box; margin: 0 0 18px; padding: 12px 14px; border: 2px solid #444; border-radius: 8px; background: #111; color: #fff; font-size: 17px; }
    .dxtv-sheet input:is([type=text], [type=password]):focus { border-color: #fff; outline: none; }
    .dxtv-buttons { display: flex; flex-wrap: wrap; gap: 12px; justify-content: flex-end; }
    .dxtv-btn { padding: 11px 22px; border: 0; border-radius: 8px; background: rgba(255,255,255,.14); color: #fff; font: 600 16px Inter, system-ui, sans-serif; cursor: pointer; transition: transform .15s, background-color .15s; }
    .dxtv-btn:focus { outline: none; background: #fff; color: #000; transform: scale(1.06); }
    .dxtv-row { display: flex; align-items: center; justify-content: space-between; gap: 18px; width: 100%; margin: 0 0 8px; padding: 14px 16px; border: 0; border-radius: 10px; background: rgba(255,255,255,.06); color: #fff; text-align: left; font: 500 16px Inter, system-ui, sans-serif; cursor: pointer; }
    .dxtv-group { margin: 22px 0 8px; font-size: 13px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #8d8d96; }
    .dxtv-sheet h2 + .dxtv-group { margin-top: 6px; }
    .dxtv-row:focus { outline: none; background: rgba(255,255,255,.18); transform: scale(1.015); }
    .dxtv-row small { display: block; margin-top: 4px; color: #9a9a9a; font-size: 13px; line-height: 1.4; }
    .dxtv-row b { flex: none; color: #e50914; font-weight: 700; }
    .dxtv-settings-entry { margin: 0 0 24px; }
    .dxtv-qr { display: block; width: 220px; height: 220px; margin: 0 auto 18px; border-radius: 8px; background: #fff; }
    /* No streaming server runs on the TV itself (debrid streams don't need one): no nagging bar */
    [class*="board-warning-container"] { display: none !important; }
    .dxtv-toast { position: fixed; left: 50%; bottom: 48px; z-index: 2147483600; transform: translateX(-50%); padding: 14px 22px; border-radius: 10px; background: rgba(20,20,20,.94); color: #fff; font: 500 16px Inter, system-ui, sans-serif; box-shadow: 0 10px 40px rgba(0,0,0,.5); }
  `;

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function createTvShell({
  isPhone: PHONE = false,
  native,
  core,
  tv,
  getPluginHost,
  win: window = globalThis,
  doc: document = globalThis.document,
} = {}) {
  const forDevice = (text) => forDeviceText(text, PHONE);

  function installViewport() {
    const upright = () => PHONE && window.screen && window.screen.height > window.screen.width;
    let VIEWPORT = "width=1280, user-scalable=no";
    const fitViewport = () => {
      VIEWPORT = PHONE ? "width=device-width, initial-scale=1, user-scalable=no" : "width=1280, user-scalable=no";
      document.documentElement.classList.toggle("dx-phone", PHONE);
      document.documentElement.classList.toggle("dx-upright", upright());
      let meta = document.querySelector('meta[name="viewport"]');
      if (!meta) {
        if (!document.head) return;
        meta = document.createElement("meta");
        meta.name = "viewport";
        document.head.append(meta);
      }
      if (meta.content !== VIEWPORT) meta.content = VIEWPORT;
    };
    const viewportWatch = new MutationObserver(() => {
      fitViewport();
      if (!document.head) return;
      viewportWatch.disconnect();
      new MutationObserver(fitViewport).observe(document.head, { childList: true });
    });
    if (document.head) new MutationObserver(fitViewport).observe(document.head, { childList: true });
    else viewportWatch.observe(document.documentElement, { childList: true, subtree: true });
    fitViewport();
    if (PHONE) window.addEventListener("resize", () => fitViewport());
  }

  function ensureStyle() {
    if (document.getElementById("dxtv-style")) return;
    const style = document.createElement("style");
    style.id = "dxtv-style";
    style.textContent = STYLE;
    (document.head || document.documentElement).append(style);
  }

  let openModal = null;

  function closeModal() {
    if (openModal) openModal.dismiss();
  }

  function closeOwnedModal(owner) {
    if (openModal?.owner === owner) closeModal();
  }

  // secret: the typed value is dots until Show is pressed (a TV is read by the whole room)
  async function dialog({ title, message, buttons, input, secret, qr, inputHint, reportPreview, owner, current }) {
    message = forDevice(message);
    ensureStyle();
    closeModal();
    while ((!current || current()) && document.querySelector('[class*="modal-container"]')) await new Promise((r) => setTimeout(r, 400));
    if (current && !current()) return -1;
    const before = document.activeElement;
    return new Promise((resolve) => {
      const el = document.createElement("div");
      el.className = "dxtv-modal";
      el.innerHTML = `<div class="dxtv-sheet" role="dialog">
        <h2>${esc(title)}</h2>${message ? `<p>${esc(String(message).replace(/<[^>]+>/g, ""))}</p>` : ""}
        ${qr ? `<svg class="dxtv-qr" viewBox="-4 -4 37 37" aria-hidden="true"><path d="${qr}"/></svg>` : ""}
        ${input != null ? `<input type="${secret ? "password" : "text"}" value="${esc(input)}">` : ""}
        ${inputHint ? `<p>${esc(inputHint)}</p>` : ""}
        ${reportPreview ? `<p style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:8em;overflow:auto" tabindex="0">Note to send: ${esc(reportPreview.note || "(empty)")}</p>
        <p style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:10em;overflow:auto" tabindex="0">Also sent: ${esc(reportPreview.context)}</p>` : ""}
        <div class="dxtv-buttons">${buttons.map((b, i) => `<button class="dxtv-btn" data-i="${i}">${esc(b)}</button>`).join("")}${input != null && secret ? `<button class="dxtv-btn" data-reveal>Show</button>` : ""}</div>
      </div>`;
      const field = el.querySelector("input");
      const finish = (i) => {
        const had = el.contains(document.activeElement);
        el.remove();
        if (openModal && openModal.el === el) openModal = null;
        if (had && before && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
        resolve(input != null ? { button: i, value: field ? field.value : "" } : i);
      };
      el.addEventListener("click", (e) => {
        const reveal = e.target.closest("[data-reveal]");
        if (reveal) {
          const hidden = field.type === "password";
          field.type = hidden ? "text" : "password";
          reveal.textContent = hidden ? "Hide" : "Show";
          return;
        }
        const b = e.target.closest("[data-i]");
        if (b) finish(Number(b.dataset.i));
      });
      document.body.append(el);
      openModal = { el, owner, dismiss: () => finish(-1) };
      const first = field || el.querySelector(".dxtv-btn");
      first.focus();
      for (const ms of [150, 450]) setTimeout(() => { if (el.isConnected && !el.contains(document.activeElement)) first.focus(); }, ms);
    });
  }

  function toast(text, ms = 4500) {
    if (window.__dxbiEngine && native.toast) { native.toast(text); return; }
    ensureStyle();
    document.querySelectorAll(".dxtv-toast").forEach((n) => n.remove());
    const el = document.createElement("div");
    el.className = "dxtv-toast";
    el.textContent = text;
    document.body.append(el);
    setTimeout(() => el.remove(), ms);
  }

  // Streaming server discovery modal
  let serversWaiting = null;
  tv.serversFound = (urls) => {
    if (serversWaiting) serversWaiting(Array.isArray(urls) ? urls : []);
    serversWaiting = null;
  };
  const scanForServers = () => new Promise((resolve) => {
    serversWaiting = resolve;
    setTimeout(() => { if (serversWaiting === resolve) tv.serversFound([]); }, 25000);
    native.findServers();
  });

  async function useServer(url) {
    const { getState, dispatch } = core();
    if (!getState || !dispatch) return false;
    const ctx = await getState("ctx");
    const known = ((ctx && ctx.streamingServerUrls) || []).some((s) => (s && s.url ? s.url : s) === url);
    if (!known) dispatch({ action: "Ctx", args: { action: "AddServerUrl", args: url } });
    dispatch({ action: "Ctx", args: { action: "UpdateSettings", args: { ...ctx.profile.settings, streamingServerUrl: url } } });
    return true;
  }

  const serverName = (url) => (/\/\/127\.0\.0\.1:/.test(url) ? "This TV (Stremio's app)" : url.replace(/^http:\/\/|\/$/g, ""));

  async function findServer(playHere) {
    for (;;) {
      toast("Looking for Vera on your network…", 6000);
      const urls = await scanForServers();
      document.querySelectorAll(".dxtv-toast").forEach((n) => n.remove());
      if (!urls.length) {
        const again = await dialog({
          title: "No streaming server found",
          message: "Open Vera or Stremio on a computer connected to the same network as this TV, leave it running, then try again. On Windows, it also has to be allowed through the firewall on private networks.\n\nDebrid streams play without a streaming server.",
          buttons: playHere ? ["Try again", "Play it on this TV", "Close"] : ["Try again", "Close"],
        });
        if (again === 0) continue;
        if (playHere && again === 1) playHere();
        return false;
      }
      const pick = await dialog({
        title: urls.length === 1 ? "Streaming server found" : "Streaming servers found",
        message: "Torrents will play through the one you pick. Keep it running while you watch.",
        buttons: [...urls.map(serverName), "Cancel"],
      });
      if (pick < 0 || pick >= urls.length) return false;
      const ok = await useServer(urls[pick]);
      toast(ok ? `Using the streaming server at ${serverName(urls[pick])}` : "Couldn't change the streaming server. Try again from Settings.", 5000);
      return ok;
    }
  }

  const reportProblem = (tv.reportProblem = async () => {
    const dx = window.__dxbi;
    if (!dx || !dx.report) { toast("Vera hasn't finished loading yet. Try again in a moment."); return; }
    const r = await dialog({
      title: "Report a problem",
      message: "What went wrong, and what were you doing?",
      buttons: ["Preview", "Cancel"],
      input: "",
      inputHint: "Don't include passwords or keys. Sent to your configured sync server if remote logging is enabled.",
    });
    if (!r || r.button !== 0) return;
    let note = r.value || "";
    let draftId = "";
    for (;;) {
      const preview = await dx.report.preview(note, draftId).catch((err) => ({ failed: err?.message || "Couldn't collect the report's details." }));
      if (preview.failed) { toast(preview.failed, 6000); return; }
      draftId = preview.draftId;
      const choice = await dialog({
        title: "Preview report",
        reportPreview: preview,
        buttons: ["Send report", "Edit note", "Cancel"],
      });
      if (choice === 1) {
        const again = await dialog({ title: "Report a problem", message: "What went wrong, and what were you doing?", buttons: ["Preview", "Cancel"], input: note, inputHint: "Don't include passwords or keys. Sent to your configured sync server if remote logging is enabled." });
        if (!again || again.button !== 0) return;
        note = again.value || "";
        continue;
      }
      if (choice !== 0) return;
      break;
    }
    toast("Sending…", 8000);
    try {
      const code = await dx.report.send(note, draftId);
      document.querySelectorAll(".dxtv-toast").forEach((n) => n.remove());
      await dialog({ title: "Report sent", message: `Thanks! Your report code is ${code}.\nSent to your configured sync server with the details of what happened.`, buttons: ["OK"] });
    } catch (err) {
      document.querySelectorAll(".dxtv-toast").forEach((n) => n.remove());
      await dialog({ title: "Couldn't send the report", message: (err && err.message) || "Try again in a moment.", buttons: ["OK"] });
    }
  });

  function settingsSheet() {
    const pluginHost = getPluginHost();
    const schema = (pluginHost.schemas[PLUGIN_KEY] || [])
      .filter((o) => !DESKTOP_ONLY_SETTINGS.has(o.key) && !(PHONE && o.key === "focusColour"))
      .map((o) => ({ ...o, label: forDevice(o.label), description: forDevice(o.description) }));
    ensureStyle();
    closeModal();
    const el = document.createElement("div");
    el.className = "dxtv-modal";
    const values = () => pluginHost.readSettings(PLUGIN_KEY);
    const shown = (o, v) => {
      if (o.type === "toggle") return v ? "On" : "Off";
      if (o.type === "select") return ((o.options || []).find((x) => x.value === v) || {}).label || v;
      const from = window.__dxbi?.keySharedBy(o.key);
      return from ? "Shared by " + from : v ? "Set" : "Not set";
    };
    const render = (focusKey) => {
      const current = values();
      el.innerHTML = `<div class="dxtv-sheet" role="dialog"><h2>Vera settings</h2>
        ${schema.map((o, i) => {
          const v = current[o.key] === undefined ? o.defaultValue : current[o.key];
          const heading = o.group && o.group !== (schema[i - 1] || {}).group ? `<h3 class="dxtv-group">${esc(o.group)}</h3>` : "";
          const homeRowsBtn = !PHONE && o.key === "myList"
            ? `<button class="dxtv-row" data-action="home-rows"><span>Home rows<small>Move, hide or rename Home's rows, whichever addon they come from</small></span><b>Open</b></button>`
            : "";
          return `${heading}${homeRowsBtn}<button class="dxtv-row" data-key="${esc(o.key)}"><span>${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ""}</span><b>${esc(shown(o, v))}</b></button>`;
        }).join("")}
        <div class="dxtv-buttons"><button class="dxtv-btn" data-close>Done</button></div></div>`;
      const target = (focusKey && el.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)) || el.querySelector(".dxtv-row, .dxtv-btn");
      if (target) target.focus();
    };
    el.addEventListener("click", async (e) => {
      if (e.target.closest("[data-close]")) { closeModal(); return; }
      const actionRow = e.target.closest("[data-action]");
      if (actionRow) {
        if (actionRow.dataset.action === "home-rows") {
          el.style.display = "none";
          openModal = null;
          let restored = false;
          const restoreSettingsSheet = () => {
            if (restored) return;
            restored = true;
            if (!el.isConnected) return;
            el.style.display = "";
            openModal = { el, dismiss: () => { el.remove(); openModal = null; } };
            const target = el.querySelector('[data-action="home-rows"]') || el.querySelector(".dxtv-row, .dxtv-btn");
            if (target) target.focus();
          };
          const homeLayoutApi = window.__dxbi?.homeLayout;
          if (homeLayoutApi && typeof homeLayoutApi.open === "function") {
            Promise.resolve(homeLayoutApi.open({ onClose: restoreSettingsSheet, anchorEl: actionRow })).catch(() => restoreSettingsSheet());
          } else {
            restoreSettingsSheet();
          }
        }
        return;
      }
      const row = e.target.closest("[data-key]");
      if (!row) return;
      const o = schema.find((x) => x.key === row.dataset.key);
      const current = values();
      const v = current[o.key] === undefined ? o.defaultValue : current[o.key];
      if (o.type === "toggle") {
        await pluginHost.api.saveSetting(PLUGIN_KEY, o.key, !v);
      } else if (o.type === "select") {
        const options = o.options || [];
        const next = options[(options.findIndex((x) => x.value === v) + 1) % options.length];
        if (next) await pluginHost.api.saveSetting(PLUGIN_KEY, o.key, next.value);
      } else {
        el.style.display = "none";
        openModal = null;
        const r = await dialog({ title: o.label, message: o.description || "", buttons: ["Save", "Cancel"], input: v || "", secret: CREDENTIAL_KEYS.includes(o.key) });
        el.style.display = "";
        openModal = { el, dismiss: () => { el.remove(); openModal = null; } };
        if (r && r.button === 0) await pluginHost.api.saveSetting(PLUGIN_KEY, o.key, r.value.trim());
      }
      render(o.key);
    });
    document.body.append(el);
    openModal = { el, dismiss: () => { el.remove(); openModal = null; } };
    render();
  }

  function ensureSettingsEntry() {
    if (!/^#\/settings/.test(window.location.hash)) return;
    const shortcuts = document.querySelector('[class*="settings-container"] [data-section="shortcuts"], [class*="settings-content"] [data-section="shortcuts"]');
    if (shortcuts && !shortcuts.parentElement.querySelector(".dxtv-side")) {
      const side = document.createElement("div");
      side.className = `${shortcuts.className} dxtv-side`;
      side.tabIndex = 0;
      side.title = "Vera";
      side.textContent = "Vera";
      side.addEventListener("click", settingsSheet);
      side.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " " || e.keyCode === 23) { e.preventDefault(); settingsSheet(); } });
      shortcuts.after(side);
    } else if (!shortcuts) {
      const navMenu = document.querySelector('[class*="settings-content"] nav[class*="menu-"]');
      if (navMenu && !navMenu.querySelector(".dxtv-side")) {
        const sampleItem = navMenu.querySelector('a[class*="item-"]');
        const sampleGroup = navMenu.querySelector('[class*="group-"]');
        const side = document.createElement("div");
        side.className = `${sampleItem ? sampleItem.className.replace(/\bselected-\S+/g, "").trim() : "dxtv-row"} dxtv-side`;
        side.setAttribute("role", "button");
        side.tabIndex = 0;
        side.title = "Vera settings";
        side.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex:none"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg><div class="${(sampleItem && sampleItem.querySelector('[class*="item-label"]') || {}).className || ""}">Vera settings</div>`;
        side.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); settingsSheet(); });
        side.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " " || e.keyCode === 23) { e.preventDefault(); e.stopPropagation(); settingsSheet(); } });
        if (sampleGroup && sampleGroup.parentElement === navMenu) sampleGroup.prepend(side);
        else navMenu.append(side);
      }
    }
    const oldContent = document.querySelector('[class*="settings-content"] [class*="sections-container"]');
    const newPage = !oldContent ? document.querySelector('[class*="settings-content"] [class*="pane-"] [class*="page-"]') : null;
    const content = oldContent || newPage;
    if (!content || content.querySelector(".dxtv-settings-entry")) return;
    ensureStyle();
    const entry = document.createElement("button");
    entry.className = "dxtv-row dxtv-settings-entry";
    entry.innerHTML = `<span>Vera settings<small>Look, Home rows, previews, trailers, reviews, sounds and more</small></span><b>Open</b>`;
    entry.addEventListener("click", settingsSheet);
    const problem = document.createElement("button");
    problem.className = "dxtv-row dxtv-settings-entry";
    problem.innerHTML = `<span>Report a problem<small>Send a note and recent errors to your configured sync server</small></span><b>Report</b>`;
    problem.addEventListener("click", reportProblem);
    const server = document.createElement("button");
    server.className = "dxtv-row dxtv-settings-entry";
    server.innerHTML = forDevice(`<span>Streaming server for torrents<small>Torrents play through Vera running on a computer on your network, or on this TV if you switch on Play torrents on this TV (Vera settings). Debrid streams don't need either</small></span><b>Find</b>`);
    server.addEventListener("click", () => findServer());
    const who = document.createElement("button");
    who.className = "dxtv-row dxtv-settings-entry";
    who.innerHTML = `<span>Who's watching?<small>Add viewers and switch between them. Each viewer has their own library and Continue Watching</small></span><b>Open</b>`;
    who.addEventListener("click", () => { if (window.__dxbi && window.__dxbi.whoIsWatching) window.__dxbi.whoIsWatching.open(); });
    const layout = document.createElement("button");
    layout.className = "dxtv-row dxtv-settings-entry";
    layout.innerHTML = `<span>Customise Home<small>Move, hide or rename Home's rows, whichever addon they come from</small></span><b>Open</b>`;
    layout.addEventListener("click", () => { if (window.__dxbi && window.__dxbi.homeLayout) window.__dxbi.homeLayout.open(); });
    if (newPage) {
      const head = newPage.querySelector('[class*="head-"]');
      if (head && head.parentElement === newPage) head.after(entry, who, layout, server, problem);
      else newPage.prepend(entry, who, layout, server, problem);
    } else {
      content.prepend(entry, who, layout, server, problem);
    }
  }

  function installRemoteInputLock() {
    const typable = (t) => t && t.tagName === "INPUT" && !/^(checkbox|radio|button|submit|reset|color|file|range|hidden)$/.test(t.type);
    let lastTouch = 0;
    window.addEventListener("pointerdown", () => { lastTouch = Date.now(); }, true);
    window.addEventListener("focusin", (e) => {
      const t = e.target;
      if (!typable(t) || t.readOnly || t.dataset.dxtvTyping || t.closest(".dxtv-modal")) return;
      if (Date.now() - lastTouch < 1000) return;
      t.readOnly = true;
      t.dataset.dxtvLocked = "1";
    }, true);
    window.addEventListener("focusout", (e) => {
      const t = e.target;
      if (!t || !t.dataset) return;
      if (t.dataset.dxtvLocked) {
        t.readOnly = false;
        delete t.dataset.dxtvLocked;
      }
      delete t.dataset.dxtvTyping;
    }, true);
    window.addEventListener("keydown", (e) => {
      const t = e.target;
      if (e.key !== "Enter" || !typable(t) || !t.dataset.dxtvLocked) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      t.blur();
      t.dataset.dxtvTyping = "1";
      t.focus();
      t.click();
    }, true);
  }

  let searchWatch = 0;
  function resultsFirst() {
    clearInterval(searchWatch);
    const since = Date.now();
    searchWatch = setInterval(() => {
      if (!/^#\/search\?search=./.test(window.location.hash) || Date.now() - since > 4000) {
        clearInterval(searchWatch);
        return;
      }
      const field = document.activeElement;
      const first = document.querySelector('#app [class*="search-content"] [class*="meta-item-container"] a[href], #app [class*="search-content"] [class*="meta-item-container"] [tabindex]');
      if (field && field.tagName === "INPUT") field.blur();
      if (first) {
        first.focus({ preventScroll: true });
        clearInterval(searchWatch);
      }
    }, 100);
  }

  // The remote's Back button: closes what's open, otherwise goes back a screen.
  const back = (tv.back = () => {
    if (openModal) { closeModal(); return true; }
    if (window.__dxbi && typeof window.__dxbi.veraTv2HasModal === "function" && window.__dxbi.veraTv2HasModal() && typeof window.__dxbi.veraTv2Back === "function" && window.__dxbi.veraTv2Back()) return true;
    if (window.__dxbi && typeof window.__dxbi.closeTrailer === "function" && window.__dxbi.closeTrailer()) return true;
    const sheet = document.querySelector(".dxe-modal");
    if (sheet) {
      const close = sheet.querySelector("[data-act=close]");
      if (close) close.click(); else sheet.remove();
      return true;
    }
    if (window.__dxbi && typeof window.__dxbi.closeParty === "function" && window.__dxbi.closeParty()) return true;
    if (window.__dxbi && typeof window.__dxbi.closePreview === "function" && window.__dxbi.closePreview()) return true;
    const who = window.__dxbi && window.__dxbi.whoIsWatching;
    if (who && who.el) { who.back(); return true; }
    // (not one on the page underneath, which Stremio keeps in the document, hidden)
    const stremioModal = [...document.querySelectorAll('[class*="modal-container"]')].find((el) => el.getClientRects().length);
    if (stremioModal) {
      const close = stremioModal.querySelector('[class*="close-button"]');
      if (close) { close.click(); return true; }
    }
    if (window.__dxbi && typeof window.__dxbi.veraTv2Back === "function" && window.__dxbi.veraTv2Back()) return true;
    const menu = document.querySelector('[class*="menu-container"][class*="open"], [class*="popup-menu-container"], [class*="menu-container"][class*="menu-direction"]');
    if (menu) {
      const toggle = menu.parentElement;
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      setTimeout(() => { if (toggle && toggle.isConnected) toggle.focus({ preventScroll: true }); }, 60);
      return true;
    }
    const route = (window.location.hash || "#/").replace(/^#\/?/, "").split(/[/?]/)[0];
    if (!route || route === "board") return false;
    if (tv.goBack) tv.goBack();
    else window.history.back();
    return true;
  });

  function startShell() {
    ensureStyle();
    new MutationObserver(ensureSettingsEntry).observe(document.body, { childList: true, subtree: true });
  }

  return {
    installViewport,
    ensureStyle,
    dialog,
    closeModal,
    closeOwnedModal,
    toast,
    findServer,
    reportProblem,
    settingsSheet,
    ensureSettingsEntry,
    installRemoteInputLock,
    resultsFirst,
    back,
    startShell,
  };
}
