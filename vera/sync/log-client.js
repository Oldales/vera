  // Vera problem log (kept apart from the settings sync queue).
  const veraLog = (() => {
    const key = "vera.problemLog", deviceKey = "vera.problemDevice";
    // (the Worker's /log, through workerTransport (vera/sync/session.js), read when asked)
    const endpoint = () => workerTransport.url("/log");
    const encoder = new TextEncoder(), size = value => encoder.encode(value).length;
    // (what an automatic entry may say, and how its text is built: vera/sync/log-redact.js, shared with Vera's server)
    let timer, timerAt, started = false, busy = false, automatic, verifiedNative, toldNative = null, reportDraft = null, previewSeq = 0;
    const lanes = ["report", "crash", "ordinary", "timing"];
    const retries = {};
    let nativeRetry = {};
    // (ordinary entries go at most every 10 minutes, gathered: one failure repeating every minute was a request a minute
    // and used up the server's day for every account, round 7 review. Crashes and reports don't wait for it)
    // (REV 120: timings go in a request of their own, so one the day's limit refuses doesn't hold failures back)
    const quietUntil = { ordinary: 0, timing: 0 };
    const ORDINARY_GAP = 600000;
    // (the server's day is full for a kind of entry: they wait here for the next one, so a full log costs a device one
    // request a kind and day, not one every few minutes. By the server's clock, and within two hours after its midnight, or
    // every device would come at once. Kept for this server across restarts, and shared by open tabs. ProblemLogSpec.lean)
    const fullKey = "vera.problemLogFull", DAY = 86400000;
    let fullUntil = {};
    function loadFull() {
      try {
        const saved = JSON.parse(localStorage.getItem(fullKey) || "null");
        const until = saved?.at === endpoint() ? saved.until || {} : {}, now = Date.now();
        fullUntil = Object.fromEntries(lanes.filter(lane => until[lane] > now && until[lane] < now + 2 * DAY).map(lane => [lane, until[lane]]));
      } catch { /* storage may be blocked: this page's own */ }
    }
    function dayIsFull(lane, serverNow) {
      loadFull();
      const now = Number.isFinite(serverNow) ? serverNow : Date.now();
      fullUntil[lane] = Date.now() + (Math.floor(now / DAY) + 1) * DAY - now + Math.floor(Math.random() * 7200000);
      try { localStorage.setItem(fullKey, JSON.stringify({ at: endpoint(), until: fullUntil })); } catch { /* storage may be blocked */ }
    }
    // (what the server answered for each entry last sent: a report told apart accepted from refused, REV 65 review)
    const outcomes = new Map();
    let lastStatus = 0;
    const retryKey = "vera.problemLogRetry", stagedKey = "vera.problemPending", refusedKey = "vera.problemLogRefused";
    // (one id per retry, letters g to z: not folded away with other retries, here or on the server, REV 65 review)
    const attemptId = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), x => String.fromCharCode(103 + x % 20)).join("");
    // Each batch has its own backoff, including reports sent with the automatic log off.
    function loadRetry() {
      try {
        const saved = JSON.parse(localStorage.getItem(retryKey) || "null");
        for (const lane of lanes) {
          const retry = saved?.[lane] || saved;
          if (Number.isFinite(retry?.retryAt) && Number.isFinite(retry.failures)) retries[lane] = retry;
        }
      } catch { /* none */ }
    }
    function saveRetry() {
      try {
        const waiting = Object.fromEntries(lanes.filter(lane => retries[lane]?.failures && retries[lane].retryAt > Date.now())
          .map(lane => [lane, retries[lane]]));
        if (Object.keys(waiting).length) localStorage.setItem(retryKey, JSON.stringify(waiting));
        else localStorage.removeItem(retryKey);
      } catch { /* storage may be blocked */ }
    }
    function backOff(retry, status) {
      const failures = Math.min((retry?.failures || 0) + 1, 8);
      // (the server takes one report a minute)
      const retryAt = Date.now() + Math.max(status === 429 ? 60000 : 0, Math.min(900000, 5000 * 2 ** failures));
      return { retryAt, failures };
    }
    // An account the server answered 403 for (it doesn't sync with Vera, so the server keeps no log for it): nothing
    // automatic is kept or sent for it, across restarts too, until it has synced with Vera since, or a week has gone
    // (round 7 review: a 6-hour pause, forgotten at restart)
    let refusedRaw = null, refusedCache = {};
    function refusedMap() {
      try {
        const raw = localStorage.getItem(refusedKey) || "";
        if (raw === refusedRaw) return refusedCache;
        const map = raw ? JSON.parse(raw) : {};
        refusedRaw = raw;
        refusedCache = map && typeof map === "object" && !Array.isArray(map) ? map : {};
        return refusedCache;
      } catch {
        refusedRaw = null;
        refusedCache = {};
        return {};
      }
    }
    function saveRefused(map) {
      try {
        if (Object.keys(map).length) {
          const raw = JSON.stringify(map);
          localStorage.setItem(refusedKey, raw);
          refusedRaw = raw;
          refusedCache = map;
        } else {
          localStorage.removeItem(refusedKey);
          refusedRaw = "";
          refusedCache = {};
        }
      } catch {
        refusedRaw = null;
        /* storage may be blocked */
      }
    }
    // (the sync service said it keeps no problem logs: nothing is collected for it, nor asked again)
    const serviceKeepsNone = () => typeof cloudSync.service === "function" && cloudSync.service().log === false;
    function refused(account) {
      if (!account) return false;
      if (serviceKeepsNone()) return true;
      const map = refusedMap(), at = map[account];
      if (!Number.isFinite(at)) return false;
      if ((cloudSync.lastOkAccount === account && cloudSync.lastOk > at) || Date.now() - at > 7 * 86400000) {
        delete map[account];
        saveRefused(map);
        return false;
      }
      return true;
    }
    const hasEndpoint = () => typeof cloudSync.activeEndpoint !== "function" || !!cloudSync.activeEndpoint();
    const enabled = () => started && settings.veraProblemLog === true && hasEndpoint();
    // (a report the user sent on purpose: kept and sent even with the automatic log off, alone in its request)
    const isReport = e => e.kind === "report";
    const laneOf = e => isReport(e) || ["crash", "timing"].includes(e.kind) ? e.kind : "ordinary";
    const readyAt = lane => Math.max(retries[lane]?.retryAt || 0, quietUntil[lane] || 0, fullUntil[lane] || 0);
    const id = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), x => x.toString(16).padStart(2, "0")).join("");
    const auth = () => cloudSync.auth();
    // (REV 120) How long things take: the phone engine's bridge calls, what the native app timed, the page's requests.
    // Added up by name on this device and sent as one entry per hour of use, so a busy screen doesn't cost an entry
    // a call (the account's daily limit is shared with real failures). Kept in storage between short sessions, for its
    // own account and version only. A failed or hung one is its own entry too: at most once per hour a kind, and
    // 20 a day on this device (with the hourly summaries, under a fifth of what an account may send)
    const timingsKey = "vera.problemTimings", notedKey = "vera.problemTimingNotes", batchKey = "vera.problemTimingBatch", TIMING_GAP = 3600000, TIMING_NOTES = 20;
    let timings = null, timingsDirty = false;
    const timingNoted = new Map();
    // (when the account or the switch last changed, and how often: what began before it isn't the account's now)
    let ownedSince = 0, ownedTurn = 0, lastBatch = "";
    const clock = () => globalThis.performance?.now?.() ?? Date.now();
    // (the account last told to the native app, kept current by hookStorage: auth() reads Stremio's whole profile, too
    // much for every call and request. add() checks the account itself)
    const timingAccount = () => {
      const account = enabled() ? toldNative || "" : "";
      return account && !refused(account) ? account : "";
    };

    function timingsOf(account) {
      if (timings?.account === account) return timings;
      keepTimings();
      // (another account's, in a tab that can't keep them: left for the one that can)
      handOver();
      let saved = null;
      try { saved = keeps ? JSON.parse(localStorage.getItem(timingsKey) || "null") : null; } catch { /* none */ }
      // (another account's kept ones: left for when it's back, not written over)
      if (saved?.account && saved.account !== account && Array.isArray(saved.ops) && saved.ops.length && leave(saved))
        try { localStorage.removeItem(timingsKey); } catch { /* storage may be blocked */ }
      timings = { account, version: VERA_LOG_VERSION, since: Date.now(), ops: new Map() };
      timingsDirty = false;
      // (a clock moved back, or a version since: not this time's)
      if (saved?.account === account && saved.version === VERA_LOG_VERSION && Number.isSafeInteger(saved.since) &&
          saved.since <= Date.now() && saved.since > Date.now() - 30 * 86400000 && Array.isArray(saved.ops)) {
        timings.since = saved.since;
        for (const row of saved.ops) for (const op of veraLogOps([row], VERA_LOG_WHYS_KEPT) || []) timings.ops.set(op.operation, op);
      }
      return timings;
    }

    // Two open tabs of one browser profile share the storage: only the one with the lock keeps its times there, so
    // neither counts the other's (REV 122). Where there are no locks there's one page
    let keeps = true;
    function claimTimings() {
      const locks = globalThis.navigator?.locks;
      if (typeof locks?.request !== "function") {
        // (a browser without them: nothing is shared while open, each tab leaves its own as it goes, and the next one to
        // start takes what's left: it writes its name on each, and a moment later takes those that still have it)
        if (!IN_APP) {
          keeps = false;
          const me = id(), claimed = [];
          try {
            for (const k of leftList()) {
              const x = JSON.parse(localStorage.getItem(k) || "null");
              if (!x || (x.claim && Date.now() - x.claimAt < 10000)) continue;
              localStorage.setItem(k, JSON.stringify({ ...x, claim: me, claimAt: Date.now() }));
              claimed.push(k);
            }
          } catch { /* not readable, or storage blocked */ }
          if (claimed.length) setTimeout(() => takeOver(timingAccount(), k => {
            try { return claimed.includes(k) && JSON.parse(localStorage.getItem(k) || "null")?.claim === me; } catch { return false; }
          }), 1500);
        }
        return;
      }
      keeps = false;
      const held = () => new Promise(() => {});
      locks.request("vera.timings", { mode: "exclusive" }, () => {
        keeps = true;
        // (what this page has added up, whoever's it is, joins what was kept, each for its own account)
        const now = timings;
        timings = null;
        if (now?.ops.size) leave({ ...now, ops: [...now.ops.values()] });
        takeOver(timingAccount());
        return held();
      }).catch(() => { keeps = true; });
    }

    // (a tab without the lock, going: what it added up is left for the one that has it)
    // (each under a key of its own, written once and read once: two tabs never rewrite the same one)
    const leftKeys = "vera.problemTimingsLeft.";
    function leftList() {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (typeof k === "string" && k.startsWith(leftKeys)) keys.push(k);
      }
      return keys;
    }
    function leave(x) {
      try {
        if (leftList().length >= 20) return false;
        localStorage.setItem(leftKeys + id(), JSON.stringify({ account: x.account, version: x.version, since: x.since, ops: x.ops }));
        return true;
      } catch { return false; } // storage may be blocked
    }
    function handOver() {
      if (keeps || !timings?.ops.size) return;
      if (leave({ ...timings, ops: [...timings.ops.values()] })) timings.ops.clear();
    }
    function takeOver(account, only) {
      if (!account || (!keeps && !only)) return;
      const mine = [];
      try {
        for (const k of leftList()) {
          if (only && !only(k)) continue;
          let x = null;
          try { x = JSON.parse(localStorage.getItem(k) || "null"); } catch { /* not readable: gone */ }
          const good = x && x.version === VERA_LOG_VERSION && Number.isSafeInteger(x.since) && x.since <= Date.now() &&
            x.since > Date.now() - 30 * 86400000 && Array.isArray(x.ops);
          // (another account's stay for it)
          if (good && x.account !== account) continue;
          localStorage.removeItem(k);
          if (good) mine.push(x);
        }
      } catch { /* storage may be blocked */ }
      for (const x of mine) {
        const sums = timingsOf(account), since = sums.ops.size ? Math.min(sums.since, x.since) : x.since;
        timedMany(x.ops);
        if (sums.ops.size) sums.since = Math.max(since, Date.now() - 86400000);
      }
    }

    function keepTimings() {
      if (!timings || !timingsDirty || !keeps) return;
      try {
        localStorage.setItem(timingsKey, JSON.stringify({ ...timings, ops: [...timings.ops.values()] }));
        timingsDirty = false;
      } catch { /* storage may be blocked */ }
    }

    function dropTimings() {
      timings = null;
      timingsDirty = false;
      timingNoted.clear();
      try { localStorage.removeItem(timingsKey); leftList().forEach(k => localStorage.removeItem(k)); } catch { /* storage may be blocked */ }
    }

    // Several calls of one operation, already added up
    function timedMany(list) {
      try {
        const account = timingAccount();
        if (!account || !Array.isArray(list)) return;
        const sums = timingsOf(account);
        for (const raw of list.slice(0, 1000)) {
          const [row] = veraLogOps([raw], VERA_LOG_WHYS_KEPT) || [];
          if (!row) continue;
          if (!sums.ops.size) sums.since = Date.now();
          const sum = sums.ops.get(row.operation) || { operation: row.operation, samples: 0, totalMs: 0, longestMs: 0, failures: 0 };
          sum.samples += row.samples;
          sum.totalMs += row.totalMs;
          sum.longestMs = Math.max(sum.longestMs, row.longestMs);
          sum.failures = (sum.failures || 0) + (row.failures || 0);
          // (REV 121: whose requests failed, and why)
          if (row.why) sum.why = veraLogWhys([...(sum.why || []), ...row.why], VERA_LOG_WHYS_KEPT);
          sums.ops.set(row.operation, sum);
          timingsDirty = true;
        }
      } catch { /* a diagnostic must never break the operation */ }
    }
    const timed = (operation, elapsedMs, failed = false) => timedMany([{ operation, samples: 1, totalMs: Math.round(elapsedMs),
      longestMs: Math.round(elapsedMs), failures: failed ? 1 : 0 }]);

    // Saved on this device, and sent once it's an hour old
    function saveTimings() {
      const account = timingAccount();
      if (!account) { keepTimings(); return; }
      takeOver(account);
      // (a tab without the lock sends none itself: two writing the log's queue at once could lose one's hour)
      if (!keeps && typeof globalThis.navigator?.locks?.request === "function") {
        if (timings?.ops.size && Date.now() - timings.since >= TIMING_GAP) handOver();
        return;
      }
      const { since, ops } = timingsOf(account), now = Date.now();
      if (!ops.size) return;
      if (now - since < TIMING_GAP) { keepTimings(); return; }
      // (failed ones first, then the longest waits in all)
      const list = [...ops.values()].sort((a, b) => !!b.failures - !!a.failures || b.totalMs - a.totalMs).slice(0, VERA_LOG_OPS);
      // (its own id: each part stays, not folded into the next one with the same names)
      if (!add("timing", "summary", { ops: list, minutes: Math.min(1440, Math.round((now - since) / 60000)), attempt: attemptId(),
        account, profile: "" })) { keepTimings(); return; }
      // (what didn't fit goes with the next one)
      for (const op of list) ops.delete(op.operation);
      timings.since = now;
      timingsDirty = ops.size > 0;
      try { if (keeps) localStorage.removeItem(timingsKey); } catch { /* storage may be blocked */ }
      keepTimings();
    }

    function noteTiming(code, details) {
      try {
        const kind = [code, details.operation, details.error, details.errorCode, details.reason].join("|"), now = Date.now();
        if (now - (timingNoted.get(kind) ?? -Infinity) < TIMING_GAP) return false;
        const day = Math.floor(now / 86400000);
        let spent = null;
        try { spent = JSON.parse(localStorage.getItem(notedKey) || "null"); } catch { /* none */ }
        const notes = spent?.day === day && Number.isSafeInteger(spent.notes) ? spent.notes : 0;
        if (notes >= TIMING_NOTES) return false;
        // (spent before it's added: storage that takes nothing gets no note without its cost)
        localStorage.setItem(notedKey, JSON.stringify({ day, notes: notes + 1 }));
        if (!add("timing", code, { ...details, profile: "" })) return false;
        timingNoted.set(kind, now);
        return true;
      } catch { return false; } // a diagnostic must never break the operation
    }

    // What the native app timed, and what it saw fail or still waiting ("notes"). A batch the page took late, its answer
    // lost, comes again under the same id: taken once. False: the log hasn't started, hand it over again
    function timedBatch(batch, owner, id, notes) {
      if (!started) return false;
      // (the last one taken is known across a restart: one whose answer was lost with the page isn't counted again)
      try { lastBatch ||= localStorage.getItem(batchKey) || ""; } catch { /* storage may be blocked */ }
      if (id && id === lastBatch) return true;
      lastBatch = id || "";
      const account = timingAccount();
      if (!account || (owner && owner !== account)) return true;
      timedMany(batch);
      // (kept before it's answered: the native side forgets it then)
      keepTimings();
      try { localStorage.setItem(batchKey, lastBatch); } catch { /* storage may be blocked */ }
      for (const note of Array.isArray(notes) ? notes.slice(0, 20) : []) {
        if (["failed", "waiting"].includes(note?.code) && veraLogOperation(note.operation))
          noteTiming(note.code, { operation: note.operation, elapsedMs: note.ms, account });
      }
      return true;
    }

    function operationName(op, args) {
      const named = op === "dx" ? args?.method : VERA_LOG_MODEL_OPS.includes(op) ? op + " " + args?.field : op;
      return veraLogOperation(named) ? named : veraLogOperation(op) ? op : "other operation";
    }

    // ("noted": it has its own entry already, as still waiting: another only when its failure says why)
    function ended(operation, startedAt, failure, noted) {
      if (!toldNative) return;
      const elapsedMs = Math.max(0, Math.round(clock() - startedAt));
      // (a profile switched meanwhile refuses the call: how it's meant to work)
      const failed = !!failure && failure.message !== "Profile changed";
      timed(operation, elapsedMs, failed);
      if (!failed) return;
      const reason = veraLogReason(failure.message);
      if (!noted || reason || VERA_LOG_ERRORS.has(failure.name) || Number.isSafeInteger(failure.code))
        noteTiming("failed", { operation, elapsedMs, account: toldNative, error: failure.name, errorCode: failure.code, reason });
    }

    // A call that began before the log did, as it ends
    function endedOperation(op, args, startedAt, failure) {
      if (enabled() && Number.isFinite(startedAt) && startedAt >= ownedSince) ended(operationName(op, args), startedAt, failure, false);
    }

    // (REV 121) While an operation is under way, a beat a second: one 5 s late or more means the page itself didn't run,
    // paused in the background or stuck. That time isn't any operation's: it's added up once as "page not running" (a
    // skip-times lookup "took" 183 s). A page in the background may run its timers only once a minute: that counts too
    let running = 0, beatAt = 0, beatTurn = 0, pauses = [];
    function seePause() {
      if (!running) return;
      const gap = Math.round(clock() - beatAt - 1000);
      if (gap < 5000) return;
      const from = beatAt + 1000;
      pauses.push([from, from + gap]);
      beatAt = clock();
      // (one that began under another account, or with the log off, is no one's now)
      if (toldNative && from >= ownedSince) timed("page not running", gap);
    }
    function beat() {
      const turn = ++beatTurn;
      beatAt = clock();
      setTimeout(() => {
        if (turn !== beatTurn || !running) return;
        seePause();
        beat();
      }, 1000);
    }

    // (REV 122) A call the app sent at [at] (its clock, the same as the page's) that the page only gets now, 5 s later or
    // more: the page didn't run in between, though nothing was under way for a beat to miss
    function arrived(at) {
      const late = Number.isFinite(at) ? Date.now() - at : 0;
      if (!started || !(late >= 5000) || late > 86400000) return;
      seePause();
      const to = clock(), from = to - late;
      // (seen already, by the beat or by a call before this one)
      if (pauses.some(([a, b]) => b > from + 1000 && a < to)) return;
      pauses.push([from, to]);
      if (toldNative && from >= ownedSince) timed("page not running", late);
    }
    // How long of the last [ms] the page didn't run
    function pausedOf(ms) {
      seePause();
      const to = clock(), from = to - Math.max(0, ms);
      return Math.round(pauses.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0));
    }

    // An operation starting now: what's returned is called as it ends, with the error when it failed, or with
    // (undefined, true) when it's called off (nothing to time)
    function startOperation(op, args) {
      if (!started) return undefined;
      if (!enabled()) return () => {};
      const operation = operationName(op, args), start = clock(), turn = ownedTurn;
      // (signed out, only the sign-in itself counts)
      const mine = () => turn === ownedTurn || (operation === "signIn" && turn + 1 === ownedTurn);
      let over = false, noted = false, waiting;
      seePause();
      // (the ones long past are let go; a call under way has its own hold of them)
      if (!running++) { pauses = pauses.filter(([, to]) => start - to < 60000); beat(); }
      // (its time without the page's pauses, or the part of one that fell in it)
      const mark = pauses;
      const own = () => clock() - start - mark.reduce((sum, [from, to]) => sum + Math.max(0, to - Math.max(from, start)), 0);
      const check = () => {
        seePause();
        const left = Math.ceil(10000 - own());
        if (left > 100) { waiting = setTimeout(check, left); return; }
        if (toldNative && mine()) noted = noteTiming("waiting", { operation, elapsedMs: Math.round(own()), account: toldNative });
      };
      waiting = setTimeout(check, 10000);
      // (one that never ends doesn't keep the beat going)
      let counted = true;
      const release = () => { if (counted) { counted = false; running--; } };
      const forget = () => {
        seePause();
        const left = Math.ceil(600000 - own());
        if (left > 100) forgotten = setTimeout(forget, left);
        else release();
      };
      let forgotten = setTimeout(forget, 600000);
      return (failure, off = false) => {
        if (over) return;
        over = true;
        clearTimeout(waiting);
        clearTimeout(forgotten);
        seePause();
        release();
        if (!off && mine()) ended(operation, clock() - own(), failure, noted);
      };
    }

    // The page's own requests, loading and long blocks of work. Only a fixed kind is kept, never the address
    function observePageTimings() {
      if (typeof PerformanceObserver !== "function") return;
      const kinds = { catalog: "catalog request", meta: "metadata request", stream: "stream request", subtitles: "subtitle request" };
      const loads = { img: "image load", image: "image load", css: "image load", script: "script load", video: "media load", audio: "media load" };
      let pageLoaded = false;
      function operationOf(entry) {
        if (entry.entryType === "longtask") return "UI thread busy";
        // (heard twice when observed while the page loads, before and after its load: counted once, loaded)
        if (entry.entryType === "navigation") {
          if (pageLoaded || !(entry.loadEventEnd > 0)) return null;
          pageLoaded = true;
          return "page load";
        }
        let url;
        try { url = new URL(entry.name); } catch { return null; }
        // (with sync off the service has no address: asking for it throws, and would lose the whole batch)
        const service = path => { try { return workerTransport.url(path); } catch { return ""; } };
        if (!["https:", "http:"].includes(url.protocol) || url.href === service("/log")) return null;
        if (url.href === service("/sync")) return "sync request";
        return kinds[url.pathname.match(/\/(catalog|meta|stream|subtitles)\/[^/]+\/.*\.json$/)?.[1]] ||
          (url.pathname.endsWith("/manifest.json") ? "manifest request" : loads[entry.initiatorType] || "web request");
      }
      // The catalog answering that it doesn't have a title, its neighbours or its franchise: not a failed request
      // (the phone's own: VeraOpTimes.kt, catalogMiss)
      function catalogMiss(entry) {
        if (entry.responseStatus !== 404) return false;
        const { hostname, pathname } = new URL(entry.name);
        return /^\/v1\/(title|neighbors|franchise)\/./.test(pathname) && veraLogSite(hostname, false).startsWith("Vera Catalog");
      }
      const observer = new PerformanceObserver(list => {
        timedMany(list.getEntries().filter(entry => entry.startTime >= ownedSince).map(entry => {
          const ms = Math.round(entry.duration);
          const operation = operationOf(entry), failed = entry.responseStatus >= 400 && !catalogMiss(entry);
          // (REV 122: one that took 10 s or more has its own entry, as a call has)
          if (operation && ms >= 10000 && entry.entryType === "resource" && toldNative)
            noteTiming("waiting", { operation, elapsedMs: Math.min(ms, 86400000), account: toldNative });
          if (!failed) return { operation, samples: 1, totalMs: ms, longestMs: ms, failures: 0 };
          const site = veraLogSite(new URL(entry.name).hostname, ["catalog", "metadata", "stream", "subtitle", "manifest"].some(kind => operation === kind + " request"));
          return { operation, samples: 1, totalMs: ms, longestMs: ms, failures: 1, why: [{ site, cause: String(entry.responseStatus), count: 1 }] };
        }));
      });
      for (const type of ["resource", "navigation", "longtask"]) {
        try {
          if (PerformanceObserver.supportedEntryTypes?.includes(type)) observer.observe({ type, buffered: true });
        } catch { /* an older WebView: not that kind */ }
      }
    }
    // (REV 74 on the combined branch: the OpenRouter key For you's reranker uses is a setting's secret too)
    const secretsOf = session => [session?.key, ...CREDENTIAL_KEYS.map(k => settings[k]),
      ...(typeof veraVault !== "undefined" && typeof veraVault?.current === "function" ? [veraVault.current(session?.id)] : []),
      ...Object.values(settings.veraBorrowedKey ? borrowedKeys() : {}).map(key => key?.v)];
    const reportText = (text, session) => veraLogReportText(text, secretsOf(session));
    // (an automatic entry is its kind, code and checked details; its text is built from them. One saved in another
    // shape, by an earlier build, is left out)
    let cacheRaw, cacheQueue = null;
    function pending() {
      try {
        const raw = localStorage.getItem(key);
        const now = Date.now();
        if (raw === null) {
          cacheRaw = null;
          cacheQueue = [];
          return [];
        }
        if (cacheQueue !== null && raw === cacheRaw) {
          return cacheQueue.flatMap(e => isReport(e) && e.at < now - VERA_LOG_REPORT_RETRY ? [] : [{ ...e }]);
        }
        const queue = JSON.parse(raw);
        const cleaned = (Array.isArray(queue) ? queue : []).flatMap(e => {
          if (!e || typeof e !== "object") return [];
          if (isReport(e)) return typeof e.text === "string" && Number.isSafeInteger(e.at) &&
            e.at >= now - VERA_LOG_REPORT_RETRY ? [e] : [];
          const text = veraLogText(e.kind, e.code, e.details);
          return text === null ? [] : [{ ...e, details: veraLogDetails(e.details), text, version: veraLogVersion(e.version) }];
        });
        cacheRaw = raw;
        cacheQueue = cleaned;
        return cleaned.map(e => ({ ...e }));
      }
      catch { return []; }
    }
    function save(queue) {
      if (queue.length) {
        const raw = JSON.stringify(queue);
        localStorage.setItem(key, raw);
        cacheRaw = raw;
        cacheQueue = queue.map(e => ({ ...e }));
      } else {
        localStorage.removeItem(key);
        cacheRaw = null;
        cacheQueue = [];
      }
    }
    function trimQueue(queue) {
      if (!queue.length) return;
      const sizes = queue.map(e => size(JSON.stringify(e)));
      let total = 2 + (sizes.length - 1) + sizes.reduce((a, b) => a + b, 0);
      while (queue.length > 200 || total > 100 * 1024) {
        // (REV 120: a timing summary goes before anything that went wrong)
        const summary = queue.findIndex(e => e.kind === "timing" && e.code === "summary");
        // (and any other timing: REV 122)
        const timing = summary >= 0 ? summary : queue.findIndex(e => e.kind === "timing");
        const ordinary = timing >= 0 ? timing : queue.findIndex(e => laneOf(e) === "ordinary");
        const oldest = ordinary >= 0 ? ordinary : queue.findIndex(e => e.kind === "crash");
        if (oldest < 0) break;
        total -= sizes[oldest] + (queue.length > 1 ? 1 : 2);
        sizes.splice(oldest, 1);
        queue.splice(oldest, 1);
      }
    }
    function refuseAccount(account, entries = [], dropAll = false) {
      if (verifiedNative?.id === account) keepVerified(null);
      const map = refusedMap();
      map[account] = Date.now();
      saveRefused(map);
      if (dropAll) {
        save(pending().filter(e => e.account !== account));
        return;
      }
      const reports = new Set(entries.filter(isReport).map(e => e.event));
      save(pending().filter(e => e.account !== account || (isReport(e) && !reports.has(e.event))));
    }
    function envelope(entries, account) {
      const nativeApp = window.__veraLogApp;
      const app = ["Android phone", "Android TV", "iPhone", "iPad"].includes(nativeApp)
        ? nativeApp : IN_TV ? "Android TV" : IN_APP ? "Windows" : "Web";
      let device = localStorage.getItem(deviceKey);
      if (!/^[a-f0-9]{24}$/.test(device || "")) { device = id(); localStorage.setItem(deviceKey, device); }
      return { account, device: app + " " + device.slice(0, 12), app, version: VERA_LOG_VERSION, entries };
    }
    const sameSession = session => {
      const current = auth();
      return current?.id === session.id && current?.key === session.key;
    };
    // (a login belongs to one account for good, so a server is asked once a login, not at every start: that was a
    // request a start. Kept as the server, the account and a short code made from the login's key, not the key)
    const verifiedKey = "vera.problemVerified";
    function codeOf(key) {
      let a = 0xdeadbeef, b = 0x41c6ce57;
      for (const c of String(key)) {
        a = Math.imul(a ^ c.charCodeAt(0), 2654435761);
        b = Math.imul(b ^ c.charCodeAt(0), 1597334677);
      }
      return (a >>> 0).toString(36) + "-" + (b >>> 0).toString(36);
    }
    function keepVerified(session) {
      verifiedNative = session ? { at: endpoint(), id: session.id, code: codeOf(session.key) } : null;
      try {
        if (verifiedNative) localStorage.setItem(verifiedKey, JSON.stringify(verifiedNative));
        else localStorage.removeItem(verifiedKey);
      } catch { /* storage may be blocked */ }
    }
    function loadVerified() {
      try {
        const saved = JSON.parse(localStorage.getItem(verifiedKey) || "null");
        if (saved && typeof saved === "object") verifiedNative = saved;
      } catch { /* none */ }
    }
    const isVerified = session => !!session && verifiedNative?.at === endpoint() && verifiedNative.id === session.id &&
      verifiedNative.code === codeOf(session.key);
    const needsNativeCheck = session => enabled() && session && window.__veraPendingProblems && !isVerified(session);
    // (what the native app kept is asked for once as the page starts, without a request)
    let nativeAsked = null;
    const needsNativeAsk = session => enabled() && session && window.__veraPendingProblems && isVerified(session) && nativeAsked !== session.id;
    function schedule() {
      if (!started) return;
      const session = auth();
      if (!session || refused(session.id)) return;
      const waiting = pending().filter(e => e.account === session.id && (enabled() || isReport(e))).map(e => readyAt(laneOf(e)));
      if (needsNativeCheck(session)) waiting.push(nativeRetry.retryAt || 0);
      else if (needsNativeAsk(session)) waiting.push(0);
      if (!waiting.length) return;
      const now = Date.now(), at = Math.max(now + 4000, Math.min(...waiting));
      if (timer != null && timerAt <= at) return;
      clearTimeout(timer);
      timerAt = at;
      timer = setTimeout(() => { timer = null; void flush(); }, at - now);
    }
    // The account signed in now, told to the native app as it changes: what it records from then on is that
    // account's, even while Vera's server can't confirm it (REV 65 review: a crash went to the previous account)
    // Track B P2-4: keep corrupt-storage recovery key names staged across signed-out startups
    // (corrupt profile / schema_version signs the user out) and flush once a session exists.
    // Unlike drainStaged() (which pins pre-startup desktop errors to the account that owned them),
    // corrupt-profile recovery happens when no account identity exists yet; only allowlisted fixed
    // storage key names (never stored values or user data) are kept in sessionStorage for the tab.
    const storageRecoveredKey = "dxbi.storageRecovered";
    let flushingStorageRecovered = false;
    function clearStagedStorageRecovered() {
      window.__veraStorageRecovered = null;
      try { sessionStorage.removeItem(storageRecoveredKey); } catch { /* ignore */ }
    }
    function readStagedStorageRecovered() {
      let keys = Array.isArray(window.__veraStorageRecovered) ? window.__veraStorageRecovered : [];
      try {
        const stored = JSON.parse(sessionStorage.getItem(storageRecoveredKey) || "[]");
        if (Array.isArray(stored) && stored.length) keys = [...keys, ...stored];
      } catch { /* sessionStorage may be blocked */ }
      return VERA_LOG_STORAGE_KEYS.filter(k => keys.includes(k));
    }
    function stageStorageRecovered(keys) {
      const merged = VERA_LOG_STORAGE_KEYS.filter(k =>
        (Array.isArray(keys) && keys.includes(k)) || readStagedStorageRecovered().includes(k));
      if (!merged.length) return;
      window.__veraStorageRecovered = merged;
      try { sessionStorage.setItem(storageRecoveredKey, JSON.stringify(merged)); } catch { /* ignore */ }
    }
    function flushStorageRecovered() {
      if (flushingStorageRecovered || !enabled() || !auth()) return false;
      const clean = readStagedStorageRecovered();
      if (!clean.length) {
        clearStagedStorageRecovered();
        return false;
      }
      flushingStorageRecovered = true;
      try {
        if (add("page", "storageRecovered", { storageKeys: clean })) {
          clearStagedStorageRecovered();
          return true;
        }
        return false;
      } finally {
        flushingStorageRecovered = false;
      }
    }
    function tellNative() {
      const account = enabled() ? auth()?.id || "" : "";
      if (account) flushStorageRecovered();
      if (account === toldNative) {
        if (needsNativeCheck(auth()) || needsNativeAsk(auth())) schedule();
        return;
      }
      // (the first one claims what the start took; signed out or off then, nothing does)
      if (toldNative !== null || !account) { ownedSince = clock(); ownedTurn++; }
      toldNative = account;
      try { window.__veraProblemAccount?.(account); } catch { /* an older app */ }
      nativeRetry = {};
      schedule();
    }
    // Failures the desktop app's own code kept in this page's storage before the page could log them (its updater
    // check runs in the preload, maybe before the plugin starts: REV 65 review). Each was staged with the switch on,
    // under the account signed in then; it's logged for that account only, and taken out of storage only once it's in
    // the queue: signed out, or another account, it waits (round 7 review: it went to whoever signed in next, or was
    // lost when drained signed out)
    function drainStaged() {
      const session = auth();
      if (!session) return;
      let staged;
      try { staged = JSON.parse(localStorage.getItem(stagedKey) || "[]"); }
      catch { staged = []; }
      const keep = [];
      for (const item of Array.isArray(staged) ? staged.slice(-20) : []) {
        if (!item || typeof item.account !== "string" || !item.account || !Number.isSafeInteger(item.at) ||
            item.at < Date.now() - 30 * 86400000 || veraLogText(item.kind, item.code) === null) continue;
        if (item.account !== session.id || !add(item.kind, item.code, { at: item.at })) keep.push(item);
      }
      try {
        if (keep.length) localStorage.setItem(stagedKey, JSON.stringify(keep));
        else localStorage.removeItem(stagedKey);
      } catch { /* storage may be blocked */ }
    }
    function add(kind, code, extra = {}) {
      try {
        if (!enabled() || veraLogText(kind, code) === null) return false;
        tellNative();
        const session = auth();
        if (!session || refused(session.id)) return false;
        // (REV 67 review, round 4: an entry about something started under one account, a playback or a mark, isn't
        // queued under another signed in since)
        if (extra.account !== undefined && extra.account !== session.id) return false;
        const queue = pending();
        const now = Date.now();
        // (a release's name never goes in: only its traits, by veraTraitsOf here or the native app's copy)
        const traits = [...(typeof extra.release === "string" ? veraTraitsOf(extra.release) : []),
          ...(typeof extra.traits === "string" ? extra.traits.split(/,\s*/) : [])];
        const details = veraLogDetails({ ...extra, traits, addon: veraLogName(extra.addon, secretsOf(session)) });
        const text = veraLogText(kind, code, details);
        const profile = veraLogName(extra.profile ?? viewers.current()?.name, secretsOf(session));
        const at = Number.isSafeInteger(extra.at) ? extra.at : now;
        const firstAt = Number.isSafeInteger(extra.firstAt) ? Math.min(extra.firstAt, at) : at;
        const count = Number.isSafeInteger(extra.count) ? Math.max(1, Math.min(extra.count, 10000)) : 1;
        // (REV 189: the version it happened on, the native app's for what it staged before an update, else this page's)
        const version = veraLogVersion(extra.version) ?? VERA_LOG_VERSION;
        const fingerprint = veraLogFingerprint(kind, text);
        if (extra.nativeId && queue.some(e => e.account === session.id && e.event === extra.nativeId)) return true;
        // A retry must retain its event ID and count. Keep one mutable entry alongside it.
        // (one viewer's repeats only: two profiles on one device stay apart, as on the server. REV 67 review)
        let entry = !extra.nativeId && !details.attempt && queue.find(e => e.account === session.id && !e.sending && !e.native &&
          !isReport(e) && e.profile === profile && e.version === version && veraLogFingerprint(e.kind, e.text) === fingerprint);
        if (entry) {
          entry.count = Math.min(entry.count + count, 10000);
          entry.firstAt = Math.min(entry.firstAt ?? entry.at, firstAt);
          if (at >= entry.at) {
            Object.assign(entry, { at, code, details, text, profile });
            queue.splice(queue.indexOf(entry), 1);
            queue.push(entry);
          }
        } else {
          entry = { at, firstAt, kind, code, details, text, profile, count, version, event: extra.nativeId || id(),
            native: !!extra.nativeId, account: session.id };
          queue.push(entry);
        }
        trimQueue(queue);
        save(queue);
        schedule();
        return queue.includes(entry);
      } catch { return false; } // A diagnostic must never break the failing operation.
    }
    // (checked against the account before it goes, not after: an answer is for the account it was sent as, and
    // deliver() keeps its receipts under that account whichever is signed in by then)
    async function post(session, body, controller) {
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await workerTransport.post("/log", {
          session, body, signal: controller.signal, guard: sameSession, after: false, drift: "Problem log session changed",
        });
        const answer = await response.json().catch(() => null);
        return { ok: response.ok && answer?.ok === true, status: response.status, answer };
      } finally {
        clearTimeout(timeout);
      }
    }
    // (what's sent for a queued entry: an automatic one as its codes, the server builds its text; a report as it was
    // built and shown)
    const wire = e => isReport(e)
      ? { at: e.at, firstAt: e.firstAt ?? e.at, kind: e.kind, count: 1, event: e.event, text: e.text }
      : { at: e.at, firstAt: e.firstAt, kind: e.kind, code: e.code, details: e.details, count: e.count, event: e.event, profile: e.profile,
        version: e.version };
    async function deliver(session, entries, controller = automatic) {
      if (!started || !sameSession(session) || (!enabled() && !entries.every(isReport)))
        throw new Error("Problem log session changed");
      const response = await post(session, JSON.stringify(envelope(entries, session.id)), controller);
      if (response.status === 413 && entries.length > 1) {
        const middle = Math.floor(entries.length / 2);
        // Finish both halves even if one contains a singleton too large for the server.
        const left = await deliver(session, entries.slice(0, middle), controller);
        if (left === "full") return left;
        const right = await deliver(session, entries.slice(middle), controller);
        return right === "full" ? right : left && right;
      }
      // (kept for the next day, whatever the answer calls them)
      if (response.answer?.full === true) {
        if (entries.some(isReport)) outcomes.set(entries[0].event, response.status);
        dayIsFull(laneOf(entries[0]), response.answer.now);
        return "full";
      }
      if (!response.ok || !Array.isArray(response.answer.results)) {
        lastStatus = response.status;
        for (const e of entries) outcomes.set(e.event, response.status);
        // (one entry the server can never take as it is, too large, not valid, or a report id it has for another
        // text: refused for good, not retried at the head of the queue with everything else waiting behind it,
        // round 7 review)
        if (entries.length === 1 && [400, 409, 413].includes(response.status)) {
          outcomes.set(entries[0].event, "refused");
          save(pending().filter(e => e.account !== session.id || e.event !== entries[0].event));
          return true;
        }
        if (response.status === 403 || response.status === 410) {
          const disabled = response.status === 410 || response.answer?.reason === "remoteLogDisabled";
          // (403/410 terminal rejection: drop queued uploads instead of retrying forever; remoteLogDisabled/410
          // drops reports too and reports a clear disabled message)
          if (disabled) {
            for (const e of entries) outcomes.set(e.event, "disabled");
            refuseAccount(session.id, entries, true);
            return true;
          }
          refuseAccount(session.id, entries);
        }
        return false;
      }
      entries.forEach((e, index) => outcomes.set(e.event, response.answer.results[index]));
      const done = new Set(entries.filter((_, index) =>
        ["accepted", "refused"].includes(response.answer.results[index])).map(e => e.event));
      save(pending().filter(e => e.account !== session.id || !done.has(e.event)));
      return done.size === entries.length;
    }
    async function flush() {
      if (!started || busy) return;
      loadFull();
      tellNative();
      if (enabled()) drainStaged();
      // (with the switch off, what the desktop app staged meanwhile goes too, round 6 review)
      else try { localStorage.removeItem(stagedKey); } catch { /* storage may be blocked */ }
      if (refused(auth()?.id)) return;
      const automaticOn = enabled();
      if (!automaticOn && !pending().some(isReport)) return;
      busy = true;
      let lane;
      try {
        const session = auth();
        if (!session) return;
        automatic = new AbortController();
        if (needsNativeCheck(session) && Date.now() >= (nativeRetry.retryAt || 0)) {
          let status;
          try {
            const response = await post(session, JSON.stringify(envelope([], session.id)), automatic);
            status = response.status;
            if (response.ok && response.answer.account === session.id && sameSession(session) && enabled()) {
              keepVerified(session);
              nativeRetry = {};
            } else if ((status === 403 || status === 410) && sameSession(session)) {
              const disabled = status === 410 || response.answer?.reason === "remoteLogDisabled";
              refuseAccount(session.id, [], disabled);
              return;
            } else nativeRetry = backOff(nativeRetry, status);
          } catch { nativeRetry = backOff(nativeRetry, status); }
        }
        if (!sameSession(session)) return;
        if (enabled() && isVerified(session)) {
          nativeAsked = session.id;
          window.__veraPendingProblems?.(session.id);
        }
        const all = pending().filter(e => isReport(e) || e.at >= Date.now() - 30 * 86400000);
        const queue = all.filter(e => e.account === session.id && (enabled() || isReport(e)) && Date.now() >= readyAt(laneOf(e)));
        lane = lanes.find(kind => queue.some(e => laneOf(e) === kind));
        if (!lane) { save(all); return; }
        const group = queue.filter(e => laneOf(e) === lane);
        const batch = lane === "report" ? group.slice(0, 1) : [...group.filter(e => e.sending), ...group.filter(e => !e.sending)];
        const entries = [];
        let totalBytes = size(JSON.stringify(envelope([], session.id)));
        for (const e of batch.slice(0, VERA_LOG_BATCH)) {
          const entry = wire(e);
          const entryBytes = size(JSON.stringify(entry)) + (entries.length ? 1 : 0);
          if (totalBytes + entryBytes > 32 * 1024) break;
          totalBytes += entryBytes;
          entries.push(entry);
        }
        const sent = new Set(entries.map(e => e.event));
        save(all.map(e => e.account === session.id && sent.has(e.event) ? { ...e, sending: true } : e));
        if (!entries.length) return;
        if (reportDraft?.account === session.id && sent.has(reportDraft.event)) reportDraft.dispatched = true;
        // ("full": they wait for the next day, which isn't a failure to try again soon)
        if (!(await deliver(session, entries))) throw new Error("Problem log batch incomplete");
        if (lane in quietUntil) quietUntil[lane] = Date.now() + ORDINARY_GAP;
        retries[lane] = { retryAt: Date.now() + (group.length > entries.length ? 4000 : 55000) };
        saveRetry();
      } catch {
        if (lane) {
          retries[lane] = backOff(retries[lane], lastStatus);
          saveRetry();
        }
      } finally {
        lastStatus = 0;
        automatic = null;
        busy = false;
        schedule();
      }
    }
    function settingsChanged() {
      if (!started) return;
      tellNative();
      if (enabled()) { schedule(); return; }
      dropTimings();
      automatic?.abort();
      keepVerified(null);
      nativeAsked = null;
      window.__veraPendingProblems?.("");
      clearTimeout(timer);
      timer = null;
      // (everything automatic goes, the desktop app's staged failures too; a report the user sent stays until the
      // server has it, under the same backoff)
      try { save(pending().filter(isReport)); localStorage.removeItem(stagedKey); } catch { /* storage may be blocked */ }
      schedule();
    }
    function reportNote(description, session = auth()) {
      return reportText(description, session).slice(0, 1500);
    }
    // The report's context, collected and cleaned once: the preview shows these values and Send sends the same ones
    // (REV 65 review: the preview listed kinds of details that were only collected after Send)
    async function prepareReport(collect, session) {
      const data = await collect();
      if (!sameSession(session)) throw new Error("The account changed. Send the report again.");
      const scalar = (source, fields) => Object.fromEntries(fields.flatMap(field => {
        const value = source?.[field];
        return typeof value === "boolean" || Number.isFinite(value) || value === null ? [[field, value]] : [];
      }));
      const label = (value, max = 120) => typeof value === "string"
        ? reportText(value, session).slice(0, max) : undefined;
      const status = (value, allowed) => allowed.includes(value) ? value : undefined;
      const { code, dxbi, where, platform, screen, online, player, tv } = data;
      const context = {
        // (REV 67: Vera's own version and app, which the owner reads, with dx.bi's after it: they said "dx.bi TV 2.38.4"
        // on a Vera phone. In the fields Vera's server already keeps: a new field would make an older server refuse it)
        version: VERA_LOG_VERSION,
        app: label([envelope([], session.id).app, [where, dxbi].filter(v => typeof v === "string" && v).join(" ")].filter(Boolean).join(" · ")),
        platform: label(platform), screen: label(screen), online: online === true,
        settings: Object.fromEntries(Object.entries(data.settings || {}).filter(([name, value]) =>
          veraLogSettingName(name) &&
          (typeof value === "boolean" || Number.isFinite(value))).slice(0, 120)),
        addons: Array.isArray(data.account?.addons) ? data.account.addons.slice(0, 40).map(a => ({
          name: label(a?.name, 60), ...scalar(a, ["configured", "catalogs"]),
        })) : [],
        library: scalar(data.library, ["total"]),
        viewers: {
          ...scalar(data.viewers, ["count", "parentPin", "hiddenTitles"]),
          current: scalar(data.viewers?.current, ["kids", "getsUnclaimed"]),
          sync: scalar(data.viewers?.sync, ["on", "signedIn", "minutesAgo", "failures", "waiting", "titlesClaimed"]),
        },
        episodes: scalar(data.episodes, ["showsIndexed", "withDatedEpisodes"]),
        calendar: scalar(data.calendar, ["stremioEpisodes", "addedByDxbi"]),
        streamingServer: { state: status(data.streamingServer?.state, ["Ready", "Loading", "Err"]), version: label(data.streamingServer?.version, 32) },
        player: {
          kind: status(player?.kind, ["torrent", "url", "external", "?"]),
          streamState: status(player?.streamState, ["Ready", "Loading", "Err"]),
          nativePlayer: status(player?.nativePlayer, ["mpv", "shell", "exo", "avplayer"]),
          converted: status(player?.converted, [false, "up front", "after a failure"]),
          video: scalar(player?.video, ["time", "duration", "width", "height", "error", "readyState"]),
        },
        device: { model: label(tv?.device), android: label(tv?.android), webView: label(tv?.webView),
          ...scalar(tv, ["phone"]), memoryMB: scalar(tv?.memoryMB, ["total", "available", "low"]) },
        recent: { errors: data.recentErrors?.length || 0, logs: data.recentLog?.length || 0, mpv: data.mpvLog?.length || 0 },
      };
      return { code: label(code, 10), context };
    }
    // (a preview that couldn't collect says why, as an answer: the phone's bridge drops a thrown error's message)
    async function reportPreview(collect, description, draftId = "") {
      const seq = ++previewSeq;
      try {
        const session = auth();
        if (!session) throw new Error("Sign in to Stremio to send a report.");
        const rawNote = String(description ?? "");
        const previous = reportDraft;
        const same = previous?.account === session.id && previous.key === session.key &&
          (!previous.queuedAt || Date.now() - previous.queuedAt <= VERA_LOG_REPORT_RETRY);
        const edit = same && previous.id === draftId ? previous : null;
        const view = draft => ({ draftId: draft.id, note: draft.note,
          context: JSON.stringify({ ...(draft.corrects ? { corrects: draft.corrects } : {}), ...draft.context }, null, 1) });
        if (edit?.rawNote === rawNote && !(edit.revising && edit.dispatched)) return view(edit);
        const base = edit || (same && !previous.queuedAt && Date.now() - previous.at < 600000 ? previous : null);
        const { code, context } = base || await prepareReport(collect, session);
        if (seq !== previewSeq || !sameSession(session)) throw new Error("Preview the report again before sending it.");
        const corrects = edit?.dispatched ? edit.event : edit?.corrects;
        const note = reportNote(rawNote, session);
        const text = JSON.stringify({ code, ...(corrects ? { corrects } : {}), description: note, ...context });
        reportDraft = { id: id(), event: edit && !edit.dispatched ? edit.event : id(),
          account: session.id, key: session.key, at: Date.now(), rawNote, note, code, context, corrects, text,
          queuedAt: edit && !edit.dispatched ? edit.queuedAt : undefined,
          revising: !!edit?.queuedAt && !edit.dispatched };
        return view(reportDraft);
      } catch (err) {
        return { failed: err?.message || "Couldn't collect the report's details." };
      }
    }
    // Sends the report the user previewed (its draft id), saved on this device first under its draft's fixed entry id:
    // lost neither offline nor when the app closes; Send pressed again reuses that entry, and the server stores a
    // resent id once. At most three reports wait on a device. Refused isn't "sent". (REV 65 review)
    async function sendReport(description, draftId) {
      // (before the log has started, nothing can be sent: said as it is, round 6 review)
      if (!started) throw new Error("Vera is still starting. Try again in a moment.");
      if (!hasEndpoint()) throw new Error("Cloud sync is disabled. Enable sync or configure a sync server in Settings first.");
      const session = auth();
      if (!session) throw new Error("Sign in to Stremio to send a report.");
      if (serviceKeepsNone()) throw new Error("Remote problem logging is disabled on this sync server.");
      const draft = reportDraft;
      if (!draftId || draft?.id !== draftId || draft.account !== session.id || draft.key !== session.key ||
          draft.rawNote !== String(description ?? "") || (draft.revising && draft.dispatched) ||
          (draft.queuedAt && Date.now() - draft.queuedAt > VERA_LOG_REPORT_RETRY))
        throw new Error("Preview the report again before sending it.");
      const queue = pending();
      let entry = queue.find(e => isReport(e) && e.account === session.id && e.event === draft.event);
      if (entry) entry.text = draft.text;
      else {
        if (queue.filter(isReport).length >= 3)
          throw new Error("Three reports are already waiting to be sent from this device. Try again once they've gone.");
        const now = draft.queuedAt ?? Date.now();
        entry = { at: now, firstAt: now, kind: "report", profile: "", count: 1, event: draft.event, account: session.id, text: draft.text };
        queue.push(entry);
      }
      if (size(JSON.stringify(envelope([wire(entry)], session.id))) > 30 * 1024) throw new Error("The report is too large to send.");
      trimQueue(queue);
      save(queue);
      draft.queuedAt = entry.at;
      draft.revising = false;
      const saved = "Vera's server didn't take the report just now. It's saved on this device and will retry for up to seven days.";
      // (under a backoff: it waits its turn)
      if (busy || Date.now() < readyAt("report")) { schedule(); throw new Error(saved); }
      outcomes.delete(entry.event);
      // (from here it may reach the server: this text is final for this id)
      entry.sending = true;
      save(queue);
      draft.dispatched = true;
      busy = true;
      try {
        await deliver(session, [wire(entry)], new AbortController());
      } catch { lastStatus = 0; }
      finally { busy = false; }
      const outcome = outcomes.get(entry.event);
      outcomes.delete(entry.event);
      if (outcome === "accepted") {
        if (reportDraft === draft) reportDraft = null;
        delete retries.report;
        saveRetry();
        schedule();
        return draft.code;
      }
      if (outcome === "refused") {
        if (reportDraft === draft) reportDraft = null;
        schedule();
        throw new Error("Vera's server refused this report. Change the note and try again.");
      }
      if (outcome === "disabled" || outcome === 410) {
        if (reportDraft === draft) reportDraft = null;
        throw new Error("Remote problem logging is disabled on this sync server.");
      }
      if (outcome === 403) {
        if (reportDraft === draft) reportDraft = null;
        throw new Error("Reports go through Vera's profile sync, which is off for this account. Turn it on in Settings, then send again.");
      }
      retries.report = backOff(retries.report, typeof outcome === "number" ? outcome : lastStatus);
      saveRetry();
      lastStatus = 0;
      schedule();
      throw new Error(saved);
    }
    // (REV 85) The places a stack names in the scripts the log may name, innermost first, at most three: file:line, or
    // file:line:column in Stremio's one-line scripts. "skip" leaves out the hook's own frame (console.error's wrapper)
    // (and in this app's own build of the plugin or dxbi-tv.js, with that build: log-redact.js, VERA_LOG_BUILT)
    const build = typeof __VERA_TARGET__ === "undefined" ? undefined : __VERA_TARGET__;
    function stackPlaces(stack, skip = 0) {
      if (typeof stack !== "string") return undefined;
      const places = [];
      for (const line of stack.split("\n").filter(line => /^\s*at\s/.test(line)).slice(skip)) {
        const at = line.match(/(?:^|[\s(/])([\w.-]{1,60}\.js)(?:\?[^\s():]*)?:(\d{1,7}):(\d{1,8})\)?\s*$/);
        if (!at || !VERA_LOG_SCRIPTS.includes(at[1])) continue;
        places.push(at[1] + ":" + at[2] + (VERA_LOG_BUNDLES.includes(at[1]) || (build && VERA_LOG_BUILT.includes(at[1])) ? ":" + at[3] : ""));
        if (places.length === 3) break;
      }
      return places.length ? places.join(" < ") : undefined;
    }
    // A page error, as dx.bi's hooks remember it ("error: …", "unhandled: …", or "… @ file:line"), and since REV 85 what
    // it came with ("about"): the console call's arguments and its stack, the rejection's reason, the error event's
    // error. Only fixed words and places get in (log-redact.js): an error's type, a label of Stremio's, where it was.
    function pageError(text, about = null) {
      const source = text.startsWith("unhandled:") ? "rejection" : text.startsWith("error:") ? "console" : "error";
      const values = [about?.error, about?.reason, ...(Array.isArray(about?.args) ? about.args : [])];
      // (an Error, a DOMException, or one from another frame: by its shape, not instanceof)
      const thrown = values.find(v => v && typeof v === "object" && typeof v.name === "string" && typeof v.message === "string");
      const named = thrown && VERA_LOG_ERRORS.has(thrown.name) ? thrown.name : undefined;
      const code = named || [...VERA_LOG_ERRORS].find(name => new RegExp("\\b" + name + "\\b").test(text));
      const first = source === "console" && typeof about?.args?.[0] === "string" ? about.args[0].trim().replace(/:$/, "") : "";
      const label = VERA_LOG_LABELS.includes(first) ? first : undefined;
      // (REV 67: the script and line, as the page wrote them: "… @ dxbi.plugin.js:1234". The file name only)
      // (or a stack's first frame written in the text. Only the names Vera's pages run are kept: log-redact.js, veraLogWhere)
      const at = text.match(/ @ ([\w.-]{1,60}\.js):(\d{1,7})$/) || text.match(/\b([\w.-]{1,60}\.js):(\d{1,7}):\d{1,7}\b/);
      // (REV 85: where the error was made, from its own stack; else where console.error was called, past the wrapper)
      const where = stackPlaces(thrown?.stack) || (source === "console" ? stackPlaces(about?.stack, 1) : undefined) ||
        (at && VERA_LOG_SCRIPTS.includes(at[1]) ? at[1] + ":" + at[2] : undefined);
      const built = build && where && where.split(" < ").some(place => VERA_LOG_BUILT.includes(place.split(":")[0])) ? build : undefined;
      const failure = (label && about.args[1]) || about?.reason || about?.error;
      // (REV 189: what it was about, "veraSeed is not defined", from the error's message or the text the hook wrote,
      // "…TypeError: x is not a function @ dxbi.plugin.js:12". Only a fixed problem and a name shaped like code get in)
      const said = typeof thrown?.message === "string" ? thrown.message
        : code && text.match(new RegExp("\\b" + code + ": (.{1,300}?)(?: @ [\\w.-]{1,60}\\.js:\\d{1,7})?$"))?.[1];
      // (a name only from a real Error object, from any frame, of the type the engine throws for that message: not a
      // plain object shaped like one, an Error of another type, or the hook's text. Code that throws its own TypeError or
      // ReferenceError in the engine's words would still pass; none of Vera's does)
      const engine = typeof thrown?.message === "string" && Object.prototype.toString.call(thrown) === "[object Error]" &&
        (thrown.name === "TypeError" || thrown.name === "ReferenceError") ? thrown.name : undefined;
      const { problem, symbol } = veraLogMissing(said, engine);
      return add("page", source, { error: code, problem, symbol, label, where, build: built,
        errorCode: failure?.code, critical: failure?.critical });
    }
    const windowsPlayer = (() => {
      const selector = '[class*="player-container"] video';
      const video = () => document.querySelector(selector);
      let previousError, replacement, offeredFor = null;
      // The error panel offered mpv or VLC (once per stream that failed: REV 65 review, the offer wasn't logged)
      function offered() {
        if (!enabled() || !IN_APP || IN_TV || currentRoute() !== "player") return;
        const key = location.hash + "|" + (video()?.currentSrc || "");
        if (offeredFor === key) return;
        offeredFor = key;
        add("player", "offered", { streamKind: "external" });
      }
      const details = stream => ({
        streamKind: stream?.infoHash && !stream.url ? "torrent" : stream?.url ? "url" : undefined,
        release: stream && [stream.name, stream.description, stream.title].join("\n"),
      });
      async function error(media = video()) {
        if (!enabled() || !IN_APP || IN_TV || currentRoute() !== "player") return;
        const code = media?.error?.code, hash = location.hash, src = media?.currentSrc;
        if (previousError?.hash === hash && previousError.src === src &&
            (previousError.code === code || code == null)) return;
        previousError = { hash, src, code };
        if (replacement?.hash === hash) replacement.failed = true;
        const session = auth();
        const state = await Promise.resolve(core()?.getState?.("player")).catch(() => null);
        if (!session || !sameSession(session)) return;
        const current = hash === location.hash ? state : null;
        const errorCode = code ?? (current?.stream?.type === "Err" ? current.stream.content?.code : undefined);
        add("player", "failed", { ...details(current?.selected?.stream), errorCode });
      }
      function move(stream) {
        if (!enabled() || !IN_APP || IN_TV) return;
        if (replacement) replacement.finish(replacement.failed ? "retryFailed" : "closed");
        // (its own id: two retries with the same traits stay two, each with its outcome)
        const traits = { ...details(stream), attempt: attemptId() };
        if (!add("player", "trying", traits)) return;
        const old = video(), oldSrc = old?.currentSrc, session = auth();
        const startedAt = Date.now(), hash = "#" + String(stream.deepLinks.player).replace(/^#/, "");
        const next = { hash, failed: false, finish, observe };
        replacement = next;
        let loaded, src, lastTime;
        const watch = setInterval(() => observe(), 250);
        function observe(loadstart = false) {
          if (!enabled() || !sameSession(session)) { clearInterval(watch); replacement = null; return; }
          if (location.hash !== hash || Date.now() - startedAt >= 120000) {
            finish(next.failed ? "retryFailed" : "closed");
            return;
          }
          const media = video();
          if (!media || next.failed || !media.currentSrc) return;
          const time = media.currentTime;
          const changed = media !== old || media.currentSrc !== oldSrc;
          const observed = media === loaded && media.currentSrc === src;
          if (loadstart || (!observed && changed)) {
            loaded = media;
            src = media.currentSrc;
            lastTime = time;
            return;
          }
          if (!observed) return;
          // mpv's video proxy still has the old stream's time and pause state when it announces a new path.
          if (!media.paused && !media.seeking && !media.error && time > lastTime) finish("played");
          lastTime = time;
        }
        function finish(outcome) {
          clearInterval(watch);
          replacement = null;
          if (sameSession(session)) add("player", outcome, traits);
        }
      }
      function start() {
        if (!IN_APP || IN_TV) return;
        document.addEventListener("error", e => {
          if (e.target === video()) void error(e.target);
        }, true);
        document.addEventListener("playing", e => {
          if (e.target !== video()) return;
          previousError = null;
          replacement?.observe();
        }, true);
        document.addEventListener("loadstart", e => {
          if (e.target !== video()) return;
          previousError = null;
          if (replacement?.hash === location.hash) replacement.observe(true);
        }, true);
      }
      return { start, move, error, offered };
    })();
    function hookStorage() {
      if (typeof Storage === "undefined" || !Storage.prototype || Storage.prototype.__veraLogHooked) return;
      Storage.prototype.__veraLogHooked = true;
      const wrap = (name, onWrite) => {
        const orig = Storage.prototype[name];
        if (typeof orig !== "function") return;
        Storage.prototype[name] = function (...args) {
          const result = orig.apply(this, args);
          try { if (this === localStorage && onWrite(args[0])) tellNative(); } catch { /* ignore */ }
          return result;
        };
      };
      wrap("setItem", k => k === "profile");
      wrap("removeItem", k => k === "profile");
      wrap("clear", () => true);
    }
    function start(recentErrors = []) {
      if (started) return;
      started = true;
      loadRetry();
      loadFull();
      loadVerified();
      settingsChanged();
      windowsPlayer.start();
      try { claimTimings(); } catch { /* only the timings */ }
      try { observePageTimings(); } catch { /* only the timings */ }
      setInterval(saveTimings, 60000);
      window.addEventListener?.("pagehide", () => { saveTimings(); handOver(); });
      document.addEventListener?.("visibilitychange", () => { if (document.hidden) saveTimings(); });
      for (const line of recentErrors) {
        const text = line.replace(/^\d\d:\d\d:\d\d /, "");
        if (!text.startsWith("warn:")) pageError(text);
      }
      if (Array.isArray(window.__veraStorageRecovered) && window.__veraStorageRecovered.length) {
        stageStorageRecovered(window.__veraStorageRecovered);
      }
      window.__veraOnCoreEvent?.(ev => {
        if (ev?.name === "CoreEvent" && ev.args?.event === "StorageRecovered" && Array.isArray(ev.args.args?.keys)) {
          stageStorageRecovered(ev.args.args.keys);
          flushStorageRecovered();
        }
      });
      flushStorageRecovered();
      hookStorage();
      window.addEventListener?.("storage", e => { if (!e?.key || e.key === "profile") tellNative(); });
      window.addEventListener?.("hashchange", tellNative);
      window.addEventListener?.("focus", tellNative);
      document.addEventListener?.("visibilitychange", () => { if (!document.hidden) tellNative(); });
      setInterval(() => void flush(), 180000);
      if (enabled()) drainStaged();
    }
    // (REV 67) A title's place in this profile's library, as fixed words for "missing": why Continue Watching may leave
    // it out. Stremio's rule (stremio-core, LibraryItem::is_in_continue_watching): not "other", in the library or
    // temporary, and a place saved
    function libraryState(item, shown) {
      if (shown) return "shown";
      if (!item) return "not in library";
      if (item.state?.timesWatched > 0 && !(item.state?.timeOffset > 0)) return "watched";
      if (!(item.state?.timeOffset > 0)) return "no place saved";
      if (item.removed && !item.temp) return "removed";
      return "hidden";
    }
    // (REV 67: the account signed in now, for a playback to carry: its title is logged only under it)
    const account = () => (enabled() ? auth()?.id || "" : "");
    return { add, enabled, pageError, flush, settingsChanged, reportPreview, sendReport, windowsPlayer, start, attemptId, tellNative, libraryState, account, startOperation, endedOperation, arrived, pausedOf, timedMany, timedBatch };
  })();
  window.veraLog = veraLog;
