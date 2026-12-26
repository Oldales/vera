// Vera TV2: Share your setup v2 window (veraShare: Share this TV | Use a code)
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
  (() => {
    "use strict";
    if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;

    const SHARE_OPTIONS = [
      ["home", "Home rows", "Your Home's row order, hidden rows and names"],
      ["settings", "Vera settings", "Search, ratings, Quick Play and Vera's other settings"],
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
          return text;
        };
        const code = s.code;
        let codeHtml;
        if (code && code.state === "claimed" && code.member) {
          const email = code.member.email || "";
          const name = code.member.name || "";
          const headline = email && name && email !== name ? `${esc(email)} (${esc(name)})` : esc(email || name || "Someone");
          const sasLine = code.sas ? `<p class="vx-count">Security code: <b>${esc(code.sas)}</b> · Make sure their screen shows the same 6 digits</p>` : "";
          codeHtml = `<p class="vx-ok"><b>${headline}</b> wants to use your code.</p>
            ${sasLine}
            <p class="vx-muted">Approve only if you recognize their account and the security code matches. Your setup is encrypted end-to-end before leaving this TV.</p>
            <div class="vx-actions">
              <button type="button" class="vx-btn vx-primary" data-k="approve-code" data-r="code" data-act="approve-code"${s.busy ? " disabled" : ""}>${s.busy === "approve" ? "Approving…" : "Approve"}</button>
              <button type="button" class="vx-btn vx-danger" data-k="deny-code" data-r="code" data-act="deny-code"${s.busy ? " disabled" : ""}>Deny</button>
            </div>`;
        } else if (code && code.state === "waiting") {
          codeHtml = `<div class="vx-code" aria-label="Code ${esc(code.code.split("").join(" "))}">${code.code.split("").map((c) => `<span>${esc(c)}</span>`).join("")}</div>
            <p class="vx-count">Ends in <b>${minSec(code.deadline - Date.now())}</b> · Type it in Share your setup › Use a code on their Vera</p>
            <div class="vx-actions"><button type="button" class="vx-btn" data-k="cancel-code" data-r="code" data-act="cancel-code">Cancel code</button></div>`;
        } else {
          const ended = code && code.state === "approved"
            ? `<p class="vx-ok">Approved ${esc((code.member && (code.member.name || code.member.email)) || "them")}. Their setup was encrypted end-to-end.</p>`
            : code && code.state === "denied"
              ? `<p class="vx-muted">Share request declined.</p>`
              : code && code.state === "ended" ? `<p class="vx-muted">That code has ended.</p>` : "";
          codeHtml = `${ended}<p class="vx-note">API keys are never shared — sync your own devices privately with Encrypted API-key sync in Settings. Addon URLs may contain embedded debrid tokens or keys — only approve people you trust.</p>
            <div class="vx-actions"><button type="button" class="vx-btn vx-primary" data-k="make" data-r="code" data-act="make"${s.busy === "make" ? " disabled" : ""}>${s.busy === "make" ? "Making a code…" : "Make an 8-character code"}</button></div>
            <p class="vx-muted">One code for one account. You approve who uses it. Works for 15 minutes.</p>`;
        }
        const links = (st.links || []).map((l, i) => `<div class="vx-person">
            <div class="vx-pname"><b>${esc(l.name || l.email || "Someone")}</b><small>${l.keep ? `Kept up to date · since ${esc(dayText(l.since))}${l.canPushHere === false ? " · updates push from the device that paired" : ""}` : "Copied once"}${l.keep && l.latest ? " · has your latest" : ""}</small></div>
            ${l.keep ? `<button type="button" class="vx-chip is-on" data-k="keep-${i}" data-r="link-${i}" data-act="link-keep-off" data-i="${i}">Turn off updates</button>` : ""}
            <button type="button" class="vx-chip vx-danger${s.stopArm === i ? " is-armed" : ""}" data-k="stop-${i}" data-r="link-${i}" data-act="link-stop" data-i="${i}">${s.stopArm === i ? "Press again to stop" : "Stop sharing"}</button>
          </div>`).join("");
        const from = (st.from || []).map((f, i) => `<div class="vx-person">
            <div class="vx-pname"><b>${esc(f.name || "Someone")}</b><small>${f.keep ? (f.canUpdateHere === false ? "Updates apply from the device that accepted this code" : "Their changes reach you when Vera opens") : "You have a copy of their setup"}</small></div>
            ${f.keep ? `<button type="button" class="vx-chip is-on" data-k="from-keep-${i}" data-r="from-${i}" data-act="from-keep-off" data-i="${i}">Stop updates</button>` : ""}
            <button type="button" class="vx-chip vx-danger${s.discArm === i ? " is-armed" : ""}" data-k="from-disc-${i}" data-r="from-${i}" data-act="from-disconnect" data-i="${i}">${s.discArm === i ? "Press again to disconnect" : "Disconnect"}</button>
          </div>`).join("");
        return `<div class="vx-acct"><span class="vx-av">${initial}</span><div><b>${esc(st.name || "This profile")}</b><small>${esc([st.email, plural(Number(st.addons) || 0, "addon")].filter(Boolean).join(" · "))}</small></div></div>
          <div class="vx-label">What they get <span>(your HTTPS addons always go)</span></div>
          ${SHARE_OPTIONS.map(([key, label, text]) => toggleHtml(`opt-${key}`, "opt", label, sub(key, text), !!o[key], ` data-opt="${key}"${s.busy === `opt-${key}` ? " disabled" : ""}`)).join("")}
          ${s.optErr ? `<p class="vx-err">${esc(s.optErr)}</p>` : ""}
          <div class="vx-label">Code</div>
          ${codeHtml}
          ${s.codeErr ? `<p class="vx-err">${esc(s.codeErr)}</p>` : ""}
          ${links ? `<div class="vx-label">Getting your setup</div>${links}` : ""}
          ${s.linkErr ? `<p class="vx-err">${esc(s.linkErr)}</p>` : ""}
          ${from ? `<div class="vx-label">Setups you use</div>${from}` : ""}
          ${s.fromErr ? `<p class="vx-err">${esc(s.fromErr)}</p>` : ""}`;
      }

      function codeTabHtml(s) {
        if (s.st && s.st.signedIn === false) return `<div class="vx-empty"><b>Sign in to Stremio first</b><p>A setup is copied into your Stremio account. Sign in on this TV, then type the code.</p></div>`;
        if (s.view === "preview" && s.peek) {
          const p = s.peek;
          const addons = Array.isArray(p.addons) ? p.addons : [];
          const shown = addons.slice(0, 8);
          const mine = Array.isArray(p.mine) ? p.mine.length : 0;
          const badges = [p.home && "Home rows", p.settings && "Vera settings"].filter(Boolean);
          return `<div class="vx-preview"><h3>${esc(p.name || "Someone")}'s setup</h3>
            <p class="vx-muted">${plural(addons.length, "addon")}${p.keep ? " · kept up to date" : " · a one-time copy"}</p>
            <ul class="vx-addons">${shown.map((a) => `<li>${esc(a.name)}${a.host ? ` <small>(${esc(a.host)})</small>` : ""}</li>`).join("")}${addons.length > shown.length ? `<li class="more">and ${addons.length - shown.length} more</li>` : ""}</ul>
            ${badges.length ? `<div class="vx-badges">${badges.map((b) => `<span>${esc(b)}</span>`).join("")}</div>` : ""}
            <p class="vx-note">Your own addons stay${mine ? ` (${plural(mine, "addon")})` : ""}: theirs go first, in their order.${p.keep ? " Their later changes reach you when Vera opens — you can disconnect anytime." : ""}</p></div>
            <div class="vx-actions"><button type="button" class="vx-btn vx-primary" data-k="apply" data-r="pv" data-act="apply" data-autofocus>Request setup</button><button type="button" class="vx-btn" data-k="code-back" data-r="pv" data-act="code-back">Back</button></div>`;
        }
        if (s.view === "waiting") {
          const wInfo = s.claim || {};
          return `<div class="vx-preview"><h3>Waiting for approval</h3>
            <p class="vx-muted">Ask <b>${esc(wInfo.name || "them")}</b> to tap Approve on their Vera. Your setup will decrypt and install automatically.</p>
            ${wInfo.sas ? `<p class="vx-count">Security code: <b>${esc(wInfo.sas)}</b> · Make sure their screen shows the same 6 digits</p>` : ""}
            ${wInfo.error ? `<p class="vx-err">${esc(wInfo.error)}</p>` : ""}
            <div class="vx-actions"><button type="button" class="vx-btn" data-k="claim-cancel" data-r="wt" data-act="code-back" data-autofocus>Back</button></div></div>`;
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
        const pendingClaim = s.st && s.st.pendingClaim;
        const resumeHtml = pendingClaim && pendingClaim.code
          ? `<div class="vx-preview"><p class="vx-muted"><b>Pending request for ${esc(pendingClaim.name || "their")}'s setup</b>${pendingClaim.sas ? ` · Security code: <b>${esc(pendingClaim.sas)}</b>` : ""}</p><div class="vx-actions"><button type="button" class="vx-btn vx-primary" data-k="resume-claim" data-r="resume" data-act="resume-claim">Resume setup</button></div></div>`
          : "";
        const slots = Array.from({ length: 8 }, (_, i) => `<span class="${i < entry.length ? "is-set" : i === entry.length ? "is-next" : ""}">${esc(entry[i] || "")}</span>`).join("");
        return `${resumeHtml}<p class="vx-muted">Type the 8-character code from the other person's Vera.</p>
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
        if (st && st.pending && (!w.s.code || w.s.code.state === "ended" || w.s.code.code === st.pending.code)) {
          const left = Math.max(0, (Number(st.pending.expires) || 0) - (Number(st.now) || Date.now()));
          w.s.code = {
            code: st.pending.code,
            sas: st.pending.sas || "",
            deadline: Date.now() + left,
            state: "claimed",
            member: st.pending.member,
          };
        }
        w.refresh();
      }

      function shareCodeTick(w) {
        const s = w.s;
        // Poll owner's code waiting for claim
        const code = s.code;
        if (code && (code.state === "waiting" || code.state === "claimed")) {
          if (code.deadline - Date.now() <= 0) {
            code.state = "ended";
            w.refresh();
          } else {
            const count = w.entry && w.entry.sheet && w.entry.sheet.querySelector(".vx-count b");
            if (count) count.textContent = minSec(code.deadline - Date.now());
            s.ticks = (s.ticks || 0) + 1;
            if (code.state === "waiting" && !(s.ticks % 3) && !s.polling) {
              s.polling = true;
              Promise.resolve(veraShare.codeState(code.code)).then((r) => {
                if (s.code !== code || code.state !== "waiting" || !r || r.error) return;
                if (r.state === "claimed") {
                  code.state = "claimed";
                  code.member = r.member || null;
                  code.sas = r.sas || "";
                  w.refresh("approve-code");
                } else if (r.state === "approved") {
                  code.state = "approved";
                  code.member = r.member || null;
                  shareLoad(w);
                } else if (r.state === "ended" || r.state === "denied") {
                  code.state = r.state;
                  w.refresh();
                }
              }).catch(() => {}).finally(() => { s.polling = false; });
            }
          }
        }
        // Poll member's claimed code waiting for owner approval
        if (s.view === "waiting" && s.claim && s.claim.code && !s.claim.error && !s.claimPolling) {
          s.claimTicks = (s.claimTicks || 0) + 1;
          if (!(s.claimTicks % 2)) {
            s.claimPolling = true;
            Promise.resolve(veraShare.claimState(s.claim.code)).then((r) => {
              if (s.view !== "waiting" || !s.claim) return;
              if (!r || r.error) {
                s.claim.error = (r && r.error) || "Couldn't check approval. Try again.";
                w.refresh();
                return;
              }
              if (r.sas && r.sas !== s.claim.sas) {
                s.claim.sas = r.sas;
                w.refresh();
              }
              if (r.status === "approved") {
                s.apply = {
                  taken: r,
                  steps: [
                    { id: "addons", label: `Copying ${plural(Number(r.addons) || 0, "addon")}`, status: "wait" },
                    r.home && { id: "home", label: "Home rows", status: "wait" },
                    r.settings && { id: "settings", label: "Vera settings", status: "wait" },
                    { id: "done", label: "Finishing", status: "wait" },
                  ].filter(Boolean),
                  error: "",
                  done: false,
                };
                shareRunSteps(w);
              }
            }).catch(() => {}).finally(() => { s.claimPolling = false; });
          }
        }
      }

      async function shareRunSteps(w) {
        const s = w.s;
        if (s.applying) return;
        const a = s.apply;
        if (!a || !a.taken) return;
        s.applying = true;
        s.view = "apply";
        a.error = "";
        a.msg = "Setting you up…";
        try {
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

      async function shareClaim(w) {
        const s = w.s;
        if (s.busy || !s.peek || !s.peek.code) return;
        s.busy = "claim";
        const r = await Promise.resolve(veraShare.claim(s.peek.code)).catch((e) => ({ error: e && e.message }));
        s.busy = null;
        if (!r || r.error) {
          s.peekErr = (r && r.error) || "Couldn't request that setup. Try again.";
          s.view = "entry";
          s.peek = null;
          w.refresh("lookup");
          return;
        }
        s.claim = { code: s.peek.code, name: r.name || s.peek.name || "them", sas: r.sas || s.peek.sas || "", error: "" };
        s.claimTicks = 0;
        s.view = "waiting";
        w.refresh("claim-cancel");
      }

      async function shareAct(name, el, w) {
        const s = w.s;
        if (name === "close") { w.close(true); return; }
        if (name === "tab") {
          const tab = el.dataset.tab === "code" ? "code" : "share";
          if (s.tab !== tab) { s.tab = tab; s.stopArm = null; s.discArm = null; w.refresh(`tab-${tab}`); }
          return;
        }
        if (name === "reload") { s.st = null; w.refresh(); await shareLoad(w); w.refresh("tab-share"); return; }
        if (name === "opt") {
          const key = el.dataset.opt;
          if (!s.st || !s.st.options || !(key in s.st.options) || s.busy) return;
          const want = !s.st.options[key];
          s.st.options = { ...s.st.options, [key]: want };
          s.busy = `opt-${key}`;
          s.optErr = "";
          w.refresh(`opt-${key}`);
          const r = await Promise.resolve(veraShare.updateOptions({ [key]: want })).catch((e) => ({ error: e && e.message }));
          s.busy = null;
          if (!r || r.error) {
            s.optErr = (r && r.error) || "Couldn't save that. Try again.";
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
          w.refresh("make");
          const r = await Promise.resolve(veraShare.makeCode()).catch((e) => ({ error: e && e.message }));
          s.busy = null;
          if (!r || r.error || !r.code) {
            s.codeErr = (r && r.error) || "Couldn't make a code. Try again.";
            w.refresh("make");
            return;
          }
          const left = Math.max(0, (Number(r.expires) || 0) - (Number(r.now) || 0)) || 15 * 60000;
          s.code = { code: String(r.code), deadline: Date.now() + left, state: "waiting" };
          s.ticks = 0;
          w.refresh("cancel-code");
          return;
        }
        if (name === "approve-code") {
          const code = s.code;
          if (!code || code.state !== "claimed" || s.busy) return;
          s.busy = "approve";
          s.codeErr = "";
          w.refresh("approve-code");
          const r = await Promise.resolve(veraShare.approve(code.code, code.member && code.member.pub)).catch((e) => ({ error: e && e.message }));
          s.busy = null;
          if (!r || r.error) {
            s.codeErr = (r && r.error) || "Couldn't approve that request. Try again.";
            w.refresh("approve-code");
            return;
          }
          code.state = "approved";
          await shareLoad(w);
          w.refresh("make");
          return;
        }
        if (name === "deny-code") {
          const code = s.code;
          if (!code || s.busy) return;
          s.busy = "deny";
          s.codeErr = "";
          const r = await Promise.resolve(veraShare.deny(code.code)).catch((e) => ({ error: e && e.message }));
          s.busy = null;
          if (r && r.error) s.codeErr = r.error;
          else code.state = "denied";
          w.refresh("make");
          return;
        }
        if (name === "cancel-code") {
          const code = s.code;
          if (!code || s.busy) return;
          s.busy = "cancel";
          const r = await Promise.resolve(veraShare.cancel(code.code)).catch((e) => ({ error: e && e.message }));
          s.busy = null;
          if (r && r.error) s.codeErr = r.error;
          else { if (s.code === code) s.code = null; s.codeErr = ""; }
          w.refresh("make");
          return;
        }
        if (name === "link-keep-off" || name === "link-stop") {
          const i = Number(el.dataset.i);
          const l = s.st && s.st.links && s.st.links[i];
          if (!l || s.busy) return;
          if (name === "link-stop" && s.stopArm !== i) { s.stopArm = i; w.refresh(`stop-${i}`); return; }
          s.stopArm = null;
          s.busy = name;
          s.linkErr = "";
          const r = await Promise.resolve(name === "link-keep-off" ? veraShare.turnOffKeep(l.id) : veraShare.stop(l.id))
            .catch((e) => ({ error: e && e.message }));
          if (r && r.error) s.linkErr = r.error;
          s.busy = null;
          await shareLoad(w);
          const n = (s.st && s.st.links || []).length;
          w.refresh(n ? `stop-${Math.min(i, n - 1)}` : "make");
          return;
        }
        if (name === "from-keep-off" || name === "from-disconnect") {
          const i = Number(el.dataset.i);
          const f = s.st && s.st.from && s.st.from[i];
          if (!f || s.busy) return;
          if (name === "from-disconnect" && s.discArm !== i) { s.discArm = i; w.refresh(`from-disc-${i}`); return; }
          s.discArm = null;
          s.busy = name;
          s.fromErr = "";
          const r = await Promise.resolve(name === "from-keep-off"
            ? veraShare.turnOffIncomingKeep(f.owner)
            : veraShare.disconnect(f.owner, true)).catch((e) => ({ error: e && e.message }));
          if (r && r.error) s.fromErr = r.error;
          s.busy = null;
          await shareLoad(w);
          w.refresh("tab-share");
          return;
        }
        if (name === "key" || name === "del" || name === "clear") {
          if (s.view !== "entry") return;
          s.entry = applyKey(s.entry, name === "key" ? el.dataset.c : name === "del" ? "\b" : "clear", { max: 8, allow: SHARE_ALPHABET, upper: true });
          s.peekErr = "";
          w.refresh();
          return;
        }
        if (name === "resume-claim") {
          const pc = s.st && s.st.pendingClaim;
          if (!pc || !pc.code || s.busy) return;
          s.entry = pc.code;
          s.claim = { code: pc.code, name: pc.name || "them", sas: pc.sas || "", error: "" };
          s.claimTicks = 1;
          s.view = "waiting";
          w.refresh("claim-cancel");
          return;
        }
        if (name === "lookup") {
          if (s.busy) return;
          if ((s.entry || "").length !== 8) { s.peekErr = "Type all 8 characters of the code."; w.refresh("lookup"); return; }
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
        if (name === "code-back") { s.view = "entry"; s.peek = null; s.claim = null; w.refresh("lookup"); return; }
        if (name === "apply") { await shareClaim(w); return; }
        if (name === "apply-retry") { await shareRunSteps(w); }
      }

      function shareKey(e, w) {
        const s = w.s;
        const sheet = w.entry && w.entry.sheet;
        const active = document.activeElement;
        if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && active && active.dataset && active.dataset.r === "tabs") {
          const tab = e.key === "ArrowLeft" ? "share" : "code";
          if (s.tab !== tab) { s.tab = tab; s.stopArm = null; s.discArm = null; w.refresh(`tab-${tab}`); }
          return true;
        }
        if (isArrow(e) && (s.stopArm != null || s.discArm != null) && sheet) {
          s.stopArm = null;
          s.discArm = null;
          move2d(sheet, e.key);
          w.refresh();
          return true;
        }
        if (s.tab === "code" && s.view === "entry" && !(s.st && s.st.signedIn === false)) {
          const ch = typedChar(e);
          if (ch && ch !== " ") {
            s.entry = applyKey(s.entry, ch, { max: 8, allow: SHARE_ALPHABET, upper: true });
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
          state: { tab: "share", st: null, entry: "", view: "entry", code: null, claim: null, busy: null, stopArm: null, discArm: null },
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
