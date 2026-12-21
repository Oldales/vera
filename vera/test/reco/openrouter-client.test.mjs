// The OpenRouter client (vera/ai/openrouter.js), imported directly with its seams faked: fetch, settings, storage
// and the clock. Covers keys, the per-lane scheduler, the 401/402 breakers and 429 cooldowns, retry/fallback in
// decide() and chat(), and the Settings status line.
import test from "node:test";
import assert from "node:assert/strict";
import { createOpenRouterClient } from "../../ai/openrouter.js";
import { createVeraAi } from "../../ai/index.js";

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    map: m,
  };
}

function reply(status, body) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const r = { ok: status >= 200 && status < 300, status, json: async () => JSON.parse(text), text: async () => text };
  r.clone = () => r;
  return r;
}

function harness({ key = "sk-or-test", model = "", replies = [], settings: extra = {} } = {}) {
  const clock = { t: 1_000_000, now() { return this.t; } };
  const settings = { veraOpenRouterKey: key, veraAiModel: model, ...extra };
  const calls = [];
  const queue = replies.slice();
  const fetch = async (url, init) => {
    calls.push({ url, init, body: init && init.body ? JSON.parse(init.body) : null });
    const next = queue.length ? queue.shift() : reply(500, {});
    return typeof next === "function" ? next(url, init) : next;
  };
  const storage = memStorage();
  let refreshes = 0;
  const client = createOpenRouterClient({
    fetch,
    nativeFetch: null,
    settings,
    storage,
    clock,
    refreshSettings: () => { refreshes++; },
  });
  return { client, clock, settings, calls, storage, refreshes: () => refreshes };
}

test("openrouter: key, model and cache tag come from the injected settings", () => {
  const h = harness({ key: "  sk-a  " });
  assert.equal(h.client.key(), "sk-a");
  assert.equal(h.client.enabled(), true);
  assert.equal(h.client.model(), h.client.DEFAULT_MODEL);
  const tagA = h.client.cacheTag();
  assert.match(tagA, /^ai:[0-9a-z]+:typesafe\/jev-1\.14$/);
  assert.ok(!tagA.includes("sk-a"), "the cache tag never carries the key itself");
  h.settings.veraOpenRouterKey = "sk-b";
  assert.notEqual(h.client.cacheTag(), tagA, "a new key gets a new cache tag");
  h.settings.veraAiModel = "perplexity/pplx-decider-v1.3:free";
  assert.ok(h.client.cacheTag().endsWith(":perplexity/pplx-decider-v1.3:free"));
  h.settings.veraOpenRouterKey = "";
  assert.equal(h.client.enabled(), false);
  assert.equal(h.client.cacheTag(), "");
  assert.equal(h.client.hashKey("x"), h.client.hashKey("x"));
  assert.notEqual(h.client.hashKey("x"), h.client.hashKey("y"));
  assert.equal(h.client.headers("sk-z").Authorization, "Bearer sk-z");
});

test("openrouter: enabled() needs a fetch transport", () => {
  const c = createOpenRouterClient({ settings: { veraOpenRouterKey: "k" }, nativeFetch: null, fetch: null, storage: memStorage() });
  assert.equal(c.hasFetch(), typeof fetch === "function");
});

test("openrouter: a lane runs at most its max at once, and priority work jumps the queue", async () => {
  const h = harness();
  const lane = h.client.lanes.decisionsFree; // max 1
  assert.equal(lane.max, 1);
  const order = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const first = h.client.schedule("decisionsFree", async () => { order.push("first"); await gate; return 1; });
  const bg = h.client.schedule("decisionsFree", async () => { order.push("background"); return 2; });
  const hi = h.client.schedule("decisionsFree", async () => { order.push("priority"); return 3; }, true);
  await Promise.resolve();
  assert.equal(lane.active, 1);
  assert.equal(lane.q.length, 2);
  release();
  assert.deepEqual(await Promise.all([first, bg, hi]), [1, 2, 3]);
  assert.deepEqual(order, ["first", "priority", "background"]);
  assert.equal(lane.active, 0);
  assert.equal(lane.q.length, 0);
});

