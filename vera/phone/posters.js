      // Vera: each billboard title's best poster with no words on it, from TMDB (section 27), by type:id
      async veraPosters(items) {
        const gen = arguments[1];
        const myGen = gen != null ? gen : (this.veraBillboardGen = (this.veraBillboardGen || 0) + 1);
        if (myGen !== this.veraBillboardGen) return {};
        if (this.veraBillboardPending && typeof this.veraBillboardPending.cancel === "function") this.veraBillboardPending.cancel();
        this.veraBillboardPending = null;
        const token = apiKey("tmdbKey");
        const out = {};
        if (!token) return out;
        let print = 0;
        for (let i = 0; i < token.length; i++) print = (print * 31 + token.charCodeAt(i)) >>> 0;
        const bearer = token.startsWith("eyJ");
        const withKey = (url) => (bearer ? url : url + (url.includes("?") ? "&" : "?") + "api_key=" + encodeURIComponent(token));
        const init = bearer ? { headers: { Authorization: "Bearer " + token } } : {};
        const get = (url) => fetch(withKey(url), { ...init, signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        // a poster's look from TMDB's 92 px copy, to tell two uploads of the same picture (a copy, a lighter one,
        // one cropped closer) apart from two pictures; undefined where pictures can't be read at all (nothing to
        // compare by), null when this one didn't load or decode (asked again later)
        const look = async (path) => {
          if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return undefined;
          try {
            const r = await fetch("https://image.tmdb.org/t/p/w92" + path, { signal: AbortSignal.timeout(5000) });
            if (!r.ok) return null;
            const bmp = await createImageBitmap(await r.blob());
            const w = bmp.width, h = bmp.height;
            // its greys, read once at its own size (the canvas's own shrinking is too rough to compare by:
            // the averaging below is done by hand, the same on every phone)
            const g = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
            g.drawImage(bmp, 0, 0);
            const d = g.getImageData(0, 0, w, h).data;
            const lum = new Float32Array(w * h);
            for (let i = 0; i < w * h; i++) lum[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
            // a part of the picture as 16 × 24 averaged greys, its brightness and contrast taken out (a lighter
            // or graded copy still matches)
            const W = 16, H = 24;
            const grab = (sx, sy, sw, sh) => {
              const v = [];
              for (let cy = 0; cy < H; cy++) for (let cx = 0; cx < W; cx++) {
                const x0 = Math.floor(sx + (cx * sw) / W), x1 = Math.max(x0 + 1, Math.floor(sx + ((cx + 1) * sw) / W));
                const y0 = Math.floor(sy + (cy * sh) / H), y1 = Math.max(y0 + 1, Math.floor(sy + ((cy + 1) * sh) / H));
                let s = 0, n = 0;
                for (let y = y0; y < Math.min(y1, h); y++) for (let x = x0; x < Math.min(x1, w); x++) { s += lum[y * w + x]; n++; }
                v.push(n ? s / n : 0);
              }
              const mean = v.reduce((a, b) => a + b, 0) / v.length;
              const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) || 1;
              return v.map((x) => (x - mean) / sd);
            };
            // the whole picture, then crops of it from 95% to 70% of its size at 9 places each: a copy zoomed in
            // or moved matches one of them
            const views = [grab(0, 0, w, h)];
            for (const s of [0.95, 0.85, 0.78, 0.7]) for (const fx of [0, 0.5, 1]) for (const fy of [0, 0.5, 1]) views.push(grab((w - w * s) * fx, (h - h * s) * fy, w * s, h * s));
            return views;
          } catch (_) {
            return null; // (a picture that won't load or decode counts as different for now: kept)
          }
        };
        // the same picture: one's whole within 0.35 (mean difference of the greys) of one of the other's views.
        // (Measured in the phone's WebView on six titles' posters: copies and re-crops of one picture
        // 0.01-0.20, different pictures 0.56 or more.)
        const apart = (a, b) => a.reduce((n, x, i) => n + Math.abs(x - b[i]), 0) / a.length;
        const same = (a, b) => !!(a && b) && Math.min(...b.map((v) => apart(a[0], v)), ...a.map((v) => apart(b[0], v))) < 0.35;
        const isAiPosterActive = () => typeof veraAi !== "undefined" && typeof veraAi.posterCheckEnabled === "function" && veraAi.posterCheckEnabled() && !(typeof veraAi.visionPaused === "function" && veraAi.visionPaused());
        const best = async (images, titleMeta, useAi) => {
          // (1000 px wide or more: TMDB's posters marked with no language that still have words on them, its
          // title or credits, are almost always smaller uploads, scans and copies; studios' key art is 2000 px)
          const posters = (images && Array.isArray(images.posters) ? images.posters : [])
            .filter((p) => p && !p.iso_639_1 && /^\/[\w.-]+$/.test(p.file_path || "") && p.width >= 1000 && p.aspect_ratio > 0.6 && p.aspect_ratio < 0.72);
          // (a vote average held down while it has few votes: one 10 doesn't beat many 5.5s)
          const score = (p) => ((Number(p.vote_average) || 0) * (Number(p.vote_count) || 0)) / ((Number(p.vote_count) || 0) + 3) + (Number(p.width) || 0) / 1e6;
          // the best, and up to three more voted at least half as well (a poster with no votes only when it's the
          // one there is), none the same picture as one before it: the card goes through them, the next one
          // every third time the app opens
          const sorted = posters.sort((a, b) => score(b) - score(a));
          const top = sorted.length ? score(sorted[0]) : 0;
          const good = sorted.filter((p, i) => i === 0 || (score(p) >= top * 0.5 && (Number(p.vote_count) || 0) > 0));
          if (!good.length) return { posters: [], complete: true };
          let kept = [];
          let complete = true;
          const dedupCap = useAi ? 6 : 4;
          if (good.length < 2) {
            kept = [{ path: good[0].file_path }];
          } else {
            for (const p of good) {
              if (kept.length === dedupCap) break;
              const bits = await look(p.file_path);
              if (bits === null) complete = false;
              if (kept.some((k) => same(k.bits, bits))) continue;
              kept.push({ path: p.file_path, bits });
            }
          }
          if (useAi) {
            const checked = await veraAi.checkBillboardPosters(titleMeta, kept.map((k) => k.path), { deadline: Date.now() + 30000, maxKeep: 4 });
            return {
              posters: checked.paths.map((p) => "https://image.tmdb.org/t/p/w1280" + p),
              complete: complete && checked.complete,
              visionFailed: !!checked.visionFailed,
            };
          }
          return { posters: kept.slice(0, 4).map((k) => "https://image.tmdb.org/t/p/w1280" + k.path), complete };
        };
        // a title's posters ([] for none) and whether they're the final answer (a picture that didn't load may
        // have let a second copy in: used now, not kept, asked again in 10 minutes; the third time a picture
        // doesn't load, kept as it is, so one that never loads doesn't send every opening back to TMDB);
        // transient AI vision failures use the 10-minute cooldown without incrementing :tries; null when TMDB didn't answer
        const lookup = async (m, key, useAi) => {
          const kind = m.type === "movie" ? "movie" : "tv";
          const f = await get("https://api.themoviedb.org/3/find/" + m.id + "?external_source=imdb_id");
          const hit = f && ((kind === "movie" ? f.movie_results : f.tv_results) || [])[0];
          const images = hit && hit.id ? await get("https://api.themoviedb.org/3/" + kind + "/" + hit.id + "/images?include_image_language=null") : null;
          if (!f || (hit && hit.id && !images)) return null;
          const found = await best(images, { type: m.type, id: m.id, name: m.name || "" }, useAi);
          if (!found.complete && !found.visionFailed) {
            const tries = (Number(readCached(key + ":tries")) || 0) + 1;
            writeCached(key + ":tries", tries);
            if (tries >= 3) found.complete = true;
          }
          if (found.complete) writeCached(key, found.posters);
          return found;
        };
        // which time the app has opened: counted once each time the plugin starts (the app's engine starts it
        // with the app). Without storage (blocked or full) it stays 0: the best poster, every time.
        if (this.veraOpen === null) {
          this.veraOpen = 0;
          try {
            // (the first time: 0, the best poster)
            const opens = parseInt(localStorage.getItem("vera.posterOpens"), 10) || 0;
            localStorage.setItem("vera.posterOpens", String(opens + 1));
            this.veraOpen = opens;
          } catch (_) { /* (no storage: stays on the best poster) */ }
        }
        let timedOut = false, done = false, cancelled = false, foundSeq = 0;
        const waiters = new Set();
        const wake = () => { for (const fn of [...waiters]) { waiters.delete(fn); fn(); } };
        const one = async (m) => {
          if (!m || !/^tt\d+$/.test(String(m.id || "")) || (m.type !== "movie" && m.type !== "series")) return;
          const useAi = isAiPosterActive();
          const key = "veraPoster:v7:" + m.type + ":" + m.id + ":tmdb" + print.toString(36) + (useAi ? ":ai" : "");
          const askKey = useAi && typeof veraAi.cacheTag === "function" ? key + ":" + veraAi.cacheTag() : key;
          let found = readCached(key);
          if (found === undefined) {
            // (one lookup per title at a time, whoever asks; one TMDB didn't answer isn't asked again for 10 minutes;
            // askKey includes AI key/model tag so fixing OpenRouter settings retries immediately without waiting 10 min)
            let ask = this.veraPosterAsks.get(askKey);
            if (!ask || (ask.failed && Date.now() - ask.failed > 600000)) {
              const fresh = { failed: 0 };
              fresh.promise = lookup(m, key, useAi).then((v) => {
                if (v === null || !v.complete) fresh.failed = Date.now();
                else this.veraPosterAsks.delete(askKey);
                return v && v.posters;
              }).catch(() => {
                fresh.failed = Date.now();
                return null;
              });
              this.veraPosterAsks.set(askKey, fresh);
              ask = fresh;
            }
            found = await ask.promise;
          }
          if (Array.isArray(found) && found.length) {
            out[m.type + ":" + m.id] = found[Math.floor(this.veraOpen / 3) % found.length];
            // (the one it changes to three openings on: the app downloads it ahead, so it comes in at once)
            const next = found[(Math.floor(this.veraOpen / 3) + 1) % found.length];
            if (next !== out[m.type + ":" + m.id]) this.veraNext.set(m.type + ":" + m.id, next);
            else this.veraNext.delete(m.type + ":" + m.id);
            if (timedOut) { foundSeq++; wake(); }
          }
        };
        // (six at a time: TMDB's limit is about 50 requests a second. Home waits 4 s at most: posters still
        // being looked up continue in the background and replace the fallback backdrop via phone.veraBillboardLater)
        const queue = items.slice();
        const all = Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await one(queue.shift()); }))
          .finally(() => { done = true; wake(); });
        let timer;
        await Promise.race([all, new Promise((r) => { timer = setTimeout(() => { timedOut = true; r(); }, 4000); })]);
        if (typeof clearTimeout === "function") clearTimeout(timer);
        if (!done && myGen === this.veraBillboardGen) {
          this.veraBillboardPending = {
            gen: myGen,
            out,
            mapped: null,
            isDone: () => done,
            foundSeq: () => foundSeq,
            sentSeq: foundSeq,
            cancel: () => { cancelled = true; wake(); },
            wait: (ms) => new Promise((resolve) => {
              if (done || cancelled) return resolve();
              let t;
              const finish = () => {
                waiters.delete(finish);
                if (typeof clearTimeout === "function") clearTimeout(t);
                resolve();
              };
              waiters.add(finish);
              t = setTimeout(finish, ms);
            }),
          };
        }
        return { ...out };
      },
