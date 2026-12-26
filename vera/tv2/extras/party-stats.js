// Vera TV2: Watch party, Your stats, Report a problem, and Home rows windows
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    "use strict";
    if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;

    const QUICK_SAYS = ["Ready", "Pause please", "Back in a minute"];
    const REPORT_MAX = 1500;

    function createExtrasPartyStats(winApi) {
      const {
        T,
        esc,
        plural,
        typedChar,
        openWindow,
        keyboardHtml,
        TEXT_ROWS,
        PARTY_ALPHABET,
        codeRows,
        applyKey,
        toggleHtml,
        saveSetting,
        viewerNow,
        safePoster,
      } = winApi;

      // ---- Watch party ----
      function partyPhone() {
        return typeof watchParty !== "undefined" && watchParty && watchParty.phone ? watchParty.phone : null;
      }

      function partyCodeShown(code) {
        return String(code || "").replace(/(.{4})(?=.)/g, "$1-");
      }

      // Whose lobby this is: a viewer, of an account (two accounts can both have a viewer "main"), or nobody's while a
      // deleted viewer is only held for their age limit
      const partyWho = () => {
        const held = typeof viewers !== "undefined" && typeof viewers.held === "function" && viewers.held();
        return `${typeof accountSession !== "undefined" ? accountSession.epoch : 0}:${held ? "" : (viewerNow() || {}).id || ""}`;
      };

      function partyRender(w) {
        const s = w.s;
        // (another viewer since it was drawn: what was typed, and where that was going, was the last one's)
        if (s.who !== partyWho()) Object.assign(s, { who: partyWho(), name: null, nameDraft: "", code: "", after: null, err: "", view: "main" });
        const phone = partyPhone();
        let p = null;
        try { p = phone ? phone.state() : null; } catch (err) { log("tv2 party state", err); }
        s.p = p;
        if (!p) return `<h2>Watch party</h2><p class="vx-err">Watch party isn't available on this TV.</p><div class="vx-actions"><button type="button" class="vx-btn" data-k="close" data-r="close" data-act="close">Close</button></div>`;
        if (s.view === "name") {
          return `<h2>Your name</h2><p class="vx-muted">What the others in the party see.</p>
            <div class="vx-text vx-text-line" data-k="text" data-r="text" tabindex="0" role="textbox" aria-label="Your name">${s.nameDraft ? esc(s.nameDraft) : '<span class="vx-ph">Type your name</span>'}<i class="vx-caret"></i></div>
            ${keyboardHtml("nk", TEXT_ROWS(s.shift))}
            <div class="vx-actions"><button type="button" class="vx-btn vx-primary" data-k="name-done" data-r="nd" data-act="name-done">${s.after === "start" ? "Start the party" : s.after === "join" ? "Join" : s.after === "rejoin" ? "Rejoin" : "Done"}</button><button type="button" class="vx-btn" data-k="name-cancel" data-r="nd" data-act="to-main">Cancel</button></div>
            ${s.err ? `<p class="vx-err">${esc(s.err)}</p>` : ""}`;
        }
        if (s.view === "join") {
          const code = s.code || "";
          return `<h2>Join a room</h2><p class="vx-muted">Type the room code a friend gives you (10 or 12 characters).</p>
            <div class="vx-text vx-text-line vx-roomcode" aria-label="Room code typed: ${esc(code)}">${code ? esc(partyCodeShown(code)) : '<span class="vx-ph">ABCD-EFGH-JKLM</span>'}<i class="vx-caret"></i></div>
            ${keyboardHtml("pk", codeRows(PARTY_ALPHABET))}
            <div class="vx-actions"><button type="button" class="vx-btn vx-primary" data-k="join-go" data-r="jg" data-act="join-go"${s.busy ? " disabled" : ""}>${s.busy === "join" ? "Joining…" : "Join"}</button><button type="button" class="vx-btn" data-k="join-cancel" data-r="jg" data-act="to-main">Back</button></div>
            ${s.err ? `<p class="vx-err">${esc(s.err)}</p>` : ""}`;
        }
        const off = settings.watchParty === false
          ? `<p class="vx-note">Watch party is turned off on this TV.</p><div class="vx-actions"><button type="button" class="vx-btn vx-primary" data-k="party-on" data-r="party-on" data-act="party-on" data-autofocus>Turn on Watch party</button></div>`
          : "";
        if (!p.active) {
          const name = s.name != null ? s.name : p.name;
          return `<h2>Watch party</h2><p class="vx-muted">Watch together, in sync. Everyone plays from their own addons.</p>
            ${off}
            <button type="button" class="vx-toggle vx-namebtn" data-k="name" data-r="name" data-act="edit-name"><span class="vx-lf"><b>Your name</b><small>What the others see</small></span><em>${name ? esc(name) : "Not set"}</em></button>
            <div class="vx-actions vx-col">
              <button type="button" class="vx-btn vx-primary" data-k="start" data-r="start" data-act="start"${s.busy ? " disabled" : ""}${off ? "" : " data-autofocus"}>${s.busy === "start" || p.connecting ? "Starting…" : "Start a Watch party"}</button>
              <button type="button" class="vx-btn" data-k="join-view" data-r="join-view" data-act="join-view"${s.busy ? " disabled" : ""}>Join a room</button>
              ${p.lastCode ? `<button type="button" class="vx-btn" data-k="rejoin" data-r="rejoin" data-act="rejoin"${s.busy ? " disabled" : ""}>${s.busy === "rejoin" ? "Rejoining…" : `Rejoin ${esc(p.lastCode)}`}</button>` : ""}
            </div>
            ${s.err ? `<p class="vx-err">${esc(s.err)}</p>` : ""}`;
        }
        const m = p.media;
        const poster = m && safePoster(m.poster);
        const banner = m
          ? `<div class="vx-banner">${poster ? `<img src="${esc(poster)}" alt="" loading="lazy" decoding="async">` : '<div class="vx-ph-poster"></div>'}<div><small>${m.playing ? "Now watching" : "Paused"}</small><b>${esc(m.title || "Untitled")}</b>${m.here ? "<small>You're on it</small>" : ""}</div></div>`
          : `<div class="vx-banner is-empty"><div><small>Nothing playing yet</small><b>${p.isHost ? "Play something and everyone follows" : "Waiting for the host to play something"}</b></div></div>`;
        const members = (p.members || []).map((x) => `<li><span class="vx-av">${esc(String(x.name || "?").charAt(0).toUpperCase())}</span><div><b>${esc(x.name || "Friend")}${x.self ? " (you)" : ""}${x.host ? ' <i class="vx-host">Host</i>' : ""}</b><small>${esc(x.line || "")}</small></div></li>`).join("");
        const chat = (p.chat || []).slice(-3).map((c) => `<li${c.mine ? ' class="mine"' : ""}><b>${esc(c.name || "")}</b> ${esc(c.text || "")}</li>`).join("");
        return `<div class="vx-party-head"><div><small>Room code</small><div class="vx-room">${esc(p.code || "")}</div></div><div class="vx-actions vx-head-btns">${p.code ? `<button type="button" class="vx-btn" data-k="copy-code" data-r="phead" data-act="copy-code">Copy code</button>` : ""}<span class="vx-badge ${p.connected ? "is-ok" : "is-wait"}">${p.connected ? "Connected" : "Connecting…"}</span></div></div>
          <div class="vx-cols">
            <div class="vx-col-l">${banner}<div class="vx-label">In the room (${(p.members || []).length})</div><ul class="vx-members">${members}</ul>${chat ? `<ul class="vx-chat">${chat}</ul>` : ""}</div>
            <div class="vx-col-r">
              ${toggleHtml("follow", "party-set", "Follow the host", "Open whatever the host plays", settings.partyFollow !== false, ' data-set="partyFollow" data-autofocus')}
              ${toggleHtml("activity", "party-set", "Chat & activity", "Shown briefly over the video", settings.partyActivity !== false, ' data-set="partyActivity"')}
              ${toggleHtml("sounds", "party-set", "Sounds", "Soft chimes for joins and messages", settings.partySounds !== false, ' data-set="partySounds"')}
              <div class="vx-label">Quick message</div>
              <div class="vx-says">${QUICK_SAYS.map((t, i) => `<button type="button" class="vx-chip" data-k="say-${i}" data-r="say" data-act="say" data-i="${i}">${esc(t)}</button>`).join("")}</div>
              <div class="vx-actions"><button type="button" class="vx-btn vx-danger" data-k="leave" data-r="leave" data-act="leave">Leave party</button></div>
            </div>
          </div>
          ${s.err ? `<p class="vx-err">${esc(s.err)}</p>` : ""}`;
      }

      async function partyRun(w, busy, focusKey, fn) {
        const s = w.s;
        if (s.busy) return;
        s.busy = busy;
        s.err = "";
        w.refresh();
        try {
          await fn();
          s.view = "main";
        } catch (e) {
          s.err = (e && e.message) || "That didn't work. Try again.";
        }
        s.busy = null;
        const active = s.p && s.p.active;
        w.refresh(s.err ? (s.view === "join" ? "join-go" : focusKey) : active ? "follow" : focusKey);
      }

      async function partyAct(name, el, w) {
        const s = w.s;
        const phone = partyPhone();
        if (name === "close") { w.close(true); return; }
        if (!phone) return;
        // (pressed on what was drawn for another viewer: theirs is drawn first)
        if (s.who !== partyWho()) { w.refresh(settings.watchParty === false ? "party-on" : "start"); return; }
        const myName = () => String((s.name != null ? s.name : (s.p && s.p.name)) || "").trim();
        if (name === "party-on") {
          saveSetting("watchParty", true);
          if (typeof watchParty.ensure === "function") { try { watchParty.ensure(); } catch (err) { log("tv2 party on", err); } }
          w.refresh("start");
          return;
        }
        if (name === "edit-name" || ((name === "start" || name === "join-go" || name === "rejoin") && !myName())) {
          s.after = name === "start" || name === "rejoin" ? name : name === "join-go" ? "join" : null;
          s.nameDraft = myName();
          s.shift = !s.nameDraft;
          s.view = "name";
          s.err = "";
          w.refresh("nk-1-0");
          return;
        }
        if (name === "to-main") { const back = s.view === "join" ? "join-view" : "name"; s.view = "main"; s.err = ""; w.refresh(back); return; }
        if (name === "key" || name === "del" || name === "clear" || name === "shift") {
          if (s.view === "name") {
            if (name === "shift") { s.shift = !s.shift; w.refresh(); return; }
            const ch = name === "key" ? (s.shift ? el.dataset.c.toUpperCase() : el.dataset.c) : name === "del" ? "\b" : "clear";
            s.nameDraft = applyKey(s.nameDraft, ch, { max: 24 });
            if (name === "key" && el.dataset.c !== " ") s.shift = false;
          } else if (s.view === "join") {
            s.code = applyKey(s.code, name === "key" ? el.dataset.c : name === "del" ? "\b" : "clear", { max: 12, allow: PARTY_ALPHABET, upper: true });
          }
          s.err = "";
          w.refresh();
          return;
        }
        if (name === "name-done") {
          const nm = String(s.nameDraft || "").trim();
          if (!nm) { s.err = "Type a name first."; w.refresh("name-done"); return; }
          s.name = nm;
          if (typeof phone.setName === "function") {
            try { phone.setName(nm); } catch (err) { log("tv2 party setName", err); }
          }
          const after = s.after;
          s.after = null;
          s.view = after === "join" ? "join" : "main";
          if (after === "start" || after === "rejoin") return partyAct(after, el, w);
          if (after === "join") return partyAct("join-go", el, w);
          w.refresh("name");
          return;
        }
        if (name === "copy-code") {
          const code = String((s.p && s.p.code) || "").trim();
          if (!code) return;
          let copied = false;
          try {
            if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
              await navigator.clipboard.writeText(code);
              copied = true;
            }
          } catch (_) {}
          T.toast(copied ? `Copied ${code}` : `Room code: ${code}`);
          return;
        }
        if (name === "start") { await partyRun(w, "start", "start", () => phone.start(myName())); return; }
        if (name === "join-view") { s.view = "join"; s.code = s.code || ""; s.err = ""; w.refresh("pk-0-0"); return; }
        if (name === "join-go") {
          const code = String(s.code || "");
          s.view = "join";
          if (code.length !== 10 && code.length !== 12) { s.err = "Room codes have 10 or 12 characters."; w.refresh("join-go"); return; }
          await partyRun(w, "join", "join-go", () => phone.join(code, myName()));
          return;
        }
        // (the last party, by its code: phone.rejoin() is for what the party watches, once in it, and did nothing here)
        if (name === "rejoin") { await partyRun(w, "rejoin", "rejoin", () => phone.join(s.p.lastCode, myName())); return; }
        if (name === "leave") {
          try { await phone.leave(); } catch (err) { log("tv2 party leave", err); }
          s.view = "main";
          w.last = "";
          w.refresh("start");
          return;
        }
        if (name === "party-set") {
          const key = el.dataset.set;
          if (!["partyFollow", "partyActivity", "partySounds"].includes(key)) return;
          saveSetting(key, settings[key] === false);
          w.refresh();
          return;
        }
        if (name === "say") {
          const text = QUICK_SAYS[Number(el.dataset.i)];
          if (!text) return;
          try { await phone.say(text); } catch (err) { log("tv2 party say", err); }
          w.last = "";
          w.refresh();
        }
      }

      function partyKey(e, w) {
        const s = w.s;
        if (s.view !== "name" && s.view !== "join") return false;
        const ch = typedChar(e);
        if (!ch) return false;
        if (s.view === "name") {
          s.nameDraft = applyKey(s.nameDraft, ch, { max: 24 });
        } else {
          if (ch === " ") return false;
          s.code = applyKey(s.code, ch, { max: 12, allow: PARTY_ALPHABET, upper: true });
        }
        s.err = "";
        w.refresh();
        return true;
      }

      function openWatchParty(anchorEl) {
        if (!partyPhone()) {
          const b = document.querySelector(".dxp-nav-btn");
          if (b && typeof b.click === "function") b.click();
          else T.toast("Watch party isn't available here");
          return null;
        }
        return openWindow({
          className: "vx-party",
          anchorEl,
          state: { view: "main", name: null, code: "", busy: null, err: "", shift: false },
          render: partyRender,
          act: (name, el, win) => { partyAct(name, el, win).catch((err) => log("tv2 party", err)); },
          key: partyKey,
          open(win) { win.every(1500, () => win.refresh()); },
        });
      }

      // ---- Your stats ----
      function hrs(sec) {
        const s = Math.round(Number(sec) || 0);
        if (s < 60) return s ? "<1m" : "0m";
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
      }

      function statsRender() {
        let sum = null;
        let all = null;
        try {
          sum = stats.summary();
          all = stats.all();
        } catch (err) {
          log("tv2 stats", err);
        }
        const v = viewerNow();
        const btnsHtml = `<div class="vx-actions vx-head-btns"><button type="button" class="vx-btn" data-k="who" data-r="head" data-act="who">Switch profile</button><button type="button" class="vx-btn vx-primary" data-k="close" data-r="head" data-act="close" data-autofocus>Close</button></div>`;
        if (!sum) return `<div class="vx-stats-head"><div><h2>Your stats</h2><p class="vx-muted">Couldn't read your stats right now.</p></div>${btnsHtml}</div>`;
        const { year, tiles = [], streak = { current: 0, best: 0 }, bars = [], top = [], genres = [], hourPeak, dayPeak, movies = 0, series = 0, total = 0 } = sum;
        let since = "";
        try { since = new Date((all && all.since) || Date.now()).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }); } catch (_) {}
        const labels = ["Today", "This week", "This month", "This year"];
        let peak = 1;
        for (const b of bars) peak = Math.max(peak, Number(b.sec) || 0);
        const barsHtml = bars.map((b) => {
          let label = "";
          try { label = `${b.day.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}: ${hrs(b.sec)}`; } catch (_) { label = hrs(b.sec); }
          return `<i style="height:${Math.max(3, Math.round(((Number(b.sec) || 0) / peak) * 100))}%" title="${esc(label)}"${b.sec ? "" : ' class="is-zero"'}></i>`;
        }).join("");
        const genreTotal = genres.reduce((n, [, x]) => n + (Number(x) || 0), 0) || 1;
        const pad = (n) => String(n).padStart(2, "0");
        return `<div class="vx-stats-head"><div><h2>Your stats</h2><p class="vx-muted"><b>${esc((v && v.name) || "This profile")}</b> · ${hrs(total)} in total${since ? ` · counted by Vera since ${esc(since)}` : ""} · every device</p></div>${btnsHtml}</div>
          <div class="vx-tiles">${tiles.slice(0, 4).map(([label, sec], i) => `<div class="vx-tile"><span>${esc(labels[i] || label)}</span><b>${hrs(sec)}</b></div>`).join("")}
            <div class="vx-tile"><span>Streak</span><b>${plural(Number(streak.current) || 0, "day")}</b><small>best ${Number(streak.best) || 0}</small></div></div>
          <div class="vx-label">Last 30 days</div><div class="vx-bars" aria-label="Watch time over the last 30 days">${barsHtml}</div>
          <div class="vx-cols">
            <div class="vx-col-l"><div class="vx-label">Most watched in ${esc(year)}</div>
              ${top.length ? `<ol class="vx-top">${top.slice(0, 5).map((t, i) => {
                const p = safePoster(t.p);
                return `<li><span class="vx-num">${i + 1}</span>${p ? `<img src="${esc(p)}" alt="" loading="lazy" decoding="async">` : '<div class="vx-ph-poster"></div>'}<div><b>${esc(t.n || "Untitled")}</b><small>${t.type === "series" ? "Series" : "Film"} · ${hrs(t.ys)}</small></div></li>`;
              }).join("")}</ol>` : '<p class="vx-muted">Nothing yet this year. Start watching and it shows up here.</p>'}
            </div>
            <div class="vx-col-r"><div class="vx-label">Top genres in ${esc(year)}</div>
              ${genres.length ? `<div class="vx-genres">${genres.slice(0, 5).map(([g, x]) => {
                const pc = Math.round(((Number(x) || 0) / genreTotal) * 100);
                return `<div class="vx-genre"><span>${esc(g)}</span><i><b style="width:${pc}%"></b></i><em>${pc}%</em></div>`;
              }).join("")}</div>` : '<p class="vx-muted">Genres appear once you\'ve watched a few titles.</p>'}
              <div class="vx-label">Habits</div>
              <div class="vx-facts">
                <div><span>Favourite time</span><b>${hourPeak ? `${pad(hourPeak[0])}:00–${pad((Number(hourPeak[0]) + 1) % 24)}:00` : "–"}</b></div>
                <div><span>Busiest day</span><b>${dayPeak ? esc(dayPeak[0]) : "–"}</b></div>
                <div><span>In your library</span><b>${plural(Number(movies) || 0, "film")} · ${Number(series) || 0} series</b></div>
              </div>
            </div>
          </div>
          ${settings.watchStats === false ? '<p class="vx-note">Watch stats are turned off: nothing new is counted.</p>' : ""}`;
      }

      function openStats(anchorEl) {
        if (typeof stats === "undefined" || !stats || typeof stats.summary !== "function") { T.toast("Your stats aren't available here"); return null; }
        try { stats.flush(); } catch (err) { log("tv2 stats flush", err); }
        try { if (!stats.data && typeof stats.load === "function") stats.load(); } catch (err) { log("tv2 stats load", err); }
        return openWindow({
          className: "vx-stats",
          anchorEl,
          state: {},
          render: statsRender,
          act(name, el, w) {
            if (name === "close") { w.close(true); return; }
            if (name === "who") {
              w.close(false);
              const whoMod = T.get("who");
              if (whoMod && typeof whoMod.open === "function") whoMod.open();
              else if (typeof whoIsWatching !== "undefined" && whoIsWatching && typeof whoIsWatching.open === "function") whoIsWatching.open();
            }
          },
        });
      }

      // ---- Report a problem ----
      function reportRender(w) {
        const s = w.s;
        if (s.sent) {
          return `<h2>Report sent</h2><p>Thanks! Your report code is</p><div class="vx-code vx-sent">${esc(s.sent)}</div>
            <p class="vx-muted">Sent to your configured sync server with the details of what happened.</p>
            <div class="vx-actions"><button type="button" class="vx-btn vx-primary" data-k="done" data-r="done" data-act="close" data-autofocus>Done</button></div>`;
        }
        const voice = typeof T.hasVoiceInput === "function"
          ? T.hasVoiceInput()
          : typeof (window.StremioEnhancedAPI || {}).veraVoiceSearch === "function";
        const pv = s.pv;
        const details = s.details
          ? `<div class="vx-details" tabindex="0" data-k="details" data-r="details" aria-label="What's sent">${pv
            ? `<p><b>Note to send:</b> ${esc(pv.note || "(empty)")}</p><pre>${esc(String(pv.context || "").slice(0, 6000))}</pre>`
            : `<p class="vx-muted">${s.previewing ? "Collecting the details…" : esc(s.err || "Collecting the details…")}</p>`}</div>`
          : "";
        return `<h2>Report a problem</h2><p class="vx-muted">Say what went wrong and what you were doing. Don't include passwords or keys.</p>
          <div class="vx-text" data-k="text" data-r="text" tabindex="0" role="textbox" aria-label="Describe the problem">${s.text ? esc(s.text) : '<span class="vx-ph">e.g. The calendar is empty, even though my library has shows that are airing</span>'}<i class="vx-caret"></i><span class="vx-len">${s.text.length}/${REPORT_MAX}</span></div>
          ${keyboardHtml("rk", TEXT_ROWS(s.shift))}
          <div class="vx-actions">
            ${voice ? `<button type="button" class="vx-btn" data-k="voice" data-r="ra" data-act="voice"${s.listening ? " disabled" : ""}>${s.listening ? "Listening…" : "Voice"}</button>` : ""}
            <button type="button" class="vx-btn vx-switch${s.details ? " is-on" : ""}" data-k="details-toggle" data-r="ra" data-act="details" aria-pressed="${s.details ? "true" : "false"}">Preview diagnostics: ${s.details ? "On" : "Off"}</button>
            <button type="button" class="vx-btn vx-primary" data-k="send" data-r="ra" data-act="send"${s.sending ? " disabled" : ""}>${s.sending ? "Sending…" : "Send report"}</button>
          </div>
          ${s.voiceMsg ? `<p class="vx-muted">${esc(s.voiceMsg)}</p>` : ""}
          ${s.err ? `<p class="vx-err">${esc(s.err)}</p>` : ""}
          ${details}`;
      }

      async function reportPreview(w) {
        const s = w.s;
        const seq = ++s.seq;
        const text = s.text;
        s.previewing = true;
        let r;
        try { r = await report.preview(text, s.draftId); } catch (e) { r = { failed: (e && e.message) || "" }; }
        if (seq !== s.seq) return null;
        s.previewing = false;
        if (!r || r.failed || !r.draftId) {
          s.draftId = "";
          s.pv = null;
          s.pvText = null;
          s.err = (r && r.failed) || "Couldn't collect the report's details.";
          w.refresh();
          return null;
        }
        s.draftId = r.draftId;
        s.pv = { note: r.note, context: r.context };
        s.pvText = text;
        if (!s.sending) s.err = "";
        w.refresh();
        return r;
      }

      function reportEdited(w, next) {
        const s = w.s;
        if (s.sending || s.sent) return;
        s.text = String(next).slice(0, REPORT_MAX);
        s.err = "";
        w.stopTimer(s.pvTimer);
        s.pvTimer = w.later(700, () => { reportPreview(w); });
        w.refresh();
      }

      async function reportSend(w) {
        const s = w.s;
        if (s.sending || s.sent) return;
        s.sending = true;
        s.err = "";
        w.refresh("send");
        const text = s.text;
        try {
          if (!s.draftId || s.pvText !== text) {
            w.stopTimer(s.pvTimer);
            const r = await reportPreview(w);
            if (!r || s.pvText !== text) throw new Error(s.err || "Couldn't collect the report's details.");
          }
          const code = await report.send(text, s.draftId);
          s.sent = String(code || "");
        } catch (e) {
          s.err = (e && e.message) || "Couldn't send the report. Try again.";
        }
        s.sending = false;
        w.refresh(s.sent ? "done" : "send");
      }

      async function reportVoice(w) {
        const s = w.s;
        const canVoice = typeof T.hasVoiceInput === "function"
          ? T.hasVoiceInput()
          : typeof (window.StremioEnhancedAPI || {}).veraVoiceSearch === "function";
        if (!canVoice || s.listening || (typeof T.isVoiceBusy === "function" && T.isVoiceBusy())) return;
        s.listening = true;
        s.voiceMsg = "Listening… Say what went wrong.";
        w.refresh("voice");
        let r;
        try {
          if (typeof T.voiceInput === "function") {
            r = await T.voiceInput({ prompt: "Describe the problem", isCancelled: () => w.closed || !T.on() });
          } else {
            r = await (window.StremioEnhancedAPI || {}).veraVoiceSearch("Describe the problem");
          }
        } catch (_) { r = { error: "unavailable" }; }
        s.listening = false;
        if (w.closed || !T.on()) return;
        const spoken = typeof r === "string" ? r : (r && r.text) || "";
        if (spoken.trim()) {
          s.voiceMsg = "";
          reportEdited(w, s.text + (s.text && !/\s$/.test(s.text) ? " " : "") + spoken.trim());
        } else {
          s.voiceMsg = (r && (r.error === "cancelled" || r.error === "canceled" || r.error === "busy"))
            ? ""
            : r && r.error === "unavailable"
              ? "Voice isn't available on this TV. Type on the keyboard instead."
              : "Didn't catch that. Try again or type it.";
        }
        w.refresh("voice");
      }

      function reportAct(name, el, w) {
        const s = w.s;
        if (name === "close") { w.close(true); return; }
        if (name === "shift") { s.shift = !s.shift; w.refresh(); return; }
        if (name === "key") {
          const c = el.dataset.c;
          reportEdited(w, s.text + (s.shift ? c.toUpperCase() : c));
          if (c !== " " && s.shift) { s.shift = false; w.refresh(); }
          return;
        }
        if (name === "del") { reportEdited(w, s.text.slice(0, -1)); return; }
        if (name === "clear") { reportEdited(w, ""); return; }
        if (name === "details") { s.details = !s.details; w.refresh("details-toggle"); return; }
        if (name === "send") { reportSend(w).catch((err) => log("tv2 report send", err)); return; }
        if (name === "voice") { reportVoice(w).catch((err) => log("tv2 report voice", err)); }
      }

      function reportKey(e, w) {
        const s = w.s;
        if (s.sent) return false;
        const active = document.activeElement;
        if (active && active.dataset && active.dataset.k === "details" && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
          const box = active;
          const down = e.key === "ArrowDown";
          if (down ? box.scrollTop + box.clientHeight < box.scrollHeight - 1 : box.scrollTop > 0) {
            box.scrollTop += down ? 60 : -60;
            return true;
          }
          return false;
        }
        const ch = typedChar(e);
        if (!ch) return false;
        if (s.sending) return true;
        reportEdited(w, ch === "\b" ? s.text.slice(0, -1) : s.text + ch);
        return true;
      }

      function openReport(anchorEl) {
        if (typeof report === "undefined" || !report || typeof report.preview !== "function" || typeof report.send !== "function") {
          T.toast("Report a problem isn't available here");
          return null;
        }
        return openWindow({
          className: "vx-report",
          anchorEl,
          state: { text: "", shift: true, draftId: "", seq: 0, pv: null, pvText: null, details: false, sending: false, sent: "", err: "" },
          render: reportRender,
          act: reportAct,
          key: reportKey,
          open(w) { reportPreview(w); },
          close(w) { if (w.s.listening && typeof T.stopWebSpeech === "function") T.stopWebSpeech(); },
        });
      }

      // ---- Home rows ----
      const HL_ICONS = {
        eye: T.icons.eye,
        eyeOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c5.5 0 9 5.5 9 7 0 .7-.8 2.2-2.2 3.7M6.6 6.6C4.4 8 3 10.4 3 12c0 1.5 3.5 7 9 7 1.9 0 3.6-.6 5-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
        up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>',
        down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
      };

      function homeRowsRender() {
        const data = homeLayout.data();
        const byKey = new Map((homeLayout.catalogs || []).map((c) => [homeLayout.key(c), c]));
        const keys = homeLayout.ordered();
        const type = (t) => ({ movie: "Movie", series: "Series" }[t] || t);
        const hiddenList = Array.isArray(data.hidden) ? data.hidden : [];
        const namesMap = (data && data.names) || {};
        const rowsHtml = keys.map((k, i) => {
          const c = byKey.get(k);
          const hidden = hiddenList.includes(k);
          const title = namesMap[k] || (c ? `${c.name} - ${type(c.type)}` : k);
          const addon = (c && c.addon && c.addon.manifest && c.addon.manifest.name) || "";
          return `<div class="vx-hl-row${hidden ? " is-off" : ""}" data-row="${esc(k)}">
            <div class="vx-hl-name"><b>${esc(title)}</b><small>${esc(addon)}${hidden ? (addon ? " · Hidden" : "Hidden") : ""}</small></div>
            <button type="button" class="vx-hl-btn${hidden ? " is-off" : ""}" data-k="vis-${i}" data-r="hl-${i}" data-act="toggle" data-i="${i}" aria-pressed="${hidden ? "false" : "true"}" title="${hidden ? "Show" : "Hide"}"${i === 0 ? " data-autofocus" : ""}>${hidden ? HL_ICONS.eyeOff : HL_ICONS.eye}</button>
            <button type="button" class="vx-hl-btn" data-k="up-${i}" data-r="hl-${i}" data-act="up" data-i="${i}" title="Move up"${i === 0 ? " disabled" : ""}>${HL_ICONS.up}</button>
            <button type="button" class="vx-hl-btn" data-k="dn-${i}" data-r="hl-${i}" data-act="down" data-i="${i}" title="Move down"${i === keys.length - 1 ? " disabled" : ""}>${HL_ICONS.down}</button>
          </div>`;
        }).join("");
        return `<h2>Home rows</h2><p class="vx-muted">Move or hide Home's rows, whichever addon they come from. Saved for this viewer.</p>
          <div class="vx-hl-list">${rowsHtml || '<p class="vx-muted">Home has no rows yet. Open Home first, or add a catalog addon.</p>'}</div>
          <div class="vx-hl-foot">
            <button type="button" class="vx-btn" data-k="reset" data-r="foot" data-act="reset">Reset</button>
            <button type="button" class="vx-btn vx-primary" data-k="done" data-r="foot" data-act="close"${keys.length === 0 ? " data-autofocus" : ""}>Done</button>
          </div>`;
      }

      function homeRowsAct(name, el, w) {
        if (name === "close") { w.close(true); return; }
        if (name === "reset") {
          homeLayout.save({ order: [], hidden: [], names: {} });
          const nextKeys = homeLayout.ordered();
          w.refresh(nextKeys.length ? "vis-0" : "done");
          return;
        }
        const i = Number(el.dataset.i);
        const keys = [...homeLayout.ordered()];
        const key = keys[i];
        if (!key) return;
        const cur = homeLayout.data();
        const data = { order: Array.isArray(cur.order) ? [...cur.order] : [], hidden: Array.isArray(cur.hidden) ? [...cur.hidden] : [], names: { ...(cur.names || {}) } };
        if (name === "toggle") {
          data.hidden = data.hidden.includes(key) ? data.hidden.filter((k) => k !== key) : [...data.hidden, key];
          homeLayout.save(data);
          w.refresh(`vis-${i}`);
          return;
        }
        if (name === "up" || name === "down") {
          const to = i + (name === "up" ? -1 : 1);
          if (to < 0 || to >= keys.length) return;
          [keys[i], keys[to]] = [keys[to], keys[i]];
          const catSet = new Set(keys);
          const prevOrder = data.order;
          const mergedOrder = [];
          let ci = 0;
          for (const k of prevOrder) {
            if (catSet.has(k)) { if (ci < keys.length) mergedOrder.push(keys[ci++]); }
            else mergedOrder.push(k);
          }
          while (ci < keys.length) mergedOrder.push(keys[ci++]);
          data.order = mergedOrder;
          homeLayout.save(data);
          const focusKey = name === "up"
            ? (to === 0 ? "dn-0" : `up-${to}`)
            : (to === keys.length - 1 ? `up-${to}` : `dn-${to}`);
          w.refresh(focusKey);
        }
      }

      async function openHomeRows(opts = {}) {
        if (typeof homeLayout === "undefined" || !homeLayout) {
          T.toast("Home rows isn't available here");
          if (opts && typeof opts.onClose === "function") opts.onClose();
          return null;
        }
        if (typeof homeLayout.read === "function") {
          try { await homeLayout.read(); } catch (_) {}
        }
        return openWindow({
          className: "vx-homelayout",
          anchorEl: opts && opts.anchorEl ? opts.anchorEl : null,
          state: {},
          render: homeRowsRender,
          act: homeRowsAct,
          close() {
            if (opts && typeof opts.onClose === "function") opts.onClose();
          },
        });
      }

      return {
        openWatchParty,
        openStats,
        openReport,
        openHomeRows,
      };
    }

    VERA_TV2._parts = VERA_TV2._parts || {};
    VERA_TV2._parts.createExtrasPartyStats = createExtrasPartyStats;
  })();
}