test("openrouter: queued work whose deadline passes resolves a timeout without running", async () => {
  const h = harness();
  let release;
  const gate = new Promise((r) => { release = r; });
  const busy = h.client.schedule("decisionsFree", () => gate);
  let ran = false;
  // Already too late: deadline - now - 800 <= 0.
  const late = await h.client.schedule("decisionsFree", () => { ran = true; }, false, h.clock.t + 500);
  assert.deepEqual(late, { ok: false, reason: "timeout", queued: true });
  // Times out while waiting (about 40 ms of real time), with a custom answer.
  const waiting = h.client.schedule("decisionsFree", () => { ran = true; }, false, h.clock.t + 840, () => ({ gone: true }));
  assert.deepEqual(await waiting, { gone: true });
  assert.equal(h.client.lanes.decisionsFree.q.length, 0, "a timed-out entry leaves the queue");
  release();
  await busy;
  assert.equal(ran, false);
  // An unknown lane just runs.
  assert.equal(await h.client.schedule("nope", () => 7), 7);
});

test("openrouter: 401/402 trip a 6 h breaker per lane and key; 429 a 60 s cooldown", () => {
  const h = harness({ key: "k1" });
  const c = h.client;
  c.tripBreaker("decisions", 500);
  assert.equal(c.breakerFor("decisions"), null, "only 401/402 trip the breaker");
  c.tripBreaker("decisions", 402);
  assert.equal(c.breakerFor("decisions").reason, "no credits");
  assert.equal(c.breakerFor("vision"), null, "another lane is untouched");
  assert.equal(c.breakerFor("decisions", "k2"), null, "another key is untouched");
  c.tripBreaker("vision", 401);
  assert.equal(c.breakerFor("vision").reason, "invalid key");
  h.clock.t += c.BREAKER_TTL + 1;
  assert.equal(c.breakerFor("decisions"), null, "the breaker resets after 6 h");

  c.tripCooldown("decisions", 503);
  assert.equal(c.cooldownFor("decisions"), null, "only 429 cools down");
  c.tripCooldown("decisions", 429);
  assert.equal(c.cooldownFor("decisions").reason, "rate limited");
  assert.equal(c.breakerFor("decisions"), null, "a cooldown is not a breaker");
  h.clock.t += c.RATE_LIMIT_TTL + 1;
  assert.equal(c.cooldownFor("decisions"), null);
});

test("openrouter: the vision breaker is per model and pauses the poster check line", () => {
  const h = harness({ key: "k1", model: "vendor/a" });
  const c = h.client;
  c.tripVisionModelBreaker("vendor/a", 404);
  assert.equal(c.visionPaused(), true);
  assert.equal(c.visionPaused("k1", "vendor/b"), false);
  assert.match(c.statusLine(), /Poster check paused \(model lacks vision\)\./);
  h.settings.veraAiPosterCheck = false;
  assert.equal(c.statusLine(), "");
});

test("openrouter: decide() posts the decision, and a tripped breaker stops the next call before sending", async () => {
  const h = harness({ replies: [reply(200, { answers: { q1: "yes" } }), reply(402, {})] });
  const ok = await h.client.decide({ state: "s", questions: [{ id: "q1" }], deadline: h.clock.t + 20000 });
  assert.deepEqual(ok, { ok: true, answers: { q1: "yes" }, modelUsed: h.client.DEFAULT_MODEL });
  assert.equal(h.calls[0].url, "https://openrouter.ai/api/alpha/decisions");
  assert.equal(h.calls[0].init.headers.Authorization, "Bearer sk-or-test");
  assert.deepEqual(h.calls[0].body, { model: h.client.DEFAULT_MODEL, state: "s", questions: [{ id: "q1" }] });

  const paid = await h.client.decide({ state: "s", questions: [], deadline: h.clock.t + 20000 });
  assert.deepEqual(paid, { ok: false, status: 402, reason: "http 402" });
  const blocked = await h.client.decide({ state: "s", questions: [], deadline: h.clock.t + 20000 });
  assert.deepEqual(blocked, { ok: false, status: 402, reason: "no credits" });
  assert.equal(h.calls.length, 2, "nothing sent while the breaker is open");
});

