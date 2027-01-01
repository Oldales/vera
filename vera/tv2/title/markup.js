// Vera TV2 Title — Pure HTML section builders, row layout descriptors, and modal row helpers.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;
  const parts = (VERA_TV2._parts = VERA_TV2._parts || {});

  const TOP_ACTS = ["play", "mylist", "streams", "watched", "trailer", "more"];
  const SECTION_ORDER = ["top", "seasons", "eps", "brands", "cast", "vids", "col", "mlt"];

  parts.createTitleMarkup = function createTitleMarkup(ctx) {
    const {
      T, esc, cssUrl, viewer, runtimeText, leftText, initials, ytThumb, isTt,
      episodesOf, isOut, resumeLabel, collectionSubtitle, localTodayIso, episodeProgress,
    } = ctx;

    const ICON = {
      play: T.icons.play, plus: T.icons.plus, check: T.icons.check, eye: T.icons.eye, more: T.icons.more,
      streams: T.icons.streams, trailer: T.icons.film, share: T.icons.share, info: T.icons.info,
    };
    const art = (src, cls, extra = "") => (src ? `<img class="${cls}" src="${esc(src)}" alt="" loading="lazy" decoding="async" onerror="this.remove()"${extra}>` : "");

    function topButtons(m) {
      return [
        { act: "mylist", icon: m.inList ? ICON.check : ICON.plus, label: m.inList ? "In My List" : "My List" },
        { act: "streams", icon: ICON.streams, label: "Streams" },
        { act: "watched", icon: m.watched ? ICON.eye : ICON.check, label: m.watched ? "Mark as not watched" : "Mark watched" },
        { act: "trailer", icon: ICON.trailer, label: "Trailer" },
        { act: "more", icon: ICON.more, label: "More" },
      ];
    }

    function sectionTop(m) {
      const r = resumeLabel(m.resume);
      const facts = [m.year, m.length, m.genres.join(", ")].filter(Boolean);
      const rb = (cls, lab, v) => `<span><i class="${cls}">${lab}</i>${esc(v)}</span>`;
      return `<section class="vt-head" data-sec="top">
        <div class="vt-logo">${m.logo ? `<img class="vt-logo-img" src="${esc(m.logo)}" alt="${esc(m.name)}" decoding="async" onerror="this.parentNode.classList.add('nologo');this.remove()">` : ""}<h1 class="vt-name">${esc(m.name)}</h1></div>
        <div class="vt-facts">${facts.map((f) => `<span>${esc(f)}</span>`).join('<i class="dot"></i>')}${m.cert ? `<span class="cert">${esc(m.cert)}</span>` : ""}${m.releaseBadge ? `<span class="vt-rel vt-rel-${esc(m.releaseBadge.tone)}">${esc(m.releaseBadge.label)}</span>` : ""}</div>
        <div class="vt-ratings">${rb("ib", "IMDb", m.ratings.imdb)}${rb("rt", "RT", m.ratings.rt)}${rb("mc", "MC", m.ratings.mc)}${rb("tm", "TMDB", m.ratings.tmdb)}</div>
        ${m.summary ? `<p class="vt-desc">${esc(m.summary)}</p>` : ""}
        ${m.credit.names.length ? `<div class="vt-credit">${esc(m.credit.label)} <b>${esc(m.credit.names.join(", "))}</b></div>` : ""}
        <div class="vt-actions">
          ${m.coming ? `<div class="vt-f vt-play vt-soon" tabindex="-1" role="button" aria-disabled="true" data-k="top:0" data-act="play"><span>${esc(m.coming)}</span></div>`
    : `<div class="vt-f vt-play" tabindex="-1" role="button" data-k="top:0" data-act="play">${ICON.play}<span>${esc(r.text)}</span>${r.sub ? `<span class="sm">· ${esc(r.sub)}</span>` : ""}</div>`}
          ${topButtons(m).map((b, i) => `<div class="vt-f vt-rnd" tabindex="-1" role="button" data-k="top:${i + 1}" data-act="${b.act}"><span class="c">${b.icon}</span><span class="l">${esc(b.label)}</span></div>`).join("")}
        </div>
      </section>`;
    }

    function sectionSeasons(m, ui) {
      if (!m.series || !m.seasons.length) return "";
      const n = m.seasons.length;
      return `<section class="vt-sec" data-sec="seasons"><div class="vt-sech"><h2>${n} ${n === 1 ? "Season" : "Seasons"}</h2><span>OK on a season shows its episodes</span></div>
        <div class="vt-track">${m.seasons.map((s, i) => `<div class="vt-f vt-season${s === ui.season ? " sel" : ""}" tabindex="-1" data-k="seasons:${i}" data-season="${s}">
          ${art(m.seasonPosters.get(s) || m.poster, "pp")}<span class="art-name">${esc(m.name)}</span><div class="sn">${s > 0 ? `Season ${s}` : "Specials"}</div></div>`).join("")}</div></section>`;
    }

    function episodeCard(m, v, i) {
      const w = m.epWatched(v);
      const r = m.resume;
      const saved = r.kind === "resume" && r.video && r.video.id === v.id;
      const p = episodeProgress(w, saved, r, v);
      const title = v.title || v.name || `Episode ${v.episode || i + 1}`;
      const bits = [v.season > 0 ? `Season ${v.season}` : "Specials", m.runtimeMin ? runtimeText(m.runtimeMin) : "", saved ? leftText(r.leftMs) : "", !isOut(v) && v.released ? `Out ${String(v.released).slice(0, 10)}` : ""].filter(Boolean);
      const bg = cssUrl(m.background);
      return `<div class="vt-f vt-ep${w ? " watched" : ""}" tabindex="-1" data-k="eps:${i}" data-video="${esc(v.id)}">
        <div class="im" style="--episode-bg:${bg ? `url('${esc(bg)}')` : "none"}">${art(v.thumbnail, "th")}<span class="placeholder">Episode ${esc(v.episode || i + 1)}</span><span class="en">E${esc(v.episode || i + 1)}</span>${w ? `<span class="tk">${ICON.check}</span>` : ""}${p > 0 ? `<div class="pr"><i style="width:${Math.round(p * 1000) / 10}%"></i></div>` : ""}</div>
        <div class="t">${esc(v.episode || i + 1)}. ${esc(title)}</div><div class="m">${esc(bits.join(" · "))}</div>${v.overview || v.description ? `<div class="d">${esc(v.overview || v.description)}</div>` : ""}</div>`;
    }

    function sectionEpisodes(m, ui) {
      if (!m.series || ui.season == null) return "";
      const eps = episodesOf(m.raw.meta, ui.season);
      if (!eps.length) return "";
      return `<section class="vt-sec" data-sec="eps"><div class="vt-sech"><h2>${ui.season > 0 ? `Season ${ui.season}` : "Specials"}</h2><span>${eps.length} ${eps.length === 1 ? "episode" : "episodes"}</span></div>
        <div class="vt-track">${eps.map((v, i) => episodeCard(m, v, i)).join("")}</div></section>`;
    }

    function sectionBrands(m) {
      if (!m.brands.length) return "";
      const head = m.brandHeading || (m.series ? (m.brands.length > 1 ? "Networks" : "Network") : "Production");
      return `<section class="vt-sec" data-sec="brands"><div class="vt-sech"><h2>${esc(head)}</h2></div><div class="vt-track">${m.brands.map((b, i) =>
        `<div class="vt-f vt-brand" tabindex="-1" data-k="brands:${i}">${art(b.logo, "bl")}<span>${esc(b.name)}</span></div>`).join("")}</div></section>`;
    }

    function sectionCast(m) {
      if (!m.people.length) return "";
      return `<section class="vt-sec" data-sec="cast"><div class="vt-sech"><h2>Cast &amp; Crew</h2></div><div class="vt-track">${m.people.map((p, i) =>
        `<div class="vt-f vt-cast" tabindex="-1" data-k="cast:${i}"><div class="ph">${p.photo ? art(p.photo, "") : ""}<span>${esc(initials(p.name))}</span></div><div class="n">${esc(p.name)}</div><div class="c">${esc(p.role)}</div></div>`).join("")}</div></section>`;
    }

    function sectionVideos(m) {
      if (!m.videos.length) return "";
      return `<section class="vt-sec" data-sec="vids"><div class="vt-sech"><h2>Trailers &amp; Extras</h2></div><div class="vt-track">${m.videos.map((v, i) =>
        `<div class="vt-f vt-vid" tabindex="-1" data-k="vids:${i}"><div class="im">${art(ytThumb(v.key), "")}<span class="pcx">${ICON.play}</span></div><div class="t">${esc(v.name)}</div><div class="m">${esc(v.type || "Video")} · YouTube</div></div>`).join("")}</div></section>`;
    }

    function sectionCollection(m) {
      if (!m.collection || !m.collection.items || m.collection.items.length < 2) return "";
      const todayIso = localTodayIso();
      return `<section class="vt-sec" data-sec="col"><div class="vt-sech"><h2>${esc(m.collection.name)}</h2></div><div class="vt-track">${m.collection.items.map((x, i) => {
        const sub = collectionSubtitle(x, todayIso);
        const imgHtml = x.poster
          ? `<img class="pp" src="${esc(x.poster)}" alt="" loading="lazy" decoding="async" onerror="this.parentNode.classList.add('no-art');this.remove()">`
          : "";
        return `<div class="vt-f vt-col${x.current ? " cur" : ""}" tabindex="-1" data-k="col:${i}"${x.current ? ' aria-current="true"' : ""}>
          <div class="im${x.poster ? "" : " no-art"}">${imgHtml}<span class="art-name">${esc(x.name)}</span></div>
          <div class="t">${esc(x.name)}</div>${sub.text ? `<div class="m${sub.upcoming ? " up" : ""}">${esc(sub.text)}</div>` : ""}</div>`;
      }).join("")}</div></section>`;
    }

    function sectionLike(m) {
      if (!m.like.length) return "";
      return `<section class="vt-sec" data-sec="mlt"><div class="vt-sech"><h2>More Like This</h2></div><div class="vt-track">${m.like.map((x, i) => {
        const bg = isTt(x.id) ? `https://images.metahub.space/background/medium/${x.id}/img` : "";
        const lg = isTt(x.id) ? `https://images.metahub.space/logo/medium/${x.id}/img` : "";
        return `<div class="vt-f vt-poster" tabindex="-1" data-k="mlt:${i}">${art(x.poster, "pp")}${art(bg, "pb")}${art(lg, "lg")}<span class="nm">${esc(x.name)}${x.year ? ` <small>${esc(x.year)}</small>` : ""}</span></div>`;
      }).join("")}</div></section>`;
    }

    function sections(m, ui) {
      if (!m) return { top: `<section class="vt-head vt-wait" data-sec="top"><div class="vt-loading">${ui && ui.blocked ? "This title isn't available on this profile." : ui && ui.failed ? "This title couldn't be loaded." : "Loading…"}</div></section>` };
      const out = {
        top: sectionTop(m), seasons: sectionSeasons(m, ui), eps: sectionEpisodes(m, ui),
        brands: sectionBrands(m), cast: sectionCast(m), vids: sectionVideos(m), col: sectionCollection(m), mlt: sectionLike(m),
      };
      for (const k of Object.keys(out)) if (!out[k]) delete out[k];
      return out;
    }

    function backdrop(m) {
      return `<div class="vt-bg" data-sec="bg"><div class="vt-tint"></div>${m && m.background ? `<img class="vt-bd" src="${esc(m.background)}" alt="" decoding="async" onerror="this.remove()">` : ""}<div class="vt-fade"></div></div>`;
    }

    function navBar() {
      const v = viewer();
      const rawColor = (typeof veraColour === "function" && v ? veraColour(v) : (v && v.color)) || "#e50914";
      const color = /^#[0-9a-f]{3,8}$/i.test(String(rawColor).trim()) ? String(rawColor).trim() : "#e50914";
      const init = esc(((v && v.name) || "V").trim().charAt(0).toUpperCase() || "V");
      const avUrl = typeof veraImage === "function" && v ? veraImage(v) : "";
      const avImg = avUrl ? `<img src="${esc(avUrl)}" alt="" decoding="async" referrerpolicy="no-referrer" onerror="this.remove()">` : "";
      const peopleIcon = (typeof ICONS !== "undefined" && ICONS && ICONS.people) || (T.icons && T.icons.people) || "";
      return `<nav class="vt-nav" aria-label="Primary">
        <span class="vt-wm" aria-hidden="true">VERA</span>
        <div class="vt-tabs">
          <button class="vt-tab" type="button" data-nav="home">Home</button>
          <button class="vt-tab" type="button" data-nav="search">Search</button>
          <button class="vt-tab" type="button" data-nav="discover">Discover</button>
          <button class="vt-tab" type="button" data-nav="library">Library</button>
        </div>
        <div class="vt-nav-right">
          <button class="vt-nav-btn" type="button" data-nav="profiles" title="Who's watching" aria-label="Who's watching">${peopleIcon}</button>
          <button class="vt-nav-av" type="button" data-nav="avatar" title="${esc((v && v.name) || "Account")}" aria-label="Account menu" style="background:${esc(color)}">${avImg}<span>${init}</span></button>
        </div>
      </nav>`;
    }

    function html(m, ui) {
      const s = sections(m, ui);
      return `${backdrop(m)}${navBar()}<div class="vt-scroll"><div class="vt-inner">${SECTION_ORDER.filter((k) => s[k]).map((k) => s[k]).join("")}<div class="vt-spacer"></div></div></div>`;
    }

    function rowsOf(m, ui) {
      if (!m) return [{ id: "top", n: 1 }];
      const rows = [{ id: "top", n: TOP_ACTS.length }];
      if (m.series && m.seasons.length) rows.push({ id: "seasons", n: m.seasons.length });
      if (m.series && ui.season != null) {
        const n = episodesOf(m.raw.meta, ui.season).length;
        if (n) rows.push({ id: "eps", n });
      }
      if (m.brands.length) rows.push({ id: "brands", n: m.brands.length });
      if (m.people.length) rows.push({ id: "cast", n: m.people.length });
      if (m.videos.length) rows.push({ id: "vids", n: m.videos.length });
      if (m.collection && m.collection.items.length >= 2) rows.push({ id: "col", n: m.collection.items.length });
      if (m.like.length) rows.push({ id: "mlt", n: m.like.length });
      return rows;
    }

    const row = (act, label, value = "", attrs = "", icon = "") =>
      `<button class="vera-tv2-row" data-act="${act}" ${attrs}><span class="lf">${icon}<span>${label}</span></span>${value ? `<b>${esc(value)}</b>` : ""}</button>`;
    const btns = (list) => `<div class="vera-tv2-btns">${list.map(([label, act, auto]) => `<button class="vera-tv2-btn" data-act="${act}"${auto ? " data-autofocus" : ""}>${esc(label)}</button>`).join("")}</div>`;

    function moreItems(m) {
      const kidsOk = typeof restrict !== "undefined" && restrict && typeof restrict.isAllowed === "function";
      const allowed = kidsOk ? !!restrict.isAllowed(m.type, m.id) : false;
      return [
        ["reviews", "Reviews", ""],
        ["kids", "Allow for kids", allowed ? "On" : "Off"],
        ["credits", "Info &amp; Credits", ""],
        ["share", "Share", ""],
        ["hide", "Hide", ""],
      ];
    }

    function moreHtml(m) {
      return moreItems(m).map(([act, label, value]) => row(act, label, value)).join("");
    }

    function episodeHoldItems(m, v) {
      const w = m.epWatched(v);
      return [
        ["ep-watched", w ? "Mark as not watched" : "Mark as watched", w ? ICON.eye : ICON.check],
        ["ep-streams", "Streams", ICON.streams, "The Best match list for this episode"],
      ];
    }

    return {
      ICON,
      TOP_ACTS,
      SECTION_ORDER,
      sections,
      backdrop,
      html,
      rowsOf,
      row,
      btns,
      moreItems,
      moreHtml,
      episodeHoldItems,
    };
  };
})();
}
