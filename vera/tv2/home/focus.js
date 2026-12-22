// Vera TV2 Home — where the selection goes when Home opens, or when the selected title is gone.
// `returnSpot`, `goToSpot` and `standIn` mirror `back`, `step` and `moveUp` in vera/proofs/TvHomeFocusSpec.lean.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;
  const parts = (VERA_TV2._parts = VERA_TV2._parts || {});

  const RETRY_MS = 120;
  const WAIT_MS = 2000;    // how long a row or the billboard may still be loading
  const GIVE_UP_MS = 5000; // the next pass over Home starts again

  // spot: { viewer, row, index, link } or { viewer, hero: true }; rows: [{ id, links }]
  // → { row, index }, or { hero: true } (with `missing` when the row isn't on Home)
  function returnSpot(spot, rows, viewer) {
    if (!spot || spot.hero || spot.viewer !== viewer) return { hero: true };
    const row = rows.find((r) => r.id === spot.row);
    if (!row || !row.links.length) return { hero: true, missing: true };
    const same = spot.link ? row.links.indexOf(spot.link) : -1;
    return { row: row.id, index: same >= 0 ? same : Math.min(spot.index, row.links.length - 1) };
  }
  parts.homeReturnSpot = returnSpot;

  parts.createHomeFocus = function createHomeFocus(ctx) {
    let spot = null;
    let timer = null;
    let since = 0;
    let standIn = false; // the first title is selected only because there was no billboard yet

    const rowId = (row) => (row && row.dataset && row.dataset.veraTv2Row) || "";

    function linkOf(item) {
      if (!item) return "";
      const a = item.matches && item.matches("a[href]") ? item : item.querySelector("a[href]");
      return (a && a.getAttribute("href")) || (item.dataset && item.dataset.href) || "";
    }

    // Called for every selection on Home, so the last one is there to return to
    function note(target) {
      const viewer = ctx.currentViewerSig();
      const hero = ctx.heroElement();
      if (hero && hero.contains(target)) {
        spot = { viewer, hero: true };
        return;
      }
      const item = ctx.itemOfFocus(target);
      const row = item && ctx.getHomeRows().find((r) => r.contains(item));
      if (!row || !rowId(row)) return;
      const index = ctx.trackItems(ctx.trackOf(row)).indexOf(item);
      if (index >= 0) spot = { viewer, row: rowId(row), index, link: linkOf(item) };
    }

    function isLost() {
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement || !active.isConnected) return true;
      const content = ctx.boardContent();
      if (content && (active === content || active.contains(content))) return true;
      if (typeof active.getClientRects === "function" && !active.getClientRects().length) return true;
      return typeof getComputedStyle === "function" && getComputedStyle(active).visibility === "hidden";
    }

    // False: nothing to select yet. While Home is loading it waits, also when a key is pressed, so the spot is kept.
    // `byKey`: a key asked for it, so the selection stays there
    function goToSpot(byKey = false) {
      const rows = ctx.getHomeRows();
      const known = rows.map((row) => ({ id: rowId(row), links: ctx.trackItems(ctx.trackOf(row)).map(linkOf) }));
      const to = returnSpot(spot, known, ctx.currentViewerSig());
      const loading = Date.now() - since < WAIT_MS;
      if (to.missing && loading) return false;
      if (!to.hero) {
        const row = rows[known.findIndex((r) => r.id === to.row)];
        const target = ctx.focusTargetOf(ctx.trackItems(ctx.trackOf(row))[to.index]);
        ctx.focusHomeItem(target, true);
        return document.activeElement === target;
      }
      const btn = ctx.activeHeroButton(spot && spot.hero ? ctx.getLastHeroBtnKind() : "primary");
      if (btn) {
        ctx.focusBillboardButton(btn, true);
        return document.activeElement === btn;
      }
      if (loading || !rows.length) return false;
      const first = ctx.focusTargetOf(ctx.trackItems(ctx.trackOf(rows[0]))[0]);
      ctx.focusHomeItem(first, true);
      if (document.activeElement !== first) return false;
      standIn = !byKey;
      return true;
    }

    function stop() {
      clearTimeout(timer);
      timer = null;
      since = 0;
    }

    function settle() {
      clearTimeout(timer);
      timer = null;
      if (!VERA_TV2.on() || !ctx.routeIsBoard() || ctx.hasBlockingOverlay()) { stop(); return; }
      const btn = standIn && ctx.activeHeroButton("primary");
      if (btn) {
        standIn = false;
        ctx.focusBillboardButton(btn, true);
      }
      if (!isLost()) { stop(); return; }
      if (!since) since = Date.now();
      // While OK is still down from the last screen, its repeats would press whatever is selected here
      if (!VERA_TV2.isOkDown() && goToSpot()) { stop(); return; }
      if (Date.now() - since < GIVE_UP_MS) timer = setTimeout(settle, RETRY_MS);
      else stop();
    }

    return {
      note,
      goToSpot,
      settle,
      stop,
      pressed() { standIn = false; }, // a key or Back: the selection stays where the person has it
      forget() { spot = null; standIn = false; stop(); },
    };
  };
})();
}