test("openrouter: the free decider falls back to the flash model on 429, then cools the lane", async () => {
  const h = harness({ model: "perplexity/pplx-decider-v1.3:free", replies: [reply(429, {}), reply(200, { answers: { a: 1 } })] });
  const res = await h.client.decide({ state: "s", questions: [], deadline: h.clock.t + 20000 });
  assert.equal(res.ok, true);
  assert.equal(res.modelUsed, h.client.FREE_FALLBACK_MODEL);
  assert.deepEqual(h.calls.map((c) => c.body.model), ["perplexity/pplx-decider-v1.3:free", h.client.FREE_FALLBACK_MODEL]);
  assert.equal(h.client.cooldownFor("decisionsFree"), null, "a successful fallback leaves no cooldown");

  const h2 = harness({ model: "perplexity/pplx-decider-v1.3:free", replies: [reply(429, {}), reply(429, {})] });
  const res2 = await h2.client.decide({ state: "s", questions: [], deadline: h2.clock.t + 20000 });
  assert.deepEqual(res2, { ok: false, status: 429, reason: "http 429" });
  assert.equal(h2.client.cooldownFor("decisionsFree").reason, "rate limited");
  const cooled = await h2.client.decide({ state: "s", questions: [], deadline: h2.clock.t + 20000 });
  assert.equal(cooled.reason, "rate limited");
  assert.equal(h2.calls.length, 2);
});

test("openrouter: decide() sends nothing when the deadline is too close, the guard says no, or the reply is bad", async () => {
  const h = harness({ replies: [reply(200, { nope: 1 }), null] });
  assert.deepEqual(await h.client.decide({ state: "s", questions: [], deadline: h.clock.t + 500 }), { ok: false, reason: "timeout", queued: true });
  assert.deepEqual(await h.client.decide({ state: "s", questions: [], guard: () => false, deadline: h.clock.t + 20000 }), { ok: false, reason: "cancelled" });
  assert.equal(h.calls.length, 0);
  assert.deepEqual(await h.client.decide({ state: "s", questions: [], deadline: h.clock.t + 20000 }), { ok: false, reason: "invalid response" });
  assert.deepEqual(await h.client.decide({ state: "s", questions: [], deadline: h.clock.t + 20000 }), { ok: false, reason: "network/timeout" });
});

test("openrouter: chat() retries once without json/reasoning extras on 400, but not for a vision error", async () => {
  const h = harness({ replies: [reply(400, "response_format unsupported"), reply(200, { choices: [{ message: { content: "```json\n{\"a\":1}\n```" } }] })] });
  const res = await h.client.chat({ messages: [{ role: "user", content: "hi" }], deadline: h.clock.t + 14000 });
  assert.deepEqual(res.json, { a: 1 });
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.calls[0].body.response_format, { type: "json_object" });
  assert.deepEqual(h.calls[0].body.reasoning, { effort: "low" });
  assert.equal(h.calls[1].body.response_format, undefined);
  assert.equal(h.calls[1].body.reasoning, undefined);
  assert.equal(h.calls[0].url, "https://openrouter.ai/api/v1/chat/completions");

  const v = harness({ replies: [reply(400, "this model does not support image input")] });
  const vres = await v.client.chat({ messages: [], lane: "vision", deadline: v.clock.t + 14000 });
  assert.deepEqual(vres, { ok: false, status: 400, reason: "http 400" });
  assert.equal(v.calls.length, 1, "a vision refusal is not retried");
});

