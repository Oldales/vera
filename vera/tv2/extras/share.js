// Vera TV2: Share your setup window (veraShare: Share this TV | Use a code)
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    "use strict";
    if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;

    const SHARE_OPTIONS = [
      ["home", "Home rows", "Your Home's row order, hidden rows and names"],
      ["settings", "Vera settings", "Search, ratings, Quick Play and Vera's other settings"],
      ["keys", "API keys", "Your TMDB, MDBList and TVDB keys. Your OpenRouter key is never shared."],
      ["keep", "Keep up to date", "Your later changes reach them when their Vera opens"],
    ];

    function createExtrasShare(winApi) {
      const {
        T,
        esc,
        isArrow,
        plural,
        focusEl,
        move2d,
        typedChar,
        openWindow,
        keyboardHtml,
        SHARE_ALPHABET,
        codeRows,
        applyKey,
        toggleHtml,
        minSec,
        dayText,
      } = winApi;

      function shareTabHtml(s) {
        const st = s.st;
        if (!st) return `<p class="vx-muted vx-loading">Loading your setup…</p>`;
        if (st.signedIn === false) return `<div class="vx-empty"><b>Sign in to Stremio first</b><p>Sharing copies your addons, Home and settings from your Stremio account. Sign in on this TV, then come back.</p></div>`;
        if (st.error) return `<p class="vx-err">${esc(st.error)}</p><div class="vx-actions"><button type="button" class="vx-btn" data-k="reload" data-r="reload" data-act="reload">Try again</button></div>`;
        const o = st.options || {};
        const initial = esc(String(st.name || "?").trim().charAt(0).toUpperCase() || "?");
        const sub = (key, text) => {
          if (key === "home" && !st.hasHome) return `${text}. You haven't changed Home yet.`;
          if (key === "keys" && st.allowShareCredentials === false) return "API key sharing is disabled on this sync server.";
          if (key === "keys" && !st.hasKeys) {
            return st.hasBorrowedKeys ? "Keys shared with you stay with you: they're never passed on." : "You haven't added any API keys.";
          }
          return text;
        };
        const keysLocked = st.allowShareCredentials === false || (!o.keys && !st.hasKeys);
        const code = s.code;
        let codeHtml;
        if (code && code.state === "waiting") {
          codeHtml = `<div class="vx-code" aria-label="Code ${esc(code.code.split("").join(" "))}">${code.code.split("").map((c) => `<span>${esc(c)}</span>`).join("")}</div>
            <p class="vx-count">Ends in <b>${minSec(code.deadline - Date.now())}</b> · Type it in Share your setup › Use a code on their Vera</p>
            <div class="vx-actions"><button type="button" class="vx-btn" data-k="cancel-code" data-r="code" data-act="cancel-code">Cancel code</button></div>`;
        } else {
          const ended = code && code.state === "used"
            ? `<p class="vx-ok">${esc((code.member && (code.member.name || code.member.email)) || "Someone")} used your code.</p>`
            : code && code.state === "ended" ? `<p class="vx-muted">That code has ended.</p>` : "";
          codeHtml = `${ended}<p class="vx-note">Addon URLs may contain embedded debrid tokens or keys — only share with people you trust, or self-host your own sync server.</p>
            <div class="vx-actions"><button type="button" class="vx-btn vx-primary" data-k="make" data-r="code" data-act="make"${s.busy === "make" || s.busy === "opt-keys" ? " disabled" : ""}>${s.busy === "make" ? "Making a code…" : "Make a 6-character code"}</button></div>
            <p class="vx-muted">One code for one account. It works for 15 minutes.</p>`;
        }
        const links = (st.links || []).map((l, i) => `<div class="vx-person">
            <div class="vx-pname"><b>${esc(l.name || l.email || "Someone")}</b><small>${l.keep ? `Kept up to date · since ${esc(dayText(l.since))}` : "Copied once"}${l.keep && l.latest ? " · has your latest" : ""}</small></div>
            ${l.keep ? `<button type="button" class="vx-chip is-on" data-k="keep-${i}" data-r="link-${i}" data-act="link-keep" data-i="${i}">Stop updates</button>` : ""}
            <button type="button" class="vx-chip vx-danger${s.stopArm === i ? " is-armed" : ""}" data-k="stop-${i}" data-r="link-${i}" data-act="link-stop" data-i="${i}">${s.stopArm === i ? "Press again to stop" : "Stop sharing"}</button>
          </div>`).join("");
        const from = (st.from || []).map((f, i) => `<div class="vx-person"><div class="vx-pname"><b>${esc(f.name || "Someone")}</b><small>${f.keep ? "Their changes reach you when Vera opens" : "You have a copy of their setup"}</small></div>
            <button type="button" class="vx-chip vx-danger${s.leaveArm === i ? " is-armed" : ""}" data-k="leave-${i}" data-r="from-${i}" data-act="from-leave" data-i="${i}">${s.leaveArm === i ? "Press again to leave" : "Leave"}</button></div>`).join("");
        return `<div class="vx-acct"><span class="vx-av">${initial}</span><div><b>${esc(st.name || "This profile")}</b><small>${esc([st.email, plural(Number(st.addons) || 0, "addon")].filter(Boolean).join(" · "))}</small></div></div>
          <div class="vx-label">What they get <span>(your addons always go)</span></div>
          ${SHARE_OPTIONS.map(([key, label, text]) => toggleHtml(`opt-${key}`, "opt", label, sub(key, text), !!o[key], ` data-opt="${key}"${s.busy === `opt-${key}` ? " disabled" : ""}${key === "keys" && keysLocked ? ' aria-disabled="true"' : ""}`)).join("")}
          ${s.optErr ? `<p class="vx-err">${esc(s.optErr)}</p>` : ""}
          <div class="vx-label">Code</div>
          ${codeHtml}
          ${s.codeErr ? `<p class="vx-err">${esc(s.codeErr)}</p>` : ""}
          ${links ? `<div class="vx-label">Getting your setup</div>${links}` : ""}
          ${s.linkErr ? `<p class="vx-err">${esc(s.linkErr)}</p>` : ""}
          ${from ? `<div class="vx-label">Setups you use</div>${from}` : ""}`;
      }

      function codeTabHtml(s) {
        if (s.st && s.st.signedIn === false) return `<div class="vx-empty"><b>Sign in to Stremio first</b><p>A setup is copied into your Stremio account. Sign in on this TV, then type the code.</p></div>`;
        if (s.view === "preview" && s.peek) {
          const p = s.peek;
          const addons = Array.isArray(p.addons) ? p.addons : [];
          const shown = addons.slice(0, 8);
          const mine = Array.isArray(p.mine) ? p.mine.length : 0;
          const settingKeys = Array.isArray(p.settingKeys) ? p.settingKeys : [];
          const badges = [
            p.home && "Home rows",
            p.settings && (settingKeys.length ? `Vera settings (${settingKeys.length})` : "Vera settings"),
            p.keys && "API keys",
          ].filter(Boolean);
          return `<div class="vx-preview"><h3>${esc(p.name || "Someone")}'s setup</h3>
            <p class="vx-muted">${plural(addons.length, "addon")}${p.keep ? " · kept up to date" : " · a one-time copy"}</p>
            <ul class="vx-addons">${shown.map((a) => `<li>${esc(a.name)}${a.host ? ` <small>(${esc(a.host)}${a.insecure ? " · HTTP" : ""})</small>` : ""}</li>`).join("")}${addons.length > shown.length ? `<li class="more">and ${addons.length - shown.length} more</li>` : ""}</ul>
            ${badges.length ? `<div class="vx-badges">${badges.map((b) => `<span>${esc(b)}</span>`).join("")}</div>` : ""}
            ${p.settings && settingKeys.length ? `<p class="vx-note">Settings included: ${esc(settingKeys.slice(0, 10).join(", "))}${settingKeys.length > 10 ? ` and ${settingKeys.length - 10} more` : ""}.</p>` : ""}
            ${p.keys ? `<p class="vx-note">Vera receives ${p.name ? `${esc(p.name)}'s` : "their"} TMDB, MDBList and TVDB keys to use until you add your own. Keys stop syncing when ${p.name ? `${esc(p.name)} stops` : "they stop"} sharing, but owners should rotate a key if they want to revoke access completely.</p>` : ""}
            <p class="vx-note">Your own addons stay${mine ? ` (${plural(mine, "addon")})` : ""}: theirs go first, in their order.${p.keep ? " Their later changes reach you when Vera opens." : ""}</p></div>
            <div class="vx-actions"><button type="button" class="vx-btn vx-primary" data-k="apply" data-r="pv" data-act="apply" data-autofocus>Use this setup</button><button type="button" class="vx-btn" data-k="code-back" data-r="pv" data-act="code-back">Back</button></div>`;
        }
        if (s.view === "apply") {
          const a = s.apply || {};
          const steps = (a.steps || []).map((x) => `<li class="is-${x.status}"><i aria-hidden="true"></i><span>${esc(x.label)}</span><em>${x.status === "done" ? "Done" : x.status === "work" ? "Working…" : x.status === "fail" ? "Failed" : ""}</em></li>`).join("");
          const done = a.done
            ? `<p class="vx-ok">You're set up with ${esc((a.taken && a.taken.name) || "their")}'s setup.</p><div class="vx-actions"><button type="button" class="vx-btn vx-primary" data-k="apply-done" data-r="ap" data-act="close" data-autofocus>Done</button></div>`
            : a.error
              ? `<p class="vx-err">${esc(a.error)}</p><div class="vx-actions"><button type="button" class="vx-btn vx-primary" data-k="apply-retry" data-r="ap" data-act="apply-retry">Try again</button><button type="button" class="vx-btn" data-k="apply-close" data-r="ap" data-act="close">Close</button></div>`
              : `<p class="vx-muted">${esc(a.msg || "Setting you up…")} Keep this window open.</p>`;
          return `<div class="vx-preview"><h3>Setting you up</h3><ol class="vx-steps">${steps}</ol>${done}</div>`;
        }
        const entry = s.entry || "";
        const slots = Array.from({ length: 6 }, (_, i) => `<span class="${i < entry.length ? "is-set" : i === entry.length ? "is-next" : ""}">${esc(entry[i] || "")}</span>`).join("");
        return `<p class="vx-muted">Type the 6-character code from the other person's Vera.</p>
          <div class="vx-code vx-code-entry" aria-label="Code typed: ${esc(entry)}">${slots}</div>
          ${keyboardHtml("sk", codeRows(SHARE_ALPHABET))}
          <div class="vx-actions"><button type="button" class="vx-btn vx-primary" data-k="lookup" data-r="lookup" data-act="lookup"${s.busy === "peek" ? " disabled" : ""}>${s.busy === "peek" ? "Looking up…" : "Look up code"}</button></div>
          ${s.peekErr ? `<p class="vx-err">${esc(s.peekErr)}</p>` : ""}`;
      }

      function shareRender(w) {
        const s = w.s;
        const tab = (id, label) => `<button type="button" class="vx-tab${s.tab === id ? " is-on" : ""}" role="tab" aria-selected="${s.tab === id}" data-k="tab-${id}" data-r="tabs" data-act="tab" data-tab="${id}"${s.tab === id ? " data-autofocus" : ""}>${esc(label)}</button>`;
        return `<div class="vx-head"><h2>Share your setup</h2><div class="vx-tabs" role="tablist">${tab("share", "Share this TV")}${tab("code", "Use a code")}</div></div>
          <div class="vx-body">${s.tab === "share" ? shareTabHtml(s) : codeTabHtml(s)}</div>`;
      }

      async function shareLoad(w) {
        const st = await Promise.resolve(veraShare.state()).catch((e) => ({ signedIn: true, error: (e && e.message) || "Couldn't load Share your setup." }));
        w.s.st = st || { signedIn: true, error: "Couldn't load Share your setup." };
        w.refresh();
      }

      function shareCodeTick(w) {
        const s = w.s;
        const code = s.code;
        if (!code || code.state !== "waiting") return;
        if (code.deadline - Date.now() <= 0) {
          code.state = "ended";
          w.refresh();
          return;
        }
        const count = w.entry && w.entry.sheet && w.entry.sheet.querySelector(".vx-count b");
        if (count) count.textContent = minSec(code.deadline - Date.now());
        s.ticks = (s.ticks || 0) + 1;
        if (s.ticks % 5 || s.polling) return;
        s.polling = true;
        Promise.resolve(veraShare.ask("codeState", { code: code.code })).then((r) => {
          if (s.code !== code || code.state !== "waiting" || !r) return;
          if (r.state === "used") {
            code.state = "used";
            code.member = r.member || null;
            shareLoad(w);
          } else if (r.state === "ended") code.state = "ended";
          w.refresh();
        }).catch(() => {}).finally(() => { s.polling = false; });
      }

      async function shareApply(w) {
        const s = w.s;
        if (s.applying) return;
        s.applying = true;
        s.view = "apply";
        const a = s.apply || (s.apply = { steps: [], taken: null });
        a.error = "";
        try {
          if (!a.taken) {
            a.msg = "Taking the setup…";
            w.refresh();
            const t = await Promise.resolve(veraShare.take(s.peek && s.peek.code)).catch((e) => ({ error: e && e.message }));
            if (!t || t.error) { a.error = (t && t.error) || "Couldn't take that setup. Try again."; return; }
            a.taken = t;
            a.steps = [
              { id: "addons", label: `Copying ${plural(Number(t.addons) || 0, "addon")}` },
              t.home && { id: "home", label: "Home rows" },
              (t.settings || t.keys) && { id: "settings", label: t.settings && t.keys ? "Vera settings and API keys" : t.keys ? "API keys" : "Vera settings" },
              { id: "done", label: "Finishing" },
            ].filter(Boolean).map((x) => ({ ...x, status: "wait" }));
          }
          a.msg = "Setting you up…";
          for (const step of a.steps) {
            if (step.status === "done") continue;
            step.status = "work";
            w.refresh();
            const r = await Promise.resolve(veraShare.step(a.taken.owner, step.id)).catch((e) => ({ error: e && e.message }));
            if (!r || r.error) {
              step.status = "fail";
              a.error = (r && r.error) || "That step didn't finish. Try again.";
              return;
            }
            step.status = "done";
          }
          a.done = true;
          if (w.closed) T.toast(`You're set up with ${a.taken.name || "their"}'s setup`);
        } finally {
          s.applying = false;
          w.refresh(a.done ? "apply-done" : a.error ? "apply-retry" : "");
        }
      }

      async function shareAct(name, el, w) {
        const s = w.s;
        if (name === "close") { w.close(true); return; }
        if (name === "tab") {
          const tab = el.dataset.tab === "code" ? "code" : "share";
          if (s.tab !== tab) { s.tab = tab; s.stopArm = null; w.refresh(`tab-${tab}`); }
          return;
        }
        if (name === "reload") { s.st = null; w.refresh(); await shareLoad(w); w.refresh("tab-share"); return; }
        if (name === "opt") {
          const key = el.dataset.opt;
          if (!s.st || !s.st.options || !(key in s.st.options) || s.busy) return;
          const want = !s.st.options[key];
          if (key === "keys" && want && !s.st.hasKeys) return;
          if (key !== "keys") s.st.options = { ...s.st.options, [key]: want };
          s.busy = `opt-${key}`;
          s.optErr = "";
          w.refresh(`opt-${key}`);
          const r = await Promise.resolve(veraShare.updateOptions({ [key]: want })).catch((e) => ({ error: e && e.message }));
          s.busy = null;
          if (!r || r.error) {
            s.optErr = (r && r.error) || (key === "keys" ? "Vera couldn't confirm the API key choice yet." : "Couldn't save that. Try again.");
            if (typeof veraShare.options === "function") s.st.options = veraShare.options();
          } else {
            const next = { ...s.st.options };
            for (const k of Object.keys(next)) if (typeof r[k] === "boolean") next[k] = r[k];
            s.st.options = next;
          }
          w.refresh(`opt-${key}`);
          return;
        }
        if (name === "make") {
          if (s.busy) return;
          s.busy = "make";
          s.codeErr = "";
          const expectedKeys = !!(s.st && s.st.options && s.st.options.keys);
          w.refresh("make");
          const r = await Promise.resolve(veraShare.makeCode(expectedKeys)).catch((e) => ({ error: e && e.message, reason: e && e.reason }));
          if (!r || r.error || !r.code) {
            const errMsg = (r && r.error) || "Couldn't make a code. Try again.";
            const shouldRefresh = !!(r && (
              r.reason === "staleKeys"
              || r.reason === "noKeys"
              || r.reason === "changed"
              || /changed on another device|wasn't saved for sharing|no shareable API keys/i.test(r.error || "")
            ));
            if (shouldRefresh) await shareLoad(w);
            s.busy = null;
            s.codeErr = errMsg;
            w.refresh("make");
            return;
          }
          s.busy = null;
          const left = Math.max(0, (Number(r.expires) || 0) - (Number(r.now) || 0)) || 15 * 60000;
          s.code = { code: String(r.code), deadline: Date.now() + left, state: "waiting" };
          s.ticks = 0;
          w.refresh("cancel-code");
          return;
        }
        if (name === "cancel-code") {
          const code = s.code;
          if (!code || s.busy) return;
          s.busy = "cancel";
          try {
            await veraShare.ask("cancel", { code: code.code });
            if (s.code === code) s.code = null;
            s.codeErr = "";
          } catch (e) {
            s.codeErr = (e && e.message) || "Couldn't cancel the code. Try again.";
          }
          s.busy = null;
          w.refresh("make");
          return;
        }
        if (name === "link-keep" || name === "link-stop") {
          const i = Number(el.dataset.i);
          const l = s.st && s.st.links && s.st.links[i];
          if (!l || s.busy) return;
          if (name === "link-keep" && !l.keep) return;
          if (name === "link-stop" && s.stopArm !== i) { s.stopArm = i; s.leaveArm = null; w.refresh(`stop-${i}`); return; }
          s.stopArm = null;
          s.leaveArm = null;
          s.busy = name;
          s.linkErr = "";
          try {
            if (name === "link-keep") await veraShare.ask("keep", { member: l.id, keep: false });
            else await veraShare.ask("stop", { member: l.id });
          } catch (e) {
            s.linkErr = (e && e.message) || "Couldn't change that. Try again.";
          }
          s.busy = null;
          await shareLoad(w);
          const n = (s.st && s.st.links || []).length;
          w.refresh(n ? `stop-${Math.min(i, n - 1)}` : "make");
          return;
        }
        if (name === "from-leave") {
          const i = Number(el.dataset.i);
          const f = s.st && s.st.from && s.st.from[i];
          if (!f || s.busy) return;
          if (s.leaveArm !== i) { s.leaveArm = i; s.stopArm = null; w.refresh(`leave-${i}`); return; }
          s.leaveArm = null;
          s.stopArm = null;
          s.busy = "from-leave";
          s.linkErr = "";
          try {
            const r = await Promise.resolve(veraShare.leave(f.owner));
            if (r && r.error) s.linkErr = r.error;
          } catch (e) {
            s.linkErr = (e && e.message) || "Couldn't leave that setup. Try again.";
          }
          s.busy = null;
          await shareLoad(w);
          const n = (s.st && s.st.from || []).length;
          w.refresh(n ? `leave-${Math.min(i, n - 1)}` : "make");
          return;
        }
        if (name === "key" || name === "del" || name === "clear") {
          if (s.view !== "entry") return;
          s.entry = applyKey(s.entry, name === "key" ? el.dataset.c : name === "del" ? "\b" : "clear", { max: 6, allow: SHARE_ALPHABET, upper: true });
          s.peekErr = "";
          w.refresh();
          return;
        }
        if (name === "lookup") {
          if (s.busy) return;
          if ((s.entry || "").length !== 6) { s.peekErr = "Type all 6 characters of the code."; w.refresh("lookup"); return; }
          s.busy = "peek";
          s.peekErr = "";
          w.refresh("lookup");
          const code = s.entry;
          const p = await Promise.resolve(veraShare.peek(code)).catch((e) => ({ error: e && e.message }));
          s.busy = null;
          if (!p || p.error) { s.peekErr = (p && p.error) || "Couldn't look up that code. Try again."; w.refresh("lookup"); return; }
          s.peek = { ...p, code };
          s.view = "preview";
          w.refresh("apply");
          return;
        }
        if (name === "code-back") { s.view = "entry"; s.peek = null; w.refresh("lookup"); return; }
        if (name === "apply" || name === "apply-retry") { await shareApply(w); }
      }

      function shareKey(e, w) {
        const s = w.s;
        const sheet = w.entry && w.entry.sheet;
        const active = document.activeElement;
        if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && active && active.dataset && active.dataset.r === "tabs") {
          const tab = e.key === "ArrowLeft" ? "share" : "code";
          if (s.tab !== tab) { s.tab = tab; s.stopArm = null; w.refresh(`tab-${tab}`); }
          return true;
        }
        if (isArrow(e) && (s.stopArm != null || s.leaveArm != null) && sheet) {
          s.stopArm = null;
          s.leaveArm = null;
          move2d(sheet, e.key);
          w.refresh();
          return true;
        }
        if (s.tab === "code" && s.view === "entry" && !(s.st && s.st.signedIn === false)) {
          const ch = typedChar(e);
          if (ch && ch !== " ") {
            s.entry = applyKey(s.entry, ch, { max: 6, allow: SHARE_ALPHABET, upper: true });
            s.peekErr = "";
            w.refresh();
            return true;
          }
        }
        return false;
      }

      function openShareSetup(anchorEl) {
        if (typeof veraShare === "undefined" || !veraShare) { T.toast("Share your setup isn't available here"); return null; }
        const openNow = () => openWindow({
          className: "vx-share",
          anchorEl,
          state: { tab: "share", st: null, entry: "", view: "entry", code: null, busy: null, stopArm: null },
          render: shareRender,
          act: (name, el, win) => { shareAct(name, el, win).catch((err) => log("tv2 share", err)); },
          key: shareKey,
          open(win) {
            shareLoad(win);
            win.every(1000, () => shareCodeTick(win));
          },
        });
        const guard = (typeof restrict !== "undefined" && restrict) ? restrict : (typeof parental !== "undefined" ? parental : null);
        const kidsBlocked = !!(guard && typeof guard.kidsAge === "function" && guard.kidsAge() && !guard.unlocked);
        if (kidsBlocked) {
          const openedGen = (typeof sharedSettings !== "undefined" && sharedSettings && Number.isFinite(sharedSettings.generation)) ? sharedSettings.generation : 0;
          const openedViewer = (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" && viewers.current()) ? viewers.current().id : "";
          const openedPin = (typeof store !== "undefined" && store && typeof store.get === "function") ? store.get("parentPin", null) : undefined;
          if (typeof parentPin !== "undefined" && parentPin && typeof parentPin.check === "function") {
            Promise.resolve(parentPin.check("Share your setup needs the parental PIN.")).then((ok) => {
              if (!ok) {
                if (anchorEl && anchorEl.isConnected) focusEl(anchorEl);
                return;
              }
              const curGen = (typeof sharedSettings !== "undefined" && sharedSettings && Number.isFinite(sharedSettings.generation)) ? sharedSettings.generation : 0;
              const curViewer = (typeof viewers !== "undefined" && viewers && typeof viewers.current === "function" && viewers.current()) ? viewers.current().id : "";
              const curPin = (typeof store !== "undefined" && store && typeof store.get === "function") ? store.get("parentPin", null) : undefined;
              const pinUpgraded = typeof openedPin === "string" && typeof curPin === "string" && !openedPin.startsWith("pbkdf2$") && curPin.startsWith("pbkdf2$");
              if (curGen !== openedGen || (openedViewer && curViewer && curViewer !== openedViewer) || (openedPin !== undefined && curPin !== openedPin && !pinUpgraded)) {
                T.toast("Account, profile, or PIN changed. Open Share your setup again.");
                return;
              }
              guard.unlocked = true;
              if (typeof parental !== "undefined" && parental && parental !== guard) parental.unlocked = true;
              openNow();
            }).catch(() => {
              T.toast("Share your setup needs the parental PIN on a kids profile.");
            });
            return null;
          }
          T.toast("Share your setup needs the parental PIN on a kids profile.");
          return null;
        }
        return openNow();
      }

      return { openShareSetup };
    }

    VERA_TV2._parts = VERA_TV2._parts || {};
    VERA_TV2._parts.createExtrasShare = createExtrasShare;
  })();
}
