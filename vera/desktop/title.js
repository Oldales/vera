// Electron title page. Stremio keeps ownership of meta_details and all stream links.
function createDesktopTitle(assets) {
    const model = createTitleModel();
    const paths = {
        back: "M20 12H4m7-7-7 7 7 7", next: "M9 5l7 7-7 7", down: "M5 9l7 7 7-7",
        search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6", play: "M7 4.5v15l12-7.5Z",
        plus: "M12 4v16M4 12h16", tick: "M4 12l5 5L20 6", more: "M5 12h.1M12 12h.1M19 12h.1",
        close: "M5 5l14 14M5 19 19 5", streams: "M4 6h.4M4 12h.4M4 18h.4M9 6h11M9 12h11M9 18h11",
        trailer: "M3 6h18v14H3ZM3 10h18M8 6l-3 4m9-4-3 4m9-4-3 4",
        grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z", rows: "M4 5h16M4 12h16M4 19h16",
        eye: "M2 12Q12-4 22 12Q12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
        hide: "M3 3l18 18M9 5q7-2 13 7l-3 4M5 7l-3 5q6 9 14 6M9 10a3 3 0 0 0 5 5",
        watched: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M8 12l3 3 5-6",
        download: "M12 3v12m-5-5 5 5 5-5M4 17v3h16v-3",
        users: "M13 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M2 20v-1a5 5 0 0 1 5-5h5a5 5 0 0 1 5 5v1M17 5a3.5 3.5 0 0 1 0 6.5m2 3q3 1 3 5",
    };
    const icon = k => `<svg aria-hidden="true" class="${k === "down" ? "chev" : ""}" viewBox="0 0 24 24" fill="${k === "play" ? "currentColor" : "none"}" stroke="currentColor" stroke-width="${k === "more" ? 3.6 : 1.9}" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[k]}"/></svg>`;
    const img = (url, alt = "", cls = "") => /^https?:\/\//i.test(url)
        ? `<img src="${esc(url)}" class="${cls}" alt="${esc(alt)}" draggable="false" decoding="async">` : "";
    const btn = (key, html, cls = "", label = "", attr = "") =>
        `<button data-k="${esc(key)}" class="${cls}" ${label ? `aria-label="${esc(label)}" title="${esc(label)}"` : ""} ${attr}>${html}</button>`;
    const ib = (k, i, label, cls = "icon", attr = "") => btn(k, icon(i), cls, label, attr);
    const option = (k, i, title, sub = "", checked = false) => btn(k,
        icon(i) + "<span>" + esc(title) + (sub ? "<small>" + esc(sub) + "</small>" : "") + "</span>" + (checked ? icon("tick") : ""), "option");
    const code = v => v ? model.epLabel(v).replace(" · ", " ") || "Special" : "";
    const date = v => v.released && Number.isFinite(Date.parse(v.released))
        ? new Date(v.released).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
    const seasonName = n => n === 0 ? "Specials" : "Season " + n;
    const owner = () => veraWatch.owner(true).key;
    const external = () => document.querySelector(".dxe-modal, .dxe-who, .dxe-kids-block, .dxe-theatre, .vera-cover, .dxp-panel.is-open");
    let active, font;

    function route() {
        if (currentRoute() !== "detail") return null;
        const t = parseDetailHref(location.hash);
        if (!t || !["movie", "series"].includes(t.type)) return null;
        if (restrict.kidsAge() && !restrict.unlocked && restrict.verdict(t.type, t.id) !== true) return null;
        return { ...t, key: JSON.stringify([owner(), t.type, t.id]) };
    }

    function destroy() {
        active?.dispose();
        active = null;
    }

    function ensure() {
        const target = route();
        if (active && target?.key !== active.key) destroy();
        if (!target || (!active && !dpage.root())) return;
        if (!active) {
            active = openPage(target);
            active.read();
        }
        active.sync();
    }

    function openPage({ type, id, key }) {
        const viewer = viewers.current();
        const live = () => active?.key === key && !signal.aborted && route()?.key === key;
        const abort = new AbortController(), { signal } = abort;
        const host = document.createElement("div");
        host.id = "vera-title-host";
        const root = host.attachShadow({ mode: "open" });
        const $ = selector => root.querySelector(selector);
        const focus = k => k && $('[data-k="' + CSS.escape(k) + '"]')?.focus({ preventScroll: true });
        const app = document.createElement("main");
        app.id = "vera-title";
        app.tabIndex = -1;
        const style = document.createElement("style");
        style.textContent = assets.css;
        root.append(style, app);
        app.innerHTML = `<div class="vt-view"><div class="art"></div><nav></nav><div class="vt-page">
            <section class="hero"></section><div class="bar"><div class="tabs" role="tablist" aria-label="Title sections"></div><div class="tools"></div></div>
            <section class="vt-panel" tabindex="-1" role="tabpanel"></section></div></div>
            <div class="vt-over" hidden></div><div role="status" class="toast"></div>`;
        const page = $(".vt-page"), panel = $(".vt-panel"), view = $(".vt-view"), over = $(".vt-over");
        const prefsKey = viewers.key("desktopTitle");
        let { list = false, hide = false } = store.get(prefsKey, {}) || {};
        let m, snap, season, tab = type === "series" ? 0 : 3, origin, timer, poll, heroHeight, lastState;
        let sourceId, sourceReady, sourceRows = [], native = false, detailsRoot, nativeInert, busy = false;
        const extra = {};
        const visible = () => !native && host.isConnected && !host.hidden;
        const sections = type === "series" ? [0, 1, 2, 3] : [3, 1, 2];
        const label = ["Episodes", "Trailers & Extras", "More Like This", "Details"];
        const toast = msg => {
            clearTimeout(timer);
            $(".toast").textContent = msg;
            timer = setTimeout(() => $(".toast").textContent = "", 2800);
        };
        const observer = new ResizeObserver(measure);
        const closeNative = btn("return", icon("back") + "Back to title", "primary");
        const back = document.createElement("div");
        back.innerHTML = closeNative;
        back.style.cssText = "position:fixed;top:calc(var(--dx-chrome-top,0px) + 12px);left:5rem;z-index:86;font:600 14px 'Segoe UI',sans-serif;color:white;background:#161820;border-radius:10px;padding:10px 16px";
        back.hidden = true;
        root.append(back);
        back.firstChild.style.cssText = "display:flex;align-items:center;gap:8px;cursor:pointer;font:inherit;background:none;border:none;color:inherit";
        back.querySelector("svg").style.width = "20px";

        function sync() {
            if (!m) return;
            const el = dpage.root();
            if (detailsRoot !== el) {
                if (detailsRoot) detailsRoot.inert = nativeInert;
                detailsRoot = el;
                nativeInert = el?.inert;
            }
            if (downloads.picking) {
                const video = quickPlay.videoOf(location.hash);
                if (video?.id === id && video.videoId === downloads.picking) native = true;
                else downloads.picking = null;
            }
            if (el) el.inert = native ? nativeInert : true;
            app.hidden = native;
            back.hidden = !native;
            if (sourceId) refreshSources();
        }

        function dispose() {
            abort.abort();
            observer.disconnect();
            clearTimeout(timer);
            clearTimeout(poll);
            if (detailsRoot) detailsRoot.inert = nativeInert;
            if (native) downloads.picking = null;
            host.remove();
        }

        async function read() {
            if (busy || !live()) return;
            busy = true;
            clearTimeout(poll);
            try {
                const state = await core().getState("meta_details");
                const path = state?.selected?.metaPath;
                if (!live() || path?.type !== type || path.id !== id) return;
                const meta = model.readyMeta(state);
                if (!meta || !meta.name || (type === "series" && !meta.videos?.some(v => v.season != null))) return;
                const lib = state.libraryItem;
                const signature = JSON.stringify([meta.inLibrary, meta.watched, lib?.removed, lib?.temp, lib?.state, meta.videos?.map(v => [v.id, v.watched, v.progress, v.upcoming]),
                    new Date().toISOString().slice(0, 10)]);
                if (signature === lastState) return;
                const first = !snap;
                snap = { type, id, meta, lib };
                if (first) {
                    coreMeta.remember(id, meta);
                    extra.info = coreMeta.get(type, id);
                }
                render();
                lastState = signature;
                if (first) enrich();
            } catch (err) {
                log("Desktop title read failed", err);
            } finally {
                busy = false;
                if (live()) poll = setTimeout(read, m ? 3000 : 400);
            }
        }

        function enrich() {
            const load = (name, request) => Promise.resolve(request).then(value => {
                if (!live() || !value) return;
                extra[name] = value;
                render();
            }).catch(error => log("Desktop title " + name, error));
            extra.reviewsOff = !settings.reviews;
            const infoPromise = Promise.resolve(getInfo(type, id)).catch(error => { log("Desktop title info", error); return null; });
            load("info", infoPromise.then(info => info ? ({ ...extra.info, ...info }) : null));
            if (settings.reviews) load("scores", reviews.load({ type, id, key: type + ":" + id }).then(r => r?.scores));
            if (type === "series" && model.isTt(m.imdbId)) load("show", showInfo(m.imdbId));
            if (!apiKey("tmdbKey") && type === "movie") {
                load("portraits", Promise.all(m.people.slice(0, 10).map(async p => [p.name, await wikipediaPhoto(p.name)])).then(pairs => new Map(pairs)));
            }
            const startCatalogAndTmdb = tt => {
                if (!tt) return;
                const movie = type === "movie", media = movie ? "movie" : "tv";
                const hasCatalog = typeof veraCatalog !== "undefined" && veraCatalog && typeof veraCatalog.fetchTitleIntel === "function";
                const catPromise = hasCatalog
                    ? veraCatalog.fetchTitleIntel(media, tt, { timeoutMs: 2200 })
                        .then(c => (c && (!c.media || c.media === media) ? c : null))
                        .catch(() => null)
                    : Promise.resolve(null);
                if (hasCatalog) load("catalog", catPromise);
                if (apiKey("tmdbKey")) {
                    load("tmdb", (async () => {
                        const append = movie ? "credits,release_dates" : "credits,content_ratings";
                        let timer;
                        const catQuick = hasCatalog
                            ? await Promise.race([
                                catPromise,
                                new Promise(r => { timer = setTimeout(() => r(null), 350); }),
                            ]).finally(() => clearTimeout(timer))
                            : null;
                        const catTmdbId = Number(catQuick?.tmdbId) > 0 ? Number(catQuick.tmdbId) : 0;
                        if (catTmdbId) {
                            try {
                                return await veraSearch.get(media + "/" + catTmdbId, { append_to_response: append });
                            } catch (err) {
                                if (!/\(404\)/.test(String(err?.message || ""))) throw err;
                            }
                        }
                        const result = await veraSearch.tmdbFind(tt);
                        const match = (movie ? result?.movie_results : result?.tv_results)?.[0];
                        if (match?.id && Number(match.id) !== catTmdbId) {
                            return veraSearch.get(media + "/" + match.id, { append_to_response: append });
                        }
                        return null;
                    })());
                }
            };
            if (m.imdbId) startCatalogAndTmdb(m.imdbId);
            else infoPromise.then(info => { if (live() && model.isTt(info?.imdbId)) startCatalogAndTmdb(info.imdbId); });
            load("more", related());
        }

        async function related() {
            const canAskMore = !!m.imdbId && (
                !!apiKey("tmdbKey") ||
                (typeof veraCatalog !== "undefined" && !!veraCatalog && typeof veraCatalog.fetchFranchise === "function")
            );
            const primary = canAskMore
                ? await veraSearch.more(type, m.imdbId).catch(err => log("More Like This", err)) : null;
            if (primary?.like?.length || !live()) return primary;
            // Trailers and collection entries are usable even while the genre catalog is loading or offline.
            if (primary?.videos?.length || primary?.collection?.items?.length) {
                extra.more = { ...primary, pending: true };
                render();
            }
            try {
                return { ...primary, like: await fromGenre() };
            } catch (err) {
                log("Related titles unavailable", err);
                return { ...primary, like: [], failed: true };
            }
        }

        async function fromGenre() {
            // With no TMDB results, use the same genre catalog as Discover. Preserve
            // the provider's order and apply Vera's normal per-viewer title checks.
            const { catalogs } = await veraSearch.config(type, false);
            const cat = catalogs.find(c => c.official && c.acceptsGenre && c.key.split("|")[1] === type);
            const genre = cat && m.genres.find(g => !cat.genres.length || cat.genres.includes(g));
            if (!genre || !live()) return [];
            const result = await veraSearch.catalogPage(cat, { genres: { [genre]: 1 } }, 1, viewer.id);
            if (!live()) return [];
            const titles = result.items.filter(v => v.id !== id && v.type === type && v.poster).slice(0, 30);
            const kept = await api.phone.veraKeep(titles, type);
            return kept.slice(0, 20);
        }

        // The same public show lookup the phone uses when a catalog omits cast
        // portraits. Use season and episode numbers, never array position.
        async function showInfo(tt) {
            const cacheKey = "desktopShow:" + tt;
            const cached = readCached(cacheKey);
            if (cached) return cached;
            const get = async url => {
                const res = await fetch("https://api.tvmaze.com/" + url, { signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]) });
                if (!res.ok) throw Error("TVMaze " + res.status);
                return res.json();
            };
            const show = await get("lookup/shows?imdb=" + tt);
            if (!Number.isInteger(show?.id)) return null;
            const data = await get("shows/" + show.id + "?embed[]=cast&embed[]=seasons&embed[]=episodes");
            const embedded = data._embedded || {};
            const result = {
                cast: (embedded.cast || []).slice(0, 14).map(({ person, character }) =>
                    ({ name: person.name, role: character?.name || "", photo: person.image?.medium })),
                posters: (embedded.seasons || []).map(s => [s.number, s.image?.medium]),
                minutes: Object.fromEntries((embedded.episodes || []).map(v => [v.season + ":" + v.number, v.runtime])),
                network: data.webChannel?.name || data.network?.name,
            };
            if (live()) writeCached(cacheKey, result);
            return result;
        }

        const runtime = v => model.runtimeText(model.runtimeMinutes(v.runtime) || extra.show?.minutes[v.season + ":" + v.episode]);

        function measure() {
            if (!visible()) return;
            heroHeight = $(".hero").offsetHeight;
            app.style.setProperty("--hero", heroHeight + "px");
            const selected = $('[aria-selected="true"]'), line = $(".underline");
            if (selected && line) {
                line.style.transform = "translateX(" + selected.offsetLeft + "px)";
                line.style.width = selected.offsetWidth + "px";
            }
            scroll();
        }

        function scroll() {
            const y = page.scrollTop, height = $("nav").offsetHeight;
            app.classList.toggle("scrolled", y > 15);
            app.classList.toggle("pinned", y >= heroHeight - height - 1);
            app.classList.toggle("folded", y > heroHeight - height * 1.7);
            app.style.setProperty("--a", Math.min(1, y / Math.max(180, heroHeight * .78)).toFixed(3));
        }

        const logo = () => img(m.logo, m.name, "title-logo") || "<span>" + esc(m.name) + "</span>";
        const resume = v => m.resume.kind === "resume" && (!v || v.id === m.resume.video?.id);
        const masked = v => hide && !m.epWatched(v) && !resume(v);
        const episodeTitle = v => v.title || v.name || "Episode " + v.episode;
        const remaining = () => model.leftText(m.resume.leftMs);
        const listed = () => m.inList || (!snap.lib && !!snap.meta.inLibrary);
        const playing = () => m.resume.video;
        const principal = () => (resume(playing()) ? "Resume" : "Play") + (playing() ? " " + code(playing()) : "");
        const imagePlay = '<span class="go">' + icon("play") + '</span>';

        function scores() {
            return Object.entries(m.ratings).map(([k, value]) => {
                if (!value || value === "–") return "";
                const badge = k === "rt" ? (parseFloat(value) >= 60 ? "rt_fresh" : "rt_rotten") : k;
                const mark = k === "mc" ? '<span class="mc">MC</span>' :
                    `<img src="${assets[badge]}" alt="${{ imdb: "IMDb", rt: "Rotten Tomatoes", tmdb: "TMDB" }[k]}">`;
                return '<span class="rate">' + mark + esc(value) + "</span>";
            }).join("");
        }

        function hero() {
            const person = m.people.filter(p => p.photo && !["Creator", "Director"].includes(p.role)).slice(0, 3);
            const cast = btn("cast", '<span class="stack">' + person.map(p => img(p.photo)).join("") + "</span>Cast & info" + icon("next"), "faces");
            const play = m.coming ? esc(m.coming) : icon("play") + esc(principal());
            const main = m.coming ? "primary coming" : "primary", off = m.coming ? 'aria-disabled="true"' : "";
            const controls = btn("play", play + (resume(playing()) ? '<span class="remain">' + remaining() + '</span>' : ""), main, "", off)
                + btn("stream", icon("streams") + "Streams" + icon("down"), "glass")
                + btn("trailer", icon("trailer") + "Trailer", "glass")
                + ib("save", listed() ? "tick" : "plus", listed() ? "Remove from My List" : "Add to My List", "circle", 'aria-pressed="' + listed() + '"')
                + ib("more", "more", "More actions", "circle");
            const facts = [m.year, m.length, m.genres.join(", ")].filter(Boolean).map(esc).join('<i class="dot"></i>');
            const marks = scores();
            $("nav").innerHTML = ib("back", "back", "Back") + btn("home", "VERA", "brand", "Vera home")
                + '<div class="navlinks">' + btn("home", "Home") + btn("discover", "Discover") + btn("library", "My List") + '</div>'
                + '<div class="miniResume">' + logo() + btn("mini", play, main, "", off) + '</div>'
                + '<div class="navright">' + btn("search", icon("search") + 'Search <kbd class="key">/</kbd>', "shortcut", "Search titles and episodes")
                + (settings.watchParty ? ib("party", "users", "Watch Party") : "")
                + btn("profile", esc(model.initials(viewer.name) || "V"), "who", viewer.name || "Profile") + "</div>";
            $(".hero").innerHTML = `<h1>${logo()}</h1><div class="facts">${facts}${m.cert ? '<span class="cert">' + esc(m.cert) + '</span>' : ""}</div>
                ${marks && settings.reviews ? btn("reviews", marks, "score", "Read reviews") : '<div class="score">' + marks + '</div>'}
                <p class="synopsis">${esc(m.summary)}</p><div class="line"><div class="heroBtns">${controls}</div>${cast}</div>`;
            const url = m.background || m.poster;
            if ($(".art").dataset.src !== url) {
                $(".art").dataset.src = url;
                $(".art").innerHTML = img(url, "", "backdrop");
            }
        }

        function episode(v) {
            const index = m.videosAll.indexOf(v);
            const done = m.epWatched(v), active = resume(v), blur = masked(v);
            const title = blur ? "Episode " + v.episode : (v.episode ? v.episode + ". " : "") + episodeTitle(v);
            const desc = blur ? "Details hidden to avoid spoilers." : v.overview || v.description || "";
            const progress = active ? m.resume.progress * 100 : !done && v.progress < 90 ? Number(v.progress) : 0;
            const time = active ? remaining() : v.upcoming ? date(v) : runtime(v);
            const still = (blur ? '<span class="veil">' + icon("hide") + '</span>' : img(v.thumbnail || m.background))
                + imagePlay + (done ? '<span class="seen">' + icon("tick") + '</span>' : "")
                + (time ? '<span class="len">' + esc(time) + '</span>' : "")
                + (progress > 0 ? '<i class="meter" style="--prog:' + Math.min(100, progress) + '%"></i>' : "");
            return `<article class="ep${blur ? " masked" : ""}${progress > 0 ? " ongoing" : ""}" data-ep="${index}">
                ${btn("playep:" + index, still, "still", (active ? "Resume " : "Play ") + code(v) + " · " + title + (done ? " · Watched" : ""))}
                <div><div class="name">${btn("details:" + index, esc(title), "epName")}${ib("options:" + index, "more", "Options for " + code(v))}</div>
                ${list ? '<div class="dim">' + esc(date(v)) + '</div>' : ""}<p class="desc">${esc(desc)}</p></div></article>`;
        }

        function crew() {
            const people = m.people.map((p, i) => btn("person:" + i,
                (img(p.photo) || '<span class="monogram">' + esc(model.initials(p.name)) + '</span>') +
                "<b>" + esc(p.name) + "</b><small>" + esc(p.role) + "</small>", "person")).join("");
            const facts = [[m.credit.label, m.credit.names.join(", ")], [m.brandHeading, m.brands.map(b => b.name).join(", ")],
                ["Language", extra.tmdb?.spoken_languages?.map(l => l.english_name).join(", ")], ["Genre", m.genres.join(", ")]];
            return '<div class="rail">' + people + '</div><div class="meta">' + facts.filter(([, b]) => b).map(([a, b]) =>
                "<div><small>" + esc(a) + "</small>" + esc(b) + "</div>").join("") + "</div>";
        }

        function trailers() {
            if (!m.videos.length) return option("trailer", "trailer", "Find a trailer");
            return '<div class="trailers">' + m.videos.map((v, i) =>
                '<article class="clip">' + btn("clip:" + i, img(model.ytThumb(v.key)) + imagePlay, "still", v.name) +
                "<h3>" + esc(v.name) + "</h3></article>").join("") + "</div>";
        }

        function covers(limit) {
            return '<div class="covers">' + m.like.slice(0, limit).map((v, i) =>
                btn("similar:" + i, img(v.poster, v.name) || esc(v.name), "cover", v.name)).join("") + "</div>";
        }

        function draw() {
            for (const b of root.querySelectorAll('[role="tab"]')) {
                const selected = b.id === "t" + tab;
                b.tabIndex = selected ? 0 : -1;
                b.setAttribute("aria-selected", selected);
            }
            panel.setAttribute("aria-labelledby", "t" + tab);
            $(".tools").innerHTML = tab === 0 ? btn("season", seasonName(season) + icon("down"), "soft") + '<span class="sep"></span>'
                + ib("hide", hide ? "hide" : "eye", hide ? "Reveal episode details" : "Hide spoilers", "tool", 'aria-pressed="' + hide + '"')
                + ib("list", list ? "grid" : "rows", list ? "Show episode grid" : "Show episode list", "tool") : "";
            if (tab === 0) {
                panel.innerHTML = '<div class="grid ' + (list ? "list" : "") + '">' + model.episodesOf(snap.meta, season).map(episode).join("") + "</div>"
                    + (m.like.length ? '<div class="moreSeason"><h2>More Like This</h2>' + btn("tab:2", "See all" + icon("next")) + "</div>" + covers(5) : "");
            } else if (tab === 1) panel.innerHTML = trailers();
            else if (tab === 2) panel.innerHTML = m.like.length ? covers() :
                '<div class="empty">' + (extra.more?.failed ? "Couldn’t load related titles." : extra.more && !extra.more.pending ? "No related titles available." : "Looking for related titles…") + btn("discover", "Discover") + "</div>";
            else panel.innerHTML = crew() + (m.series ? "" : '<div class="sectionTop"><h2>Trailers & Extras</h2>' + btn("tab:1", "All trailers" + icon("next")) + "</div>" + trailers());
            measure();
        }

        function desktopLike(mod, todayIso) {
            const base = Array.isArray(mod && mod.like) ? mod.like : [];
            const items = mod && mod.collection && Array.isArray(mod.collection.items) ? mod.collection.items : [];
            if (!items.length) return base;
            const now = new Date();
            const today = todayIso || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
            const curIdx = items.findIndex((it) => it && (it.current || it.id === mod.id));
            const anchor = curIdx >= 0 ? curIdx : items.length - 1;
            const seenCol = new Set([mod.id]);
            const colReleased = [];
            for (let i = 0; i < items.length; i++) {
                const it = items[i];
                if (!it || !it.id || it.current || seenCol.has(it.id)) continue;
                const rd = typeof it.releaseDate === "string" ? it.releaseDate.trim() : "";
                const yr = typeof it.year === "string" ? it.year.trim() : "";
                const released = /^\d{4}-\d{2}-\d{2}$/.test(rd)
                    ? rd <= today
                    : !it.upcoming && /^\d{4}$/.test(yr) && yr <= today.slice(0, 4);
                if (!released) continue;
                seenCol.add(it.id);
                colReleased.push({ it, idx: i });
            }
            if (!colReleased.length) return base;
            // Match engine MORE_SAME (4): lead with at most 4 chronologically nearest collection entries,
            // then similar titles, then remaining collection entries so large franchises never crowd out similar picks.
            const leadIdx = new Set(
                colReleased
                    .slice()
                    .sort((a, b) => Math.abs(a.idx - anchor) - Math.abs(b.idx - anchor) || a.idx - b.idx)
                    .slice(0, 4)
                    .map((e) => e.idx),
            );
            const lead = [];
            const tail = [];
            for (const e of colReleased) (leadIdx.has(e.idx) ? lead : tail).push(e.it);
            const seen = new Set([mod.id]);
            const out = [];
            const pushUnique = (list) => {
                for (const x of list) {
                    if (!x || !x.id || seen.has(x.id)) continue;
                    seen.add(x.id);
                    out.push(x);
                }
            };
            pushUnique(lead);
            pushUnique(base);
            pushUnique(tail);
            return out.slice(0, 20);
        }

        function render() {
            const restore = over.hidden && root.activeElement?.dataset.k;
            m = model.buildModel(snap, extra);
            m.like = desktopLike(m);
            if (extra.show) {
                if (extra.show.cast.length && !m.people.some(p => p.photo)) m.people = extra.show.cast;
                for (const [n, url] of extra.show.posters) if (url && !m.seasonPosters.get(n)) m.seasonPosters.set(n, url);
                if (extra.show.network && !m.brands.length) m.brands = [{ name: extra.show.network }];
            }
            if (extra.portraits) for (const p of m.people) p.photo ||= extra.portraits.get(p.name);
            if (!m.seasons.includes(0) && m.videosAll.some(v => v.season === 0)) m.seasons.push(0);
            if (!m.seasons.includes(season)) season = playing()?.season ?? m.seasons[0];
            hero();
            if (!host.isConnected) {
                $(".tabs").innerHTML = sections.map(n => btn("tab:" + n, label[n], "", "",
                    'id="t' + n + '" role="tab" aria-controls="title-body"')).join("") + '<i class="underline"></i>';
                panel.id = "title-body";
                if (!font) {
                    font = new FontFace("Anton", "url(data:font/ttf;base64," + assets.font + ")");
                    document.fonts.add(font);
                    font.load().catch(err => log("Desktop wordmark", err));
                }
                document.body.append(host);
                observer.observe($(".hero"));
                observer.observe($(".bar"));
                sync();
                if (!external()) app.focus({ preventScroll: true });
            }
            draw();
            focus(restore);
        }

        function dismiss() {
            if (over.hidden) return;
            sourceId = sourceReady = null;
            sourceRows = [];
            over.hidden = true;
            over.replaceChildren();
            view.inert = false;
            focus(origin);
        }

        function overlay(title, html, pop = false) {
            const trigger = root.activeElement;
            if (over.hidden) origin = trigger?.dataset.k || "play";
            view.inert = true;
            over.hidden = false;
            over.classList.toggle("floating", pop);
            over.innerHTML = `<section role="dialog" aria-modal="true" aria-label="${esc(title)}" class="${pop ? "pop" : "sheet"}">
                ${pop ? "" : '<div class="sheetTop"><h2>' + esc(title) + '</h2>' + ib("close", "close", "Close") + '</div>'}${html}</section>`;
            const box = over.firstChild;
            if (pop) {
                const r = trigger.getBoundingClientRect(), b = app.getBoundingClientRect();
                box.style.left = Math.min(b.width - box.offsetWidth - 10, Math.max(10, r.left - b.left)) + "px";
                box.style.top = Math.max(8, Math.min(b.height - box.offsetHeight - 8,
                    r.bottom + box.offsetHeight + 8 < b.bottom ? r.bottom - b.top + 6 : r.top - b.top - box.offsetHeight - 6)) + "px";
            }
            (box.querySelector("input") || box.querySelector("button"))?.focus({ preventScroll: true });
        }

        function episodesMenu() {
            overlay("Seasons", m.seasons.map(n => {
                const count = model.episodesOf(snap.meta, n).length;
                return btn("pick:" + n, img(m.seasonPosters.get(n) || m.poster) + "<span>" + seasonName(n) +
                    "<small>" + count + (count === 1 ? " episode" : " episodes") + "</small></span>" + (n === season ? icon("tick") : ""), "option");
            }).join(""), true);
        }

        function search() {
            overlay("Search", '<label class="find">' + icon("search") +
                '<input type="search" placeholder="Title or episode" aria-label="Title or episode"></label><div class="results"></div>');
            const field = $(".find input");
            field.oninput = () => {
                const q = field.value.trim().toLowerCase();
                const matches = m.videosAll.filter(v => {
                    const name = masked(v) ? "" : episodeTitle(v);
                    return (name + " " + code(v) + " S" + v.season + "E" + v.episode).toLowerCase().includes(q);
                }).slice(0, 30);
                $(".results").innerHTML = option("global", "search", q ? "Search Vera for “" + field.value.trim() + "”" : "Search all titles")
                    + (m.series && q && !matches.length ? "<p>No matching episodes in this series.</p>" : "")
                    + matches.map(v => option("goto:" + m.videosAll.indexOf(v), "next",
                        masked(v) ? "Episode " + v.episode : episodeTitle(v), m.name + " · " + code(v))).join("");
            };
            field.oninput();
            field.onkeydown = e => {
                if (e.key === "Enter") $(".results button").click();
                if (e.key === "ArrowDown") { e.preventDefault(); $(".results button").focus(); }
            };
        }

        function episodeOptions(v, n) {
            return option("mark:" + n, "watched", m.epWatched(v) ? "Mark unwatched" : "Mark watched")
                + (downloads.api ? option("download:" + n, "download", "Download episode") : "");
        }

        function episodeDetails(v, n, reveal = false) {
            overlay(code(v), masked(v) && !reveal
                ? "<p>Episode details are hidden.</p>" + option("reveal:" + n, "eye", "Reveal this episode") + option("playep:" + n, "play", "Play episode")
                : img(v.thumbnail || m.background, "", "heroImg") + "<h3>" + esc(episodeTitle(v)) + '</h3><div class="dim">'
                    + esc([date(v), runtime(v), resume(v) && remaining()].filter(Boolean).join(" · "))
                    + "</div><p>" + esc(v.overview || v.description) + '</p><div class="ctrl">'
                    + btn("playep:" + n, icon("play") + (resume(v) ? "Resume" : "Play"), "primary")
                    + btn("stream:" + n, icon("streams") + "Streams", "glass") + "</div><hr>" + episodeOptions(v, n));
        }

        // A series mark belongs to the title. It does not rewrite individual episode ticks.
        const watched = () => m.series
            ? veraWatch.of({ ...snap.lib, _id: id, type }).watched
            : m.watched;

        function more() {
            overlay("More actions",
                option("watched", "watched", (watched() ? "Mark unwatched" : "Mark watched") + (m.series ? " · whole series" : ""))
                + (downloads.api ? option("download", "download", "Download" + (m.series ? " " + code(playing()) : "")) : "")
                + (settings.reviews ? option("reviews", "rows", "Reviews") : "")
                + option("native", "next", "All title options", "Open the original page"), true);
        }

        function goTab(n) {
            const pinned = app.classList.contains("pinned");
            dismiss();
            tab = n;
            draw();
            page.scrollTop = pinned ? heroHeight - $("nav").offsetHeight : Math.min(page.scrollTop, heroHeight);
            focus("tab:" + n);
        }

        function available(row) {
            if (!row?.isConnected || !row.getClientRects().length || row.hasAttribute("data-vera-wrong-stream")) return false;
            // (P0-A #13, #14: only a row streamRows checked and allowed for this viewer, external rows included)
            if (!row.hasAttribute("data-vera-checked") || (row._veraChecked && !row._veraChecked(row))) return false;
            const url = row.getAttribute("href") || row.querySelector("a[href]")?.getAttribute("href");
            if (!url?.includes("#/player/")) return true;
            try {
                const parts = url.split("#/player/")[1].split("?")[0].split("/");
                return decodeURIComponent(parts[4]) === id && decodeURIComponent(parts[5]) === sourceId;
            } catch { return false; }
        }

        // Choosing an episode changes the current title in place. Quick Play then
        // pushes the player, so returning from playback keeps one title entry.
        function selectVideo(path) {
            if (!live() || location.hash === "#" + path) return;
            // Without fromVideos the hosted router synthesizes a second entry for the season.
            const state = history.state;
            // Only a replaced entry shares the episode list. Stremio copies usr
            // when it pushes an episode of its own, so keep this marker outside usr.
            const next = type === "series" ? { ...state, veraTitle: key, usr: { ...state?.usr, fromVideos: true } } : state;
            history.replaceState(next, "", "#" + path);
            window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
        }

        function select(v, play) {
            const videoId = m.series ? v?.id : m.raw.meta.behaviorHints?.defaultVideoId || id;
            if (!videoId) return toast("Choose an episode first.");
            const path = "/detail/" + [type, id, videoId].map(encodeURIComponent).join("/");
            dismiss();
            const auto = play && quickPlay.on;
            if (auto) {
                quickPlay.intent = { at: Date.now(), idx: quickPlay.veraIdx(), hash: "#" + path };
                quickPlay.veraCover(true);
            }
            selectVideo(path);
            if (auto) quickPlay.ensure();
            // The native picker owns filtering, ranking, and playback. Keep it reachable on a miss.
            sourceId = videoId;
            sourceReady = null;
            confirmSource(videoId);
            overlay("Streams", "<h3>" + esc(m.name + (v ? " · " + code(v) : "")) + '</h3><div class="sources"></div><hr>'
                + option("native", "streams", "All streams and filters"));
            refreshSources();
        }

        // Wait for the model to catch up with a changed episode. During navigation
        // Stremio may still have the previous episode's stream anchors in the DOM.
        async function confirmSource(videoId) {
            const deadline = Date.now() + 15000;
            while (live() && sourceId === videoId) {
                if (Date.now() >= deadline) {
                    sourceReady = false;
                    refreshSources();
                    return;
                }
                const state = await core().getState("meta_details").catch(err => log("Stream selection", err));
                if (!live() || sourceId !== videoId) return;
                if (state?.selected?.metaPath?.id === id && state.selected.streamPath?.id === videoId) {
                    sourceReady = videoId;
                    requestAnimationFrame(refreshSources);
                    return;
                }
                await new Promise(resolve => setTimeout(resolve, 250));
            }
        }

        function refreshSources() {
            if (!live() || !sourceId) return;
            if (quickPlay.videoOf(location.hash)?.videoId !== sourceId) return dismiss();
            const target = $(".sources");
            if (!target) return;
            if (sourceReady !== sourceId) {
                target.textContent = sourceReady === false ? "Couldn’t load this selection. Try All streams and filters." : "Looking for streams…";
                return;
            }
            const rows = dpage.streamItems().filter(available);
            // (one that plays: it's out, whatever its dates say, so Play is back. A row can turn into one while it stays in place)
            if (rows.length && extra.streamState !== "hasUsable" && classifyStreamState(rows.map(row => streamTools.data(row) || {})) === "hasUsable") {
                extra.streamState = "hasUsable";
                render();
            }
            if (rows.length && rows.length === sourceRows.length && rows.every((row, i) => row === sourceRows[i])) return;
            const restore = root.activeElement?.dataset.k;
            sourceRows = rows;
            const html = rows.map((row, i) => {
                const name = row.querySelector(dpage.NAME)?.textContent?.trim();
                const text = row.querySelector(dpage.DESC)?.textContent?.trim().split("\n")[0];
                return option("source:" + i, "play", name || "Stream " + (i + 1), text, row.hasAttribute("data-dx-best"));
            }).join("") || "<p>No verified streams yet.</p>";
            if (target.innerHTML !== html) target.innerHTML = html;
            if (restore?.startsWith("source:")) focus(restore);
        }

        async function video(i) {
            const key = m.videos[i]?.key || await trailer.idFor({ type, id }, extra.info);
            if (!live()) return;
            if (!key) return toast("No trailer available.");
            theatre.open({ id: key, start: 0, title: m.name, logo: m.logo, onFail: () => toast("This video can’t play here.") });
        }

        async function change(k, v) {
            if (k === "save") {
                const add = !listed();
                const result = await veraSearch.list({ id, type, name: m.name, poster: m.poster || null, posterShape: "poster" }, add, viewer.id);
                if (result?.ok === false) throw Error("Profile changed");
                if (live()) toast(add ? "Added to My List" : "Removed from My List");
            } else {
                const action = k === "mark" ? { action: "MarkVideoAsWatched", args: [v, !m.epWatched(v)] }
                    : { action: "MarkAsWatched", args: !watched() };
                await core().dispatch({ action: "MetaDetails", args: action }, "meta_details");
            }
            if (live()) await read();
        }

        async function activate(button) {
            if (!live()) return;
            button.focus({ preventScroll: true });
            const [k, n] = button.dataset.k.split(":");
            const v = n == null ? playing() : m.videosAll[Number(n)];
            switch (k) {
                case "back": return history.state?.idx ? history.back() : navigate("/");
                case "close": return dismiss();
                case "home": return navigate("/");
                case "discover": return navigate("/discover");
                case "library": return navigate("/library");
                case "profile": return whoIsWatching.open();
                case "search": return search();
                case "global": {
                    const query = $(".find input").value.trim();
                    return navigate("/search" + (query ? "?search=" + encodeURIComponent(query) : ""));
                }
                case "party": return watchParty.openPanel();
                case "reviews": dismiss(); return reviews.open({ type, id, key: type + ":" + id });
                case "more": return more();
                case "cast": return overlay("Cast & info", crew() + "<p>" + esc(m.summary) + "</p>");
                case "person": {
                    const p = m.people[n];
                    return overlay(p.name, img(p.photo, p.name, "portrait") + "<h3>" + esc(p.role) + "</h3><p>" + esc(m.name) + "</p>" + option("cast", "back", "All cast"));
                }
                case "native":
                case "return":
                    dismiss();
                    if (k === "return" && downloads.picking) {
                        downloads.picking = null;
                        scheduleSync();
                    }
                    native = k === "native";
                    sync();
                    if (native) back.firstChild.focus();
                    else { measure(); focus("play"); }
                    return;
                case "tab": return goTab(+n);
                case "season": return episodesMenu();
                case "pick":
                    dismiss();
                    season = +n;
                    draw();
                    page.scrollTop = Math.min(page.scrollTop, heroHeight - $("nav").offsetHeight);
                    return focus("season");
                case "list":
                case "hide":
                    if (k === "list") list = !list;
                    else hide = !hide;
                    store.set(prefsKey, { list, hide });
                    draw();
                    return focus(k);
                case "goto":
                    season = v.season;
                    goTab(0);
                    focus("details:" + n);
                    root.activeElement?.scrollIntoView({ block: "nearest" });
                    return episodeDetails(v, n);
                case "options":
                    return overlay("Episode options", "<p>" + esc(code(v)) + "</p>" +
                        option("playep:" + n, "play", resume(v) ? "Resume" : "Play episode") +
                        option("stream:" + n, "streams", "Choose stream") + episodeOptions(v, n), true);
                case "details":
                case "reveal": return episodeDetails(v, n, k === "reveal");
                case "clip":
                case "trailer": return video(+n || 0);
                case "similar": {
                    const item = m.like[n];
                    if (restrict.verdict(item.type, item.id) !== true) return toast("This title is unavailable.");
                    return navigate("/detail/" + encodeURIComponent(item.type) + "/" + encodeURIComponent(item.id));
                }
                case "save":
                case "watched":
                case "mark": dismiss(); return change(k, v);
                case "download":
                    dismiss();
                    return downloads.download(type, id, [v?.id || id], m.name, code(v), selectVideo);
                case "play":
                case "mini":
                    if (m.coming) return toast("Not out yet. Anything found already is under Streams.");
                    return select(v, true);
                case "playep":
                case "stream": return select(v, k !== "stream");
                case "source": {
                    const row = sourceRows[n];
                    if (!available(row) || quickPlay.videoOf(location.hash)?.videoId !== sourceId) return refreshSources();
                    row.click();
                    return;
                }
            }
        }

        // The stream panel assumes the previous entry is the episode list. Our
        // episode list shares this entry. Leave the main window Back button alone.
        function streamBack(e) {
            if (!native || !m.series || history.state?.veraTitle !== key || !live()) return;
            if (!e.target.closest?.('section[class*="streams-"] [class*="back-button-"]')) return;
            if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            e.stopImmediatePropagation();
            back.firstChild.click();
        }

        function keydown(e) {
            if (!visible() || external() || e.ctrlKey || e.metaKey || e.altKey) return;
            const k = e.key, current = root.activeElement;
            if (k === "Escape") {
                e.preventDefault();
                e.stopImmediatePropagation();
                if (!over.hidden) dismiss();
                else if (history.state?.idx) history.back();
                else navigate("/");
                return;
            }
            if (k === "Tab" || (!over.hidden && over.classList.contains("floating") && ["ArrowUp", "ArrowDown"].includes(k))) {
                const box = over.hidden ? view : over;
                const nodes = [...box.querySelectorAll('button:not([disabled]):not([tabindex="-1"]), input')].filter(el => el.getClientRects().length);
                const i = nodes.indexOf(current), delta = e.shiftKey || k === "ArrowUp" ? -1 : 1;
                e.preventDefault();
                e.stopImmediatePropagation();
                nodes[(i + nodes.length + delta) % nodes.length]?.focus();
                return;
            }
            if (!over.hidden) return;
            if (k === "/") {
                e.preventDefault();
                e.stopImmediatePropagation();
                search();
                return;
            }
            if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"].includes(k)) return;
            if (current?.matches('[role="tab"]') && k !== "ArrowDown" && k !== "ArrowUp") {
                e.preventDefault();
                e.stopImmediatePropagation();
                const i = sections.indexOf(tab);
                goTab(k === "Home" ? sections[0] : k === "End" ? sections.at(-1)
                    : sections[(i + (k === "ArrowRight" ? 1 : -1) + sections.length) % sections.length]);
            }
            const card = current?.closest(".ep");
            if (!card) return;
            const cards = [...root.querySelectorAll(".ep")];
            const width = list ? 1 : getComputedStyle($(".grid")).gridTemplateColumns.split(" ").length;
            const delta = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: -width, ArrowDown: width };
            const next = k === "Home" ? cards[0] : k === "End" ? cards.at(-1) : cards[cards.indexOf(card) + delta[k]];
            e.preventDefault();
            e.stopImmediatePropagation();
            if (next) {
                next.querySelector("." + current.classList[0]).focus({ preventScroll: true });
                next.scrollIntoView({ block: "nearest" });
            }
        }

        // Global shortcuts see the shadow host as the focused element, even while typing.
        for (const event of ["keydown", "keypress", "keyup"]) {
            root.addEventListener(event, e => {
                if (e.target.matches("input")) e.stopPropagation();
            });
        }
        root.addEventListener("click", e => {
            if (e.target === over) return dismiss();
            const button = e.target.closest("[data-k]");
            if (button) activate(button).catch(err => {
                log("Desktop title action failed", err);
                if (live()) toast("Couldn’t complete that action. Try again.");
            });
        });
        root.addEventListener("contextmenu", e => {
            const card = e.target.closest(".ep");
            if (!card) return;
            e.preventDefault();
            card.querySelector(".icon").click();
        });
        root.addEventListener("load", e => {
            // Lift very dark transparent wordmarks against the left scrim.
            const image = e.target;
            if (!image.matches?.("h1 .title-logo") || !image.naturalWidth) return;
            const canvas = document.createElement("canvas");
            canvas.width = 64;
            canvas.height = 32;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(image, 0, 0, 64, 32);
            let pixels;
            try { pixels = ctx.getImageData(0, 0, 64, 32).data; }
            catch { return; } // A cross-origin image may be display-only.
            let sum = 0, count = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i + 3] < 128) continue;
                sum += Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
                count++;
            }
            app.classList.toggle("light-logo", count > 0 && sum < 155 * count);
        }, true);
        root.addEventListener("error", e => {
            if (!e.target.matches("img")) return;
            if (e.target.matches(".title-logo, .cover img")) {
                const text = document.createElement("span");
                text.textContent = e.target.alt;
                e.target.replaceWith(text);
            } else e.target.remove();
        }, true);
        page.addEventListener("scroll", scroll, { passive: true });
        window.addEventListener("click", streamBack, { capture: true, signal });
        window.addEventListener("keydown", streamBack, { capture: true, signal });
        window.addEventListener("keydown", keydown, { capture: true, signal });
        window.addEventListener("resize", measure, { signal });
        window.addEventListener("popstate", ensure, { signal });
        window.addEventListener("hashchange", ensure, { signal });
        return { key, read, sync, dispose };
    }
    return { ensure, destroy };
}
