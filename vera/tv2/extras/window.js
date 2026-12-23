// Vera TV2: Extras modal window framework, on-screen keyboards, and account actions
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    "use strict";
    if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;

    const T = VERA_TV2;
    const esc = (s) => T.esc(s);
    const AVATAR_SEL = '#app [class*="horizontal-nav-bar"] [class*="nav-menu-popup-label"]';
    const isArrow = (e) => !!e && (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown");
    const isBackKey = (e) => !!e && (e.key === "Escape" || e.key === "GoBack" || e.key === "BrowserBack" || e.keyCode === 4);
    const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
    const isDisabled = (el) => !!el && (el.disabled === true || (typeof el.getAttribute === "function" && el.getAttribute("disabled") !== null));
    const focusEl = (el) => {
      if (!el || typeof el.focus !== "function") return;
      try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (__) {} }
      if (typeof el.scrollIntoView === "function") { try { el.scrollIntoView({ block: "nearest" }); } catch (_) {} }
    };
    const mapCol = (ci, from, to) => (from === to ? ci : Math.max(0, Math.min(to - 1, Math.round(((ci + 0.5) / from) * to - 0.5))));

    function focusablesIn(sheet) {
      return [...sheet.querySelectorAll("[data-k]")].filter((el) => !isDisabled(el) && el.offsetParent !== null);
    }

    function rowsIn(sheet) {
      const rows = [];
      const at = new Map();
      for (const el of focusablesIn(sheet)) {
        const r = (el.dataset && (el.dataset.r || el.dataset.k)) || "";
        if (!at.has(r)) { at.set(r, rows.length); rows.push([]); }
        rows[at.get(r)].push(el);
      }
      return rows;
    }

    function move2d(sheet, key) {
      const rows = rowsIn(sheet);
      if (!rows.length) return false;
      const active = document.activeElement;
      let ri = -1;
      let ci = -1;
      rows.forEach((row, i) => { const j = row.indexOf(active); if (j >= 0) { ri = i; ci = j; } });
      if (ri < 0) { focusEl(rows[0][0]); return true; }
      let target = null;
      if (key === "ArrowLeft") target = rows[ri][ci - 1] || null;
      else if (key === "ArrowRight") target = rows[ri][ci + 1] || null;
      else {
        const to = rows[ri + (key === "ArrowDown" ? 1 : -1)];
        const kb = (row) => (row[0] && typeof row[0].closest === "function" ? row[0].closest(".vx-kb") : null);
        if (to) target = to[kb(to) && kb(to) === kb(rows[ri]) ? mapCol(ci, rows[ri].length, to.length) : Math.min(ci, to.length - 1)];
      }
      if (target) focusEl(target);
      return true;
    }

    function typedChar(e) {
      if (!e || e.ctrlKey || e.metaKey || e.altKey) return null;
      if (e.key === "Backspace") return "\b";
      if (typeof e.key === "string" && e.key.length === 1) return e.key;
      return null;
    }

    function openWindow(spec) {
      const w = { s: spec.state || {}, closed: false, entry: null, last: "", timers: new Set(), intervals: new Set() };
      w.render = () => spec.render(w);
      w.refresh = (focusKey) => {
        if (w.closed || !w.entry) return;
        const sheet = w.entry.sheet;
        const active = document.activeElement;
        const was = active && sheet && typeof sheet.contains === "function" && sheet.contains(active) && active.dataset ? active.dataset.k : "";
        const html = w.render();
        if (html === w.last && !focusKey) return;
        w.last = html;
        w.entry.update(html);
        if (!sheet || typeof sheet.querySelector !== "function") return;
        const want = focusKey || was;
        const target = (want && focusablesIn(sheet).find((el) => el.dataset.k === want)) || null;
        if (target) focusEl(target);
        else if (!sheet.contains(document.activeElement)) focusEl(sheet.querySelector("[data-autofocus]:not([disabled])") || focusablesIn(sheet)[0]);
      };
      w.later = (ms, fn) => {
        const t = setTimeout(() => { w.timers.delete(t); if (!w.closed) fn(); }, ms);
        w.timers.add(t);
        return t;
      };
      w.every = (ms, fn) => {
        const t = setInterval(() => { if (!w.closed) fn(); }, ms);
        w.intervals.add(t);
        return t;
      };
      w.stopTimer = (t) => {
        if (!t) return;
        clearTimeout(t);
        clearInterval(t);
        w.timers.delete(t);
        w.intervals.delete(t);
      };
      w.close = (restore = true) => { if (w.entry) w.entry.close(restore); };
      w.last = w.render();
      w.entry = T.openModal({
        kind: "center",
        className: `vx-win ${spec.className || ""}`.trim(),
        anchorEl: spec.anchorEl || null,
        restoreSelector: AVATAR_SEL,
        html: w.last,
        onMount(sheet, entry) {
          w.entry = entry;
          sheet.addEventListener("click", (e) => {
            const btn = e.target && e.target.closest ? e.target.closest("[data-act]") : null;
            if (!btn || isDisabled(btn) || w.closed) return;
            if (typeof e.preventDefault === "function") e.preventDefault();
            spec.act(btn.dataset.act, btn, w);
          });
        },
        onClose() {
          w.closed = true;
          for (const t of w.timers) clearTimeout(t);
          for (const t of w.intervals) clearInterval(t);
          w.timers.clear();
          w.intervals.clear();
          if (typeof spec.close === "function") { try { spec.close(w); } catch (err) { log("tv2 extras close", err); } }
        },
        onKeyDown(e, entry) {
          if (w.closed || isBackKey(e)) return false;
          if (typeof spec.key === "function" && spec.key(e, w) === true) {
            if (typeof e.preventDefault === "function") e.preventDefault();
            return true;
          }
          if (isArrow(e) && move2d((entry && entry.sheet) || w.entry.sheet, e.key)) {
            if (typeof e.preventDefault === "function") e.preventDefault();
            return true;
          }
          return false;
        },
      });
      const focusInitial = () => {
        if (w.closed || !w.entry || !w.entry.sheet) return;
        const sheet = w.entry.sheet;
        const auto = sheet.querySelector("[data-autofocus]:not([disabled])") || focusablesIn(sheet)[0];
        if (auto) focusEl(auto);
      };
      focusInitial();
      // Stremio's avatar menu unmounts a tick after click and can drop focus to body; re-anchor if needed
      w.later(60, () => {
        if (!w.closed && w.entry && w.entry.sheet && typeof w.entry.sheet.contains === "function" && !w.entry.sheet.contains(document.activeElement)) {
          focusInitial();
        }
      });
      if (typeof spec.open === "function") spec.open(w);
      return w;
    }

    function keyboardHtml(id, rows, { shift = false } = {}) {
      return `<div class="vx-kb" data-kb="${esc(id)}">${rows.map((row, ri) => {
        const keys = typeof row === "string" ? [...row].map((c) => ({ c, label: shift ? c.toUpperCase() : c })) : row;
        return `<div class="vx-kb-row">${keys.map((k, ci) => `<button type="button" class="vx-key${k.wide ? " wide" : ""}${k.on ? " on" : ""}" data-k="${esc(id)}-${ri}-${ci}" data-r="${esc(id)}-${ri}" data-act="${esc(k.act || "key")}" data-c="${esc(k.c == null ? "" : k.c)}">${esc(k.label)}</button>`).join("")}</div>`;
      }).join("")}</div>`;
    }

    const TEXT_ROWS = (shift) => ["1234567890", "qwertyuiop", "asdfghjkl'", "zxcvbnm,.?",
      [{ label: "Aa", act: "shift", on: shift }, { label: "Space", act: "key", c: " ", wide: true }, { label: "⌫ Delete", act: "del" }, { label: "Clear", act: "clear" }]];
    const SHARE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const PARTY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

    const codeRows = (alphabet) => {
      const rows = [];
      for (let i = 0; i < alphabet.length; i += 8) rows.push(alphabet.slice(i, i + 8));
      rows.push([{ label: "⌫ Delete", act: "del", wide: true }, { label: "Clear", act: "clear", wide: true }]);
      return rows;
    };

    function applyKey(value, ch, { max = 1500, allow = null, upper = false } = {}) {
      const v = String(value || "");
      if (ch === "\b") return v.slice(0, -1);
      if (ch === "clear") return "";
      let c = String(ch || "");
      if (upper) c = c.toUpperCase();
      if (allow && !allow.includes(c)) return v;
      return (v + c).slice(0, max);
    }

    const toggleHtml = (k, act, label, sub, on, extra = "") =>
      `<button type="button" class="vx-toggle${on ? " is-on" : ""}" data-k="${k}" data-r="${k}" data-act="${act}" aria-pressed="${on ? "true" : "false"}"${extra}><span class="vx-lf"><b>${esc(label)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span><i class="vx-sw" aria-hidden="true"></i></button>`;

    const saveSetting = (key, value) => {
      if (typeof settingsSaved === "function") settingsSaved({ ...settings, [key]: value });
      else settings[key] = value;
    };

    const viewerNow = () => {
      try { return (typeof viewers !== "undefined" && viewers && viewers.current()) || null; } catch (_) { return null; }
    };

    const safePoster = (p) => (typeof p === "string" && /^https:\/\/[^\s"'()<>\\]+$/.test(p) ? p : "");

    const minSec = (ms) => {
      const s = Math.max(0, Math.ceil(ms / 1000));
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    };

    const dayText = (ms) => {
      try { return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" }); } catch (_) { return ""; }
    };

    function createExtrasWindow() {
      let signedOutEl = null;

      function showSignedOutScreen() {
        if (signedOutEl) signedOutEl.remove();
        signedOutEl = document.createElement("div");
        signedOutEl.className = "vera-tv2-signedout vera-tv2-added";
        signedOutEl.setAttribute("role", "dialog");
        signedOutEl.setAttribute("aria-modal", "true");
        signedOutEl.setAttribute("data-no-focus-lock", "true");
        signedOutEl.innerHTML = `
          <div class="wm">VERA</div>
          <h1>Signed out</h1>
          <p>Sign back in to pick a profile and watch.</p>
          <button class="vera-tv2-btn" data-act="signin">Sign in</button>
        `;
        signedOutEl.querySelector('[data-act="signin"]').addEventListener("click", () => {
          if (signedOutEl) { signedOutEl.remove(); signedOutEl = null; }
          location.hash = "#/intro";
        });
        document.body.appendChild(signedOutEl);
        const btn = signedOutEl.querySelector("button");
        if (btn) btn.focus();
      }

      function openSignOutConfirm(anchorEl, onConfirm) {
        T.openModal({
          kind: "anchored",
          anchorEl,
          html: `
            <h2>Sign out?</h2>
            <p>You'll need to sign in again to access your Stremio account on this TV.</p>
            <div class="vera-tv2-btns">
              <button class="vera-tv2-btn" data-act="cancel">Cancel</button>
              <button class="vera-tv2-btn vera-tv2-btn-danger" data-act="signout">Sign out</button>
            </div>
          `,
          onMount(sheet, entry) {
            sheet.addEventListener("click", (e) => {
              const btn = e.target.closest("[data-act]");
              if (!btn) return;
              const act = btn.dataset.act;
              entry.close(act !== "signout");
              if (act === "signout") {
                if (typeof onConfirm === "function") onConfirm();
                showSignedOutScreen();
              }
            });
          },
        });
      }

      function openCheckUpdates(anchorEl) {
        const enhApi = window.StremioEnhancedAPI || {};
        const ver = typeof PLUGIN_VERSION !== "undefined" ? PLUGIN_VERSION : "";
        if (typeof enhApi.veraCheckUpdates === "function") {
          try { enhApi.veraCheckUpdates(); } catch (_) {}
        }
        T.openModal({
          kind: "anchored",
          anchorEl,
          html: `
            <h2>Check for updates</h2>
            <p>Vera TV ${ver ? `v${esc(ver)}` : ""} is checking for the latest release.</p>
            <div class="vera-tv2-btns"><button class="vera-tv2-btn" data-act="close">OK</button></div>
          `,
          onMount(sheet, entry) {
            sheet.addEventListener("click", (e) => {
              if (e.target.closest('[data-act="close"]')) entry.close(true);
            });
          },
        });
      }

      function cleanupSignedOut() {
        if (signedOutEl) {
          signedOutEl.remove();
          signedOutEl = null;
        }
      }

      return {
        T,
        esc,
        AVATAR_SEL,
        isArrow,
        isBackKey,
        plural,
        isDisabled,
        focusEl,
        move2d,
        typedChar,
        openWindow,
        keyboardHtml,
        TEXT_ROWS,
        SHARE_ALPHABET,
        PARTY_ALPHABET,
        codeRows,
        applyKey,
        toggleHtml,
        saveSetting,
        viewerNow,
        safePoster,
        minSec,
        dayText,
        openSignOutConfirm,
        showSignedOutScreen,
        openCheckUpdates,
        cleanupSignedOut,
      };
    }

    T._parts = T._parts || {};
    T._parts.createExtrasWindow = createExtrasWindow;
  })();
}