test("openrouter: chat() trips the lane breaker or cooldown and reads text replies", async () => {
  const h = harness({ replies: [reply(429, {}), reply(401, {})] });
  assert.equal((await h.client.chat({ messages: [], lane: "vision", deadline: h.clock.t + 14000 })).status, 429);
  assert.equal(h.client.cooldownFor("vision").status, 429);
  assert.equal((await h.client.chat({ messages: [], deadline: h.clock.t + 14000 })).status, 401);
  assert.equal(h.client.breakerFor("decisions").reason, "invalid key");

  const t = harness({ replies: [reply(200, { choices: [{ message: { content: [{ text: "plain " }, { text: "words" }] } }] }), reply(200, { choices: [{ message: { content: "not json" } }] })] });
  assert.deepEqual(await t.client.chat({ messages: [], jsonObject: false, reasoning: false, deadline: t.clock.t + 14000 }), { ok: true, raw: "plain words" });
  assert.equal(t.calls[0].body.response_format, undefined);
  assert.deepEqual(await t.client.chat({ messages: [], reasoning: false, deadline: t.clock.t + 14000 }), { ok: false, reason: "invalid json" });
});

test("openrouter: orPost prefers the app's own request when one is given", async () => {
  const seen = [];
  const c = createOpenRouterClient({
    settings: { veraOpenRouterKey: "k" },
    storage: memStorage(),
    fetch: () => { throw new Error("page fetch must not be used"); },
    nativeFetch: async (url, init, ms) => { seen.push({ url, init, ms }); return { status: 200, body: "{\"answers\":{\"x\":true}}" }; },
  });
  const r = await c.orPost("/api/alpha/decisions", { headers: c.headers("k"), body: "{}" }, 5000);
  assert.equal(r.ok, true);
  assert.deepEqual(await r.json(), { answers: { x: true } });
  assert.equal(seen[0].url, "https://openrouter.ai/api/alpha/decisions");
  assert.equal(seen[0].init.headers.Authorization, "Bearer k");
  assert.equal(seen[0].ms, 5000);
});

test("openrouter: saveStatus keeps slots apart and statusLine never echoes markup", () => {
  const h = harness();
  h.client.saveStatus({ ok: true, model: "vendor/<b>m</b>", scored: 12, pool: 40, ms: 2500 }, "forYou");
  h.client.saveStatus({ ok: false, reason: "http 500" }, "billboard");
  const stored = JSON.parse(h.storage.getItem("vera.aiStatus"));
  assert.equal(stored.slots.billboard.reason, "http 500");
  assert.equal(stored.scored, 12);
  const line = h.client.statusLine();
  assert.match(line, /^ Last run: .* · scored 12\/40 titles in 2\.5 s\.$/);
  assert.ok(!/[<>]/.test(line), line);
  assert.ok(h.refreshes() >= 1, "a For you status refreshes Settings at once");
  assert.equal(h.client.debug().length, 2);
});

test("openrouter: readStore/writeStore drop expired and oldest entries", () => {
  const h = harness();
  const s = h.client.readStore("vera.t", 2);
  assert.deepEqual(s, { v: 2, items: {} });
  s.items.old = { at: h.clock.t - 10_000 };
  s.items.a = { at: h.clock.t - 3 };
  s.items.b = { at: h.clock.t - 2 };
  s.items.c = { at: h.clock.t - 1 };
  h.client.writeStore("vera.t", s, 2, 5000);
  assert.deepEqual(Object.keys(h.client.readStore("vera.t", 2).items).sort(), ["b", "c"]);
  assert.deepEqual(h.client.readStore("vera.t", 1).items, {}, "another version reads empty");
});

test("veraAi facade inherits the injected client: one breaker and key for every feature", async () => {
  const h = harness({ replies: [reply(401, {})] });
  const ai = createVeraAi({ client: h.client });
  assert.equal(Object.getPrototypeOf(ai), h.client);
  assert.equal(ai.DECISION_LIST_MAX, 300);
  assert.equal(ai.key(), "sk-or-test");
  await ai.decide({ state: "s", questions: [], deadline: h.clock.t + 20000 });
  assert.equal(h.client.breakerFor("decisions").status, 401, "a breaker tripped through the facade is the client's");
  for (const name of ["rerankForYou", "blendAndDiversifyForYou", "curateBillboard", "statusLine", "saveStatus"]) {
    assert.equal(typeof ai[name], "function", name);
  }
});
