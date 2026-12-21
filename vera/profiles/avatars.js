  // Vera: what a viewer can pick for their avatar: a colour, and a picture (or their initials)
  const VERA_COLOURS = ["#e5a93c", "#4b8fe6", "#32b874", "#df863a", "#9277f2", "#e36c94", "#d63d32", "#14b8a6", "#0ea5e9", "#84cc16", "#e5b567", "#64748b"];
  const VERA_PICTURES = ["🦊", "🐼", "🐯", "🦁", "🐸", "🐵", "🐶", "🐱", "🐻", "🐨", "🐰", "🐧", "🐙", "🦄", "🦉", "🐢", "👽", "🤖", "👻", "🎃", "🚀", "⚽", "🎮", "🎸", "🍕", "🌵", "🌙", "⭐", "🔥", "💎", "👑", "🎧"];
  // (the picked colour is "avatarColour": dx.bi's own "colour" is set on every viewer, so a device that
  // hadn't synced yet would put it back over the pick; see VERA_LOOK, defined just before syncMerge)
  const veraHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c));
  // a character's picture: only TVmaze's and AniList's image hosts (it comes back through the sync)
  const veraImageOk = (u) => /^https:\/\/(static\.tvmaze\.com|s4\.anilist\.co)\/[A-Za-z0-9\-._~\/%]+$/.test(String(u)) ||
    /^https:\/\/api\.dicebear\.com\/9\.x\/(lorelei|notionists|open-peeps)\/png\?seed=[A-Za-z0-9]{1,24}&size=512&backgroundColor=[0-9a-f]{6}$/.test(String(u)) ||
    // (Stremio's own avatars, kept as a profile's picture in Vera when it isn't the main one: section 25)
    /^https:\/\/www\.stremio\.com\/images\/avatars\/avatar-([0-9]|1[01])\.png$/.test(String(u));
  // Vera: the illustrated set, and a viewer's photo (a JPEG data address in "avatarPhoto:<id>")
  const VERA_ILLUSTRATED = ["https://api.dicebear.com/9.x/lorelei/png?seed=Aria&size=512&backgroundColor=b6e3f4","https://api.dicebear.com/9.x/lorelei/png?seed=Bear&size=512&backgroundColor=c0aede","https://api.dicebear.com/9.x/lorelei/png?seed=Cleo&size=512&backgroundColor=d1d4f9","https://api.dicebear.com/9.x/lorelei/png?seed=Dax&size=512&backgroundColor=ffd5dc","https://api.dicebear.com/9.x/lorelei/png?seed=Echo&size=512&backgroundColor=ffdfbf","https://api.dicebear.com/9.x/lorelei/png?seed=Finn&size=512&backgroundColor=c1f4c5","https://api.dicebear.com/9.x/lorelei/png?seed=Gus&size=512&backgroundColor=b6e3f4","https://api.dicebear.com/9.x/lorelei/png?seed=Hana&size=512&backgroundColor=c0aede","https://api.dicebear.com/9.x/lorelei/png?seed=Iris&size=512&backgroundColor=d1d4f9","https://api.dicebear.com/9.x/lorelei/png?seed=Jade&size=512&backgroundColor=ffd5dc","https://api.dicebear.com/9.x/lorelei/png?seed=Kai&size=512&backgroundColor=ffdfbf","https://api.dicebear.com/9.x/lorelei/png?seed=Luna&size=512&backgroundColor=c1f4c5","https://api.dicebear.com/9.x/notionists/png?seed=Aria&size=512&backgroundColor=b6e3f4","https://api.dicebear.com/9.x/notionists/png?seed=Bear&size=512&backgroundColor=c0aede","https://api.dicebear.com/9.x/notionists/png?seed=Cleo&size=512&backgroundColor=d1d4f9","https://api.dicebear.com/9.x/notionists/png?seed=Dax&size=512&backgroundColor=ffd5dc","https://api.dicebear.com/9.x/notionists/png?seed=Echo&size=512&backgroundColor=ffdfbf","https://api.dicebear.com/9.x/notionists/png?seed=Finn&size=512&backgroundColor=c1f4c5","https://api.dicebear.com/9.x/notionists/png?seed=Gus&size=512&backgroundColor=b6e3f4","https://api.dicebear.com/9.x/notionists/png?seed=Hana&size=512&backgroundColor=c0aede","https://api.dicebear.com/9.x/notionists/png?seed=Iris&size=512&backgroundColor=d1d4f9","https://api.dicebear.com/9.x/notionists/png?seed=Jade&size=512&backgroundColor=ffd5dc","https://api.dicebear.com/9.x/notionists/png?seed=Kai&size=512&backgroundColor=ffdfbf","https://api.dicebear.com/9.x/notionists/png?seed=Luna&size=512&backgroundColor=c1f4c5","https://api.dicebear.com/9.x/open-peeps/png?seed=Aria&size=512&backgroundColor=b6e3f4","https://api.dicebear.com/9.x/open-peeps/png?seed=Bear&size=512&backgroundColor=c0aede","https://api.dicebear.com/9.x/open-peeps/png?seed=Cleo&size=512&backgroundColor=d1d4f9","https://api.dicebear.com/9.x/open-peeps/png?seed=Dax&size=512&backgroundColor=ffd5dc","https://api.dicebear.com/9.x/open-peeps/png?seed=Echo&size=512&backgroundColor=ffdfbf","https://api.dicebear.com/9.x/open-peeps/png?seed=Finn&size=512&backgroundColor=c1f4c5","https://api.dicebear.com/9.x/open-peeps/png?seed=Gus&size=512&backgroundColor=b6e3f4","https://api.dicebear.com/9.x/open-peeps/png?seed=Hana&size=512&backgroundColor=c0aede","https://api.dicebear.com/9.x/open-peeps/png?seed=Iris&size=512&backgroundColor=d1d4f9","https://api.dicebear.com/9.x/open-peeps/png?seed=Jade&size=512&backgroundColor=ffd5dc","https://api.dicebear.com/9.x/open-peeps/png?seed=Kai&size=512&backgroundColor=ffdfbf","https://api.dicebear.com/9.x/open-peeps/png?seed=Luna&size=512&backgroundColor=c1f4c5"];
  const veraPhotoOk = (d) => /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(String(d)) && String(d).length <= 70000;
  function veraColour(x) { return x && veraHex(x.avatarColour) ? x.avatarColour : x && veraHex(x.colour) ? x.colour : "#e5a93c"; }
  function veraPicture(x) { return x && VERA_PICTURES.includes(x.icon) ? x.icon : ""; }
  function veraImage(x) {
    if (!x) return "";
    if (/^photo:[0-9a-z]{4,16}$/.test(String(x.avatarImage))) { const d = store.get(`avatarPhoto:${x.id}`, ""); return veraPhotoOk(d) ? d : ""; }
    if (veraImageOk(x.avatarImage)) return x.avatarImage;
    return x.stremioId && !x.icon && !x.avatarColour ? veraStremio.avatarUrl(x.stremioAvatar) : ""; // Vera: section 23
  }
  // (a character's picture sits over the initials, which show if it can't load)
  function veraAvatar(x) {
    const img = veraImage(x);
    if (img) return `${esc(initials(x.name))}<img class="vera-avatar-img" src="${esc(img)}" alt="" referrerpolicy="no-referrer">`;
    const pic = veraPicture(x);
    return pic ? `<span class="vera-pic-big">${pic}</span>` : esc(initials(x.name));
  }
  // Characters for an avatar: the official pictures of a show's characters, looked up when a viewer
  // picks one (TVmaze for TV shows, AniList for anime), never kept in the app
  const veraCharacters = {
    cache: new Map(),
    async json(url, options) {
      const r = await fetch(url, { ...options, signal: AbortSignal.timeout(12000) });
      if (!r.ok) throw new Error(`${url.split("/")[2]} ${r.status}`);
      return r.json();
    },
    async anilist(query, variables) {
      const j = await this.json("https://graphql.anilist.co", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ query, variables }) });
      // (an answer with only errors is a failure, not "nothing found")
      if (!j || !j.data) throw new Error(`AniList: ${(j && j.errors && j.errors[0] && j.errors[0].message) || "no data"}`);
      return j.data;
    },
    // a viewer's shows: series and anime (films too: AniList has their characters) in that viewer's part
    // of the whole library, last watched first; more are found with Search
    shows(viewerId) {
      const when = (i) => Date.parse((i.state && i.state.lastWatched) || 0) || 0;
      // (Vera, REV 127: with Stremio's profiles, that profile's own library; a viewer not linked to one gets nothing)
      let uid;
      if (typeof veraStremio !== "undefined" && veraStremio.on()) {
        const who = viewers.list().list.find((v) => v && v.id === viewerId);
        if (!who || !who.stremioId) return [];
        uid = who.stremioId;
      }
      return [...viewerLibrary.raw(uid).values()]
        .filter((i) => !i.removed && !i.temp && (!viewerLibrary.on() || viewerLibrary.ownersOf(i._id).includes(viewerId)))
        .filter((i) => /^(kitsu|mal):\d+$/.test(i._id) || (/^tt\d+$/.test(i._id) && i.type === "series"))
        .sort((a, b) => when(b) - when(a))
        .slice(0, 24)
        .map((i) => ({ key: i._id, name: String(i.name || ""), poster: /^https:\/\//.test(i.poster || "") ? i.poster : "" }));
    },
    // throws when neither TVmaze nor AniList answered (not the same as nothing found)
    async search(q) {
      const [tvAsk, animeAsk] = await Promise.allSettled([
        this.json(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`),
        this.anilist("query($q:String){Page(perPage:6){media(search:$q,type:ANIME){id title{english romaji} coverImage{medium}}}}", { q }),
      ]);
      if (tvAsk.status === "rejected" && animeAsk.status === "rejected") throw tvAsk.reason;
      const tv = tvAsk.status === "fulfilled" ? tvAsk.value : [];
      const anime = (animeAsk.status === "fulfilled" && animeAsk.value) || {};
      const out = [];
      for (const r of (Array.isArray(tv) ? tv : []).slice(0, 6)) {
        if (r && r.show && r.show.id) out.push({ key: `tvmaze:${r.show.id}`, name: String(r.show.name || ""), poster: (r.show.image && r.show.image.medium) || "" });
      }
      for (const m of (anime.Page && anime.Page.media) || []) {
        out.push({ key: `anilist:${m.id}`, name: String((m.title && (m.title.english || m.title.romaji)) || ""), poster: (m.coverImage && m.coverImage.medium) || "" });
      }
      return out;
    },
    // [{ name, image }] for a show; throws when the lookup fails (said on the screen)
    async of(show) {
      if (this.cache.has(show.key)) return this.cache.get(show.key);
      const [kind, id] = show.key.split(":");
      let list = [];
      if (/^tt\d+$/.test(show.key)) {
        const arm = await this.json(`https://arm.haglund.dev/api/v2/imdb?id=${show.key}`).catch(() => null); // Vera
        const first = Array.isArray(arm) ? arm.find((e) => e && e["thetvdb-season"] === 1 && Number.isInteger(e.myanimelist)) || arm.find((e) => e && Number.isInteger(e.myanimelist)) : null;
        if (first) list = await this.fromAnilist("idMal", first.myanimelist).catch(() => []);
        if (!list.length) {
          const s = await this.json(`https://api.tvmaze.com/lookup/shows?imdb=${show.key}`).catch((e) => (/ 404$/.test(e.message) ? null : Promise.reject(e)));
          if (s && s.id) list = await this.tvmaze(s.id);
        }
      } else if (kind === "tvmaze") list = await this.tvmaze(id);
      else if (kind === "anilist") list = await this.fromAnilist("id", Number(id));
      else if (kind === "mal") list = await this.fromAnilist("idMal", Number(id));
      else if (kind === "kitsu") {
        const m = await this.json(`https://kitsu.app/api/edge/anime/${id}/mappings?filter%5BexternalSite%5D=myanimelist/anime`).catch(() => null);
        const mal = Number(m && m.data && m.data[0] && m.data[0].attributes && m.data[0].attributes.externalId);
        list = mal ? await this.fromAnilist("idMal", mal) : show.name ? await this.fromAnilist("search", show.name) : [];
      }
      this.cache.set(show.key, list);
      return list;
    },
    async tvmaze(id) {
      const cast = await this.json(`https://api.tvmaze.com/shows/${encodeURIComponent(id)}/cast`);
      const seen = new Set();
      return (Array.isArray(cast) ? cast : []).map((c) => c && c.character).filter((c) => c && c.image && veraImageOk(c.image.original || c.image.medium) && !seen.has(c.id) && seen.add(c.id))
        .map((c) => ({ name: String(c.name || ""), image: c.image.original || c.image.medium })); // Vera: full size
    },
    async fromAnilist(field, value) {
      const type = field === "search" ? "String" : "Int";
      // (AniList answers 404 for a show it doesn't have: no characters, not a failure)
      const d = await this.anilist(`query($v:${type}){Media(${field}:$v,type:ANIME){characters(sort:[ROLE,RELEVANCE,ID],perPage:30){nodes{name{full} image{large}}}}}`, { v: value })
        .catch((e) => (/ 404$/.test(e.message) ? {} : Promise.reject(e)));
      return ((d.Media && d.Media.characters && d.Media.characters.nodes) || [])
        .filter((n) => n && n.image && veraImageOk(n.image.large) && !/\/default\.[a-z]+$/.test(n.image.large))
        .map((n) => ({ name: String((n.name && n.name.full) || ""), image: n.image.large }));
    },
  };
  // the accent colour in use: the viewer's own, or Settings' one
  function veraAccentKey(key) { return key === "crimson" ? "red" : key; }
  function veraAccent() { const own = veraAccentKey(viewers.current().accent); return own && ACCENTS[own] ? own : veraAccentKey(settings.accent); }
  const VIEWER_COLOURS = ["#e5a93c", "#4b8fe6", "#32b874", "#df863a", "#9277f2", "#e36c94", "#d63d32", "#14b8a6"];
