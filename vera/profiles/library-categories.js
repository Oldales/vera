  // ---------------------------------------------------------------------------
  // Vera (main quest Phase 4): a viewer's own Library categories, in their order. One synced key a viewer
  // (libraryCategories:<viewer>, merged like homeLayout: syncMerge.categories), never inside homeLayout: older apps, Share
  // your setup and the party stats save homeLayout as a fresh { order, hidden, names }, which would drop them.
  // A title can be in more than one category; titles in none show under "Default" on the phone.
  // ---------------------------------------------------------------------------
  const libraryCategories = {
    MAX: 40, // categories a viewer
    NAME: 40, // characters a name
    IDS: 2000, // titles a category (the whole key stays under the sync service's 100 KB a value)
    key: (viewer) => `libraryCategories:${viewer}`,
    // Only well-formed entries are kept: an id, a trimmed name, unique title ids; the first of two same ids wins
    clean(list) {
      const out = [];
      const seen = new Set();
      for (const c of Array.isArray(list) ? list : []) {
        if (out.length >= this.MAX) break;
        if (!c || typeof c !== "object") continue;
        const id = typeof c.id === "string" && /^[\w-]{1,40}$/.test(c.id) ? c.id : "";
        const name = typeof c.name === "string" ? c.name.replace(/\s+/g, " ").trim().slice(0, this.NAME) : "";
        if (!id || !name || seen.has(id)) continue;
        seen.add(id);
        const ids = [...new Set((Array.isArray(c.ids) ? c.ids : []).filter((x) => typeof x === "string" && x && x.length <= 120))].slice(0, this.IDS);
        out.push({ id, name, ids });
      }
      return out;
    },
    list(viewer = viewers.current().id) {
      const stored = store.get(this.key(viewer), null);
      return this.clean(stored && stored.list);
    },
    save(list, viewer = viewers.current().id) {
      const clean = this.clean(list);
      store.set(this.key(viewer), clean.length ? { list: clean } : null);
      return clean;
    },
  };
