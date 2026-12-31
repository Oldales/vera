// The lists behind a tap on the Stats page (vera/stats/lists.js): a decade's best films, and a genre in Browse.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createStatsLists } from "../../stats/lists.js";

const GENRES = { 28: "Action", 878: "Science Fiction", 10751: "Family", 10765: "Sci-Fi & Fantasy", 10759: "Action & Adventure" };
const row = (n, more = {}) => ({ _imdbId: `tt${String(n).padStart(8, "9")}`, title: `Film ${n}`, release_date: "1994-05-01", ...more });

function lists({ pages = [], key = "key", kids = false } = {}) {
  const asked = [];
  const host = {
    log() {}, tmdbKey: () => key, genreNames: () => GENRES, search: () => ({ viewerKidsAge: () => (kids ? 7 : null), isKidsViewer: () => kids }),
    catalog: () => ({ async browsePage(state, page, options) { asked.push([state.decades, page, options.isKids, options.kidsAge]); const one = pages[page - 1]; if (one instanceof Error) throw one; return one ?? null; } }),
  };
  return { ...createStatsLists(host, {}), asked };
}
const ids = (answer) => answer.items.map((one) => one.id);

describe("a decade's films", () => {
  test("best first, without the ones that were seen, each once", async () => {
    const it = lists({ pages: [{ rows: [row(1), row(2, { adult: true }), row(3), row(3), { title: "No id" }, row(4, { release_date: "" })], more: false }] });
    assert.deepEqual((await it.decadeTitles(1990, new Set([row(1)._imdbId]))).items, [
      { id: row(2)._imdbId, type: "movie", name: "Film 2", year: 1994, adult: true }, { id: row(3)._imdbId, type: "movie", name: "Film 3", year: 1994 }, { id: row(4)._imdbId, type: "movie", name: "Film 4" },
    ]);
    assert.deepEqual(it.asked, [[[1990], 1, false, null]]);
  });

  test("goes on until there are 40, three pages at most", async () => {
    const page = (from) => ({ rows: Array.from({ length: 30 }, (_, i) => row(from + i)), more: true });
    const it = lists({ pages: [page(0), page(30), page(60), page(90)] });
    assert.deepEqual([(await it.decadeTitles("1990", new Set())).items.length, it.asked.length], [40, 2]);
    const watched = new Set(Array.from({ length: 85 }, (_, i) => row(i)._imdbId));
    assert.deepEqual([(await it.decadeTitles(1990, watched)).items.length, it.asked.length], [5, 5]);
  });

  test("the catalog fails: null, or what came before", async () => {
    assert.equal(await lists({ pages: [] }).decadeTitles(1990, new Set()), null);
    assert.equal(await lists({ pages: [new Error("x")] }).decadeTitles(1990, new Set()), null);
    assert.deepEqual(ids(await lists({ pages: [{ rows: [row(1)], more: true }, new Error("x")] }).decadeTitles(1990, new Set())), [row(1)._imdbId]);
    for (const bad of [1994, "films", null, NaN]) assert.equal(await lists().decadeTitles(bad, new Set()), null, String(bad));
  });

  test("a Kids viewer's catalog", async () => {
    const it = lists({ kids: true, pages: [{ rows: [], more: false }] });
    assert.deepEqual([await it.decadeTitles(1990, new Set()), it.asked], [{ items: [] }, [[[1990], 1, true, 7]]]);
  });
});

test("a genre as Browse knows it", () => {
  const it = lists();
  assert.deepEqual(["Action", "sci-fi", "Science Fiction", "Sci-Fi & Fantasy", "Action & Adventure", "Film-Noir", "", null].map((name) => it.genreLink(name)), [
    { type: "all", genre: "28" }, { type: "all", genre: "878" }, { type: "all", genre: "878" }, { type: "series", genre: "10765" }, { type: "series", genre: "10759" }, null, null, null,
  ]);
  assert.deepEqual(lists({ key: "" }).genreLink("Film-Noir"), { type: "all", genre: "Film-Noir" }, "without a TMDB key Browse has the addons' own names");
});
