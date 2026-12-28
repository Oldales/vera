import test from "node:test";
import assert from "node:assert/strict";
import { loadFribbAnimeMap } from "../sources/anime.mjs";
import { RETRY_WAITS_MS, downloadSource } from "../sources/download.mjs";

const URL_ = "https://example.test/list.json";

/** Answers with each reply in turn (an Error is thrown), and notes every wait instead of waiting. */
function site(...replies) {
  const waits = [];
  let calls = 0;
  return {
    waits,
    calls: () => calls,
    opts: {
      label: "List",
      sleepFn: async (ms) => { waits.push(ms); },
      fetchFn: async () => {
        const r = replies[Math.min(calls++, replies.length - 1)];
        if (r instanceof Error) throw r;
        return r();
      },
    },
  };
}
const status = (code, headers) => () => new Response("x", { status: code, headers });
const json = (value) => () => new Response(JSON.stringify(value), { status: 200 });

test("the anime list still loads after the 503 that stopped the 2026-12-27 rebuild", async () => {
  const s = site(status(503), json([{ anilist_id: 1, type: "TV", imdb_id: ["tt0213338"], themoviedb_id: { tv: 30991 } }]));
  const map = await loadFribbAnimeMap(URL_, s.opts);
  assert.equal(map.byAnilistId.size, 1);
  assert.deepEqual(s.waits, [RETRY_WAITS_MS[0]]);
});

test("a network error, a 429 and a body cut short are tried again too", async () => {
  const s = site(new TypeError("fetch failed"), status(429), () => new Response("[1, 2", { status: 200 }), json([1, 2]));
  assert.deepEqual(await downloadSource(URL_, { ...s.opts, read: (res) => res.json() }), [1, 2]);
  assert.equal(s.calls(), 4);
});

test("a site that stays down fails the build with its error, after every try", async () => {
  const s = site(status(503));
  await assert.rejects(downloadSource(URL_, s.opts), /List fetch failed \(503\)/);
  assert.deepEqual(s.waits, [...RETRY_WAITS_MS]);
  assert.equal(s.calls(), RETRY_WAITS_MS.length + 1);
});

test("a network error that stays says which file it was", async () => {
  await assert.rejects(downloadSource(URL_, site(new TypeError("socket closed")).opts), /List fetch failed \(socket closed\)/);
});

test("a file that's gone fails at once", async () => {
  const s = site(status(404));
  await assert.rejects(downloadSource(URL_, s.opts), /\(404\)/);
  assert.equal(s.calls(), 1);
});

test("Retry-After makes a wait longer, up to two minutes, never shorter", async () => {
  const s = site(status(503, { "retry-after": "30" }), status(503, { "retry-after": "1" }), status(503, { "retry-after": "9999" }), json(1));
  await downloadSource(URL_, s.opts);
  assert.deepEqual(s.waits, [30000, 15000, 120000]);
});
