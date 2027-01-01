import * as rules from "../../core/title-metadata.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { readBuiltPlugin } from "../repo.mjs";

const title = readFileSync(new URL("../../desktop/title.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

// Run the page's own handlers with just their surrounding dependencies.
function handler(name, context) {
    const start = title.search(new RegExp("^        (?:async )?function " + name + "\\(", "m"));
    const end = title.indexOf("\n        }", start);
    assert.ok(start >= 0 && end > start, name);
    return runInNewContext("(" + title.slice(start, end + 10) + ")", context);
}

test("desktop title search keeps global shortcuts out of shadow inputs", () => {
    const method = readBuiltPlugin().match(/typing\(e\) \{[^}]+\}/)[0];
    const typing = runInNewContext("({" + method + "}).typing");
    const host = { tagName: "DIV" };
    assert.equal(typing({ target: host, composedPath: () => [{ tagName: "INPUT" }, host] }), true);
    assert.equal(typing({ target: { tagName: "TEXTAREA" } }), true);
    assert.equal(typing({ target: host }), false);
});

test("the stream panel Back arrow returns to episodes without intercepting window Back", () => {
    let clicks = 0;
    const history = { state: { usr: { fromVideos: true } } };
    const streamBack = handler("streamBack", {
        history, key: "series",
        native: true, m: { series: true }, live: () => true,
        back: { firstChild: { click: () => clicks++ } },
    });
    const event = { type: "click", target: { closest: () => null }, preventDefault() {}, stopImmediatePropagation() {} };
    streamBack(event);
    assert.equal(clicks, 0);
    event.target.closest = () => true;
    streamBack(event);
    assert.equal(clicks, 0, "A native episode has its own history entry");
    history.state.veraTitle = "series";
    streamBack(event);
    streamBack({ ...event, type: "keydown", key: "Tab" });
    assert.equal(clicks, 1);
    streamBack({ ...event, type: "keydown", key: "Enter" });
    assert.equal(clicks, 2);
});

test("download picker belongs to one title and episode", () => {
    for (const [id, videoId, picked] of [["A", "a1", true], ["B", "a1", false], ["A", "a2", false]]) {
        const downloads = { picking: "a1" }, app = {}, back = {};
        const sync = handler("sync", {
            m: {}, id: "A", dpage: { root: () => null }, detailsRoot: null,
            quickPlay: { videoOf: () => ({ id, videoId }) }, location: {}, downloads,
            native: false, sourceId: null, app, back,
        });
        sync();
        assert.equal(downloads.picking, picked ? "a1" : null);
        assert.equal(app.hidden, picked);
        assert.equal(back.hidden, !picked);
    }
});

test("trailers appear before the genre lookup finishes and survive a catalog failure", async () => {
    const videos = [{ key: "trailer", name: "Trailer" }];
    const extra = {};
    let rendered, failure;
    const related = handler("related", {
        m: { imdbId: "tt4574334" }, type: "series", apiKey: () => true, live: () => true,
        veraSearch: { more: async () => ({ videos, like: [] }) }, extra,
        render: () => { rendered = extra.more; },
        fromGenre: async () => {
            assert.equal(rendered.videos, videos);
            assert.equal(rendered.pending, true);
            throw Error("Catalog offline");
        },
        log: (_, error) => { failure = error; },
    });
    const result = await related();
    assert.equal(failure.message, "Catalog offline");
    assert.equal(result.videos, videos);
    assert.equal(result.failed, true);
    assert.equal(result.like.length, 0);
});

test("REV 184: desktop enrich uses veraCatalog.fetchTitleIntel to skip TMDB /find, falls back on 404 only, and works keyless", async () => {
    const runEnrich = async ({ tmdbKey, catTmdbId, catMedia = null, getFailStatus = 0, reviewsOn = true }) => {
        const extra = {};
        const calls = [];
        const enrich = handler("enrich", {
            type: "movie", id: "tt0468569", m: { imdbId: "tt0468569", people: [] }, extra,
            settings: { reviews: reviewsOn },
            apiKey: (k) => (k === "tmdbKey" ? tmdbKey : ""),
            live: () => true,
            render: () => {},
            log: () => {},
            getInfo: async () => ({ name: "The Dark Knight" }),
            reviews: { load: async () => ({ scores: [] }) },
            wikipediaPhoto: async () => null,
            related: async () => ({ like: [], videos: [] }),
            model: { isTt: (v) => /^tt\d+$/.test(String(v || "")) },
            veraCatalog: {
                fetchTitleIntel: async (media, tt) => {
                    calls.push(`cat:${media}:${tt}`);
                    return { id: tt, media: catMedia || media, tmdbId: catTmdbId, cert: "PG-13", scores: { tmdb: { r: 8.5, v: 30000 }, rt: { critic: 94 }, mc: 84 } };
                },
            },
            veraSearch: {
                tmdbFind: async (tt) => {
                    calls.push(`find:${tt}`);
                    return { movie_results: [{ id: 155 }] };
                },
                get: async (path) => {
                    calls.push(`get:${path}`);
                    if (path === "movie/999999" && getFailStatus) throw new Error(`TMDB request failed (${getFailStatus})`);
                    return { id: 155, vote_average: 8.6, vote_count: 30000 };
                },
            },
            Promise, setTimeout, clearTimeout, Map, Number, String,
        });
        enrich();
        await new Promise((r) => setTimeout(r, 30));
        return { extra, calls };
    };

    const direct = await runEnrich({ tmdbKey: "k", catTmdbId: 155 });
    assert.ok(direct.calls.includes("cat:movie:tt0468569"));
    assert.ok(direct.calls.includes("get:movie/155"));
    assert.equal(direct.calls.some((c) => c.startsWith("find:")), false, "skipped TMDB /find on catalog hit");
    assert.equal(direct.extra.tmdb.id, 155);
    assert.equal(direct.extra.catalog.cert, "PG-13");

    const stale = await runEnrich({ tmdbKey: "k", catTmdbId: 999999, getFailStatus: 404 });
    assert.ok(stale.calls.includes("get:movie/999999"));
    assert.ok(stale.calls.includes("find:tt0468569"), "404 on stale catalog tmdbId falls back to /find");
    assert.ok(stale.calls.includes("get:movie/155"));
    assert.equal(stale.extra.tmdb.id, 155);

    const outage = await runEnrich({ tmdbKey: "k", catTmdbId: 999999, getFailStatus: 503 });
    assert.equal(outage.calls.some((c) => c.startsWith("find:")), false, "503 does not waste a /find call");
    assert.equal(outage.extra.tmdb, undefined);

    const keyless = await runEnrich({ tmdbKey: "", catTmdbId: 155, reviewsOn: false });
    assert.ok(keyless.calls.includes("cat:movie:tt0468569"));
    assert.equal(keyless.extra.catalog.cert, "PG-13");
    assert.equal(keyless.extra.reviewsOff, true);
    assert.equal(keyless.extra.tmdb, undefined);

    const wrongMedia = await runEnrich({ tmdbKey: "k", catTmdbId: 777, catMedia: "tv" });
    assert.equal(wrongMedia.extra.catalog, undefined, "mismatched catalog media is ignored");
    assert.equal(wrongMedia.calls.includes("get:movie/777"), false, "mismatched catalog media never fetches wrong TMDB ID");
    assert.ok(wrongMedia.calls.includes("find:tt0468569"), "mismatched catalog media falls back to TMDB /find");
    assert.equal(wrongMedia.extra.tmdb.id, 155);
});

test("REV 187: desktop keyless fromGenre fallback keeps up to 20 items from a 30-item buffer", async () => {
    const items = Array.from({ length: 35 }, (_, i) => ({
        id: `tt${8000 + i}`,
        type: "movie",
        name: `Genre ${i}`,
        poster: `https://img.test/g${i}.jpg`,
    }));
    const blocked = new Set(["tt8000", "tt8001", "tt8002", "tt8003", "tt8004"]);
    const fromGenre = handler("fromGenre", {
        type: "movie",
        id: "tt1",
        m: { genres: ["Sci-Fi"] },
        viewer: { id: "v1" },
        live: () => true,
        veraSearch: {
            config: async () => ({ catalogs: [{ key: "cin|movie|top", official: true, acceptsGenre: true, genres: ["Sci-Fi"] }] }),
            catalogPage: async () => ({ items }),
        },
        api: {
            phone: {
                veraKeep: async (list) => list.filter((x) => !blocked.has(x.id)),
            },
        },
    });
    const out = await fromGenre();
    assert.equal(out.length, 20);
    assert.equal(out[0].id, "tt8005");
    assert.equal(out[19].id, "tt8024");
});

test("desktop title keeps released non-current collection sequels in More Like This while excluding upcoming and current", () => {
    const desktopLike = handler("desktopLike", {});
    const out = desktopLike({
        id: "tt1160419",
        collection: {
            name: "Dune Collection",
            items: [
                { id: "tt1160419", type: "movie", name: "Dune", year: "2021", releaseDate: "2021-09-15", current: true, upcoming: false },
                { id: "tt15239678", type: "movie", name: "Dune: Part Two", year: "2024", releaseDate: "2024-02-27", current: false, upcoming: false },
                { id: "tt29268110", type: "movie", name: "Dune: Part Three", year: "2099", releaseDate: "2099-12-18", current: false, upcoming: true },
            ],
        },
        like: [
            { id: "tt0816692", type: "movie", name: "Interstellar", year: "2014" },
            { id: "tt15239678", type: "movie", name: "Dune: Part Two", year: "2024" },
        ],
    }, "2026-12-13");
    assert.deepEqual(Array.from(out, (x) => x.id), ["tt15239678", "tt0816692"]);
});

test("desktop title caps leading collection items at 4 so a 24-item franchise keeps 16 similar titles and backfills tail when similar is short", () => {
    const desktopLike = handler("desktopLike", {});
    const items = Array.from({ length: 24 }, (_, i) => ({
        id: `tt100${String(i).padStart(2, "0")}`,
        type: "movie",
        name: `Bond ${i + 1}`,
        year: String(1962 + i),
        releaseDate: `${1962 + i}-10-05`,
        current: i === 10,
        upcoming: false,
    }));
    const similar = Array.from({ length: 20 }, (_, i) => ({
        id: `tt200${String(i).padStart(2, "0")}`,
        type: "movie",
        name: `Spy ${i + 1}`,
        year: "2020",
    }));
    const full = Array.from(desktopLike({ id: "tt10010", collection: { name: "Bond", items }, like: similar }, "2026-12-13"), (x) => x.id);
    assert.equal(full.length, 20);
    assert.deepEqual(full.slice(0, 4), ["tt10008", "tt10009", "tt10011", "tt10012"]);
    assert.deepEqual(full.slice(4), similar.slice(0, 16).map((x) => x.id));

    const shortSim = Array.from(desktopLike({ id: "tt10010", collection: { name: "Bond", items }, like: similar.slice(0, 2) }, "2026-12-13"), (x) => x.id);
    assert.equal(shortSim.length, 20);
    assert.deepEqual(shortSim.slice(0, 6), ["tt10008", "tt10009", "tt10011", "tt10012", "tt20000", "tt20001"]);
    assert.equal(shortSim[6], "tt10000");
});

test("desktop related() works keyless when veraCatalog.fetchFranchise is present and paints collection-only responses before fromGenre settles", async () => {
    const col = {
        name: "Dune Collection",
        items: [
            { id: "tt1160419", type: "movie", name: "Dune", year: "2021", releaseDate: "2021-09-15", current: true, upcoming: false },
            { id: "tt15239678", type: "movie", name: "Dune: Part Two", year: "2024", releaseDate: "2024-02-27", current: false, upcoming: false },
        ],
    };
    const extra = {};
    let rendered = null;
    const related = handler("related", {
        m: { imdbId: "tt1160419" },
        type: "movie",
        apiKey: () => "",
        veraCatalog: { fetchFranchise: async () => null },
        live: () => true,
        veraSearch: { more: async () => ({ tmdb: false, collection: col, like: [], videos: [] }) },
        extra,
        render: () => { rendered = extra.more; },
        fromGenre: async () => {
            assert.equal(rendered.collection, col, "collection painted immediately while genre backfill runs");
            assert.equal(rendered.pending, true);
            return [{ id: "tt0816692", type: "movie", name: "Interstellar", year: "2014" }];
        },
        log: () => {},
    });
    const out = await related();
    assert.equal(out.collection, col);
    assert.equal(out.like.length, 1);
    assert.equal(out.like[0].id, "tt0816692");
});

test("desktop: Play on a title that isn't out says so and starts nothing, its streams still open", async () => {
    const said = [], picked = [];
    const context = (m) => ({
        live: () => true, playing: () => null, m, toast: (t) => said.push(t), select: (v, play) => picked.push(play), dismiss() {},
    });
    const press = (m, k) => handler("activate", context(m))({ dataset: { k }, focus() {} });
    await press({ coming: "Coming Mar 5", videosAll: [] }, "play");
    await press({ coming: "Coming Mar 5", videosAll: [] }, "mini");
    assert.equal(said.length, 2);
    assert.deepEqual(picked, []);
    await press({ coming: "Coming Mar 5", videosAll: [] }, "stream");
    await press({ coming: "", videosAll: [] }, "play");
    assert.deepEqual(picked, [false, true]);
});

test("desktop: a stream that plays gives a title its Play back, one filmed in a cinema doesn't", () => {
    const { classifyStreamState } = rules;
    let drawn = 0;
    const extra = {}, sources = { innerHTML: "", textContent: "" };
    const list = (source) => {
        const row = { source, querySelector: () => null, hasAttribute: () => false };
        handler("refreshSources", {
            live: () => true, sourceId: "tt1", sourceReady: "tt1", sourceRows: [row], quickPlay: { videoOf: () => ({ videoId: "tt1" }) },
            location: { hash: "" }, $: () => sources, dpage: { streamItems: () => [row] }, available: () => true, root: {}, extra,
            streamTools: { data: (el) => ({ source: el.source }) }, classifyStreamState, render: () => drawn++, option: () => "row", focus() {},
        })();
    };
    list("CAM");
    assert.equal(extra.streamState, undefined);
    list("WEB");
    assert.equal(extra.streamState, "hasUsable");
    list("WEB");
    assert.equal(drawn, 1);
});
