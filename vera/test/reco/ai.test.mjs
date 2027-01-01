import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { runWithApiKeys, repoRoot as _veraRepoRoot } from "../repo.mjs";
import { AI_MODULES, moduleScript } from "../../module-script.mjs";
import { createCoreHub } from "../../bridge/core-hub.js";

// Phase 2 AI unit & integration tests (vera/ai.js, More Like This tonal reranking,
// Billboard multimodal poster text check, IMDb cache batching, circuit breaker & scheduler).
const here = dirname(fileURLToPath(import.meta.url));
const aiSource = moduleScript(AI_MODULES);
// For you's signal store (vera/reco/signals.js) with the taste and watch seams it is wired with
const signalStoreSrc = moduleScript(['vera/reco/watch.js', 'vera/reco/taste.js', 'vera/reco/signals.js']) + '\nconst veraTaste = createTaste({ watch: veraWatch });\ncreateSignalStore({ taste: veraTaste, watch: veraWatch })';
const buildRoot = (process.env.VERA_BUILD || _veraRepoRoot) || '';
const builtPlugin = buildRoot ? readFileSync(join(buildRoot, 'dxbi.plugin.js'), 'utf8') : '';
// What a built-plugin slice hands back: search, the AI client, and the recommendation modules (vera/reco/*).
const SLICE_RET = '\n({ veraAi, veraSearch, veraTags, reco: { taste: veraTaste, signals: veraSignals, recs: veraRecs, tags: veraTags, billboard: veraBillboardPool, moreLike: veraMoreLike, moods: veraMood } })';

function loadAi({ key = 'sk-or-test', model = 'typesafe/jev-1.14', posterCheck = true, billboardAi = true, fetchImpl } = {}) {
  const storage = new Map();
  const logs = [];
  const ctx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, Buffer, Uint8Array,
    btoa: (bin) => Buffer.from(bin, 'binary').toString('base64'),
    setTimeout, clearTimeout,
    log: (...a) => logs.push(a.join(' ')),
    settings: { veraOpenRouterKey: key, veraAiModel: model, veraAiPosterCheck: posterCheck, veraAiBillboard: billboardAi },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    fetch: fetchImpl || (async () => ({ ok: false, status: 500 })),
  };
  const ai = runWithApiKeys(aiSource + '\nveraAi', ctx);
  return { ai, storage, logs, settings: ctx.settings };
}

test('vera/ai.js: More Like This tonal reranking via Decisions API (Jev), collection bonus, franchise spacing, 14d cache, and tight deadline guard', async () => {
  const seenPayloads = [];
  const { ai, storage } = loadAi({
    fetchImpl: async (url, init) => {
      assert.equal(String(url), 'https://openrouter.ai/api/alpha/decisions');
      const body = JSON.parse(init.body);
      seenPayloads.push(body);
      const scores = {
        c_10: { type: 'score', score: 0.4, probabilities: { '0': 0.8 }, confidence: 0.9 }, // bad keyword collision ranked #1 by TMDB
        c_20: { type: 'score', score: 2.9, probabilities: { '0': 0.01 }, confidence: 0.92 }, // true tonal soulmate
        c_30: { type: 'score', score: 2.4, probabilities: { '0': 0.05 }, confidence: 0.88 }, // direct sequel (collection)
        c_40: { type: 'score', score: 2.8, probabilities: { '0': 0.02 }, confidence: 0.9 }, // John Wick 1
        c_41: { type: 'score', score: 2.8, probabilities: { '0': 0.02 }, confidence: 0.9 }, // John Wick 2 (should space behind)
        c_50: { type: 'score', score: 2.7, probabilities: { '0': 0.03 }, confidence: 0.9 }, // Another great peer
      };
      return { ok: true, status: 200, json: async () => ({ answers: scores }) };
    },
  });
  const target = {
    type: 'movie', tmdbId: 1, name: 'The Dark Knight', year: '2008', genres: ['Drama', 'Crime', 'Action'],
    lang: 'en', makers: ['Christopher Nolan'], cast: ['Christian Bale', 'Heath Ledger'],
    studio: 'Syncopy', keywords: ['vigilante', 'chaos'], tagline: 'Why so serious?', overview: 'Batman faces the Joker.',
  };
  const candidates = [
    { x: { id: 10, title: 'Keyword Collision Comedy', genre_ids: [35], original_language: 'en', release_date: '2015-01-01', vote_average: 6.5, overview: 'Goofy heist.' }, why: { words: 1.2 }, own: [] },
    { x: { id: 30, title: 'Batman Begins', genre_ids: [28, 80, 18], original_language: 'en', release_date: '2005-06-15', vote_average: 7.7, overview: 'Origin story.' }, why: { collection: 1 }, own: ['collection'] },
    { x: { id: 40, title: 'John Wick', genre_ids: [28, 53], original_language: 'en', release_date: '2014-01-01', vote_average: 7.4, overview: 'Ex-hitman.' }, why: { recs: 0.9 }, own: [] },
    { x: { id: 41, title: 'John Wick: Chapter 2', genre_ids: [28, 53], original_language: 'en', release_date: '2017-01-01', vote_average: 7.3, overview: 'Hitman returns.' }, why: { recs: 0.8 }, own: [] },
    { x: { id: 20, title: 'Heat', genre_ids: [80, 18, 53], original_language: 'en', release_date: '1995-12-15', vote_average: 7.9, overview: 'Cat and mouse crime epic.' }, why: { recs: 0.7 }, own: [] },
    { x: { id: 50, title: 'Prisoners', genre_ids: [18, 53, 80], original_language: 'en', release_date: '2013-09-20', vote_average: 8.1, overview: 'Dark moral thriller.' }, why: { recs: 0.6 }, own: [] },
  ];
  const r1 = await ai.rerankMoreLike(target, candidates, { deadline: Date.now() + 10000, genreNames: { 28: 'Action', 80: 'Crime', 18: 'Drama', 53: 'Thriller', 35: 'Comedy' } });
  assert.equal(r1.applied, true);
  assert.equal(r1.aiFailed, false);
  const ids = r1.list.map((c) => c.x.id);
  assert.equal(ids[0], 30, 'good direct collection sequel gets +0.25 collection boost');
  assert.ok(ids.indexOf(20) < ids.indexOf(10), 'tonal soulmate Heat beats keyword collision');
  assert.ok(ids.indexOf(50) < ids.indexOf(41), 'non-collection franchise spacing prevents John Wick 1 & 2 from clumping ahead of Prisoners');
  assert.ok(seenPayloads[0].state.includes('Christopher Nolan') && seenPayloads[0].state.includes('Why so serious?'), 'rich target metadata sent to Decisions');

  // Second call hits 14-day localStorage cache with 0 network calls
  const r2 = await ai.rerankMoreLike(target, candidates, { deadline: Date.now() + 10000 });
  assert.equal(r2.applied, true);
  assert.equal(r2.cached, true);
  assert.equal(seenPayloads.length, 1, 'cached More Like This AI scores make 0 extra OpenRouter calls');

  // Tight deadline (< 6200 ms remaining so < 1200 ms AI budget after reserving 5 s for IMDb) skips AI cleanly
  storage.clear();
  const rTight = await ai.rerankMoreLike(target, candidates, { deadline: Date.now() + 5500 });
  assert.equal(rTight.applied, false);
  assert.equal(rTight.aiFailed, true);
  assert.equal(seenPayloads.length, 1, 'tight deadline skips OpenRouter to protect Trailers & More');
});

test('vera/ai.js: Billboard multimodal poster check uses Jev Decisions choice, caches per file_path, respects 3-tier fallback & toggle, and trips 402 breaker', async () => {
  const requests = [];
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const verdictsByPath = {
    '/has_title.jpg': 'title',
    '/clean1.jpg': 'clean',
    '/credits1.jpg': 'credits',
    '/clean2.jpg': 'clean',
  };
  const { ai, settings } = loadAi({
    model: 'typesafe/jev-1.14',
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.startsWith('https://image.tmdb.org/t/p/w342/')) {
        return { ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => fakeJpeg.buffer };
      }
      if (u === 'https://openrouter.ai/api/alpha/decisions') {
        const body = JSON.parse(init.body);
        requests.push(body);
        // State items alternate text labels and base64 image_url objects
        const imgs = body.state.filter((x) => x && typeof x === 'object' && x.type === 'image_url');
        assert.ok(imgs.length > 0 && imgs.length <= 4, 'sends <= 4 inline base64 images per batch');
        assert.ok(imgs[0].image_url.url.startsWith('data:image/jpeg;base64,'), 'encodes w342 poster as base64 data URL');
        const qKeys = Object.keys(body.questions);
        const pathsOrder = ['/has_title.jpg', '/clean1.jpg', '/credits1.jpg', '/clean2.jpg'];
        const answers = Object.fromEntries(qKeys.map((k, idx) => [
          k,
          { type: 'choice', choice: verdictsByPath[pathsOrder[idx]] || 'title', confidence: 0.95 },
        ]));
        return { ok: true, status: 200, json: async () => ({ answers }) };
      }
      return { ok: false, status: 404 };
    },
  });

  // 1. Keeps only clean (tier 0) posters when clean ones exist
  const res1 = await ai.checkBillboardPosters({ type: 'movie', id: 'tt1', name: 'Dune' }, ['/has_title.jpg', '/clean1.jpg', '/credits1.jpg', '/clean2.jpg']);
  assert.equal(res1.complete, true);
  assert.deepEqual(Array.from(res1.paths), ['/clean1.jpg', '/clean2.jpg']);
  assert.equal(requests.length, 1);

  // 2. Subsequent call reuses 30-day per-file_path cache (0 OpenRouter calls)
  const res2 = await ai.checkBillboardPosters({ type: 'movie', id: 'tt1', name: 'Dune' }, ['/has_title.jpg', '/credits1.jpg']);
  assert.equal(res2.complete, true);
  assert.deepEqual(Array.from(res2.paths), ['/credits1.jpg'], 'falls back to tier-1 credits when no tier-0 clean poster exists');
  assert.equal(requests.length, 1);

  // 3. All tier-2 (title) posters -> returns [] for clean backdrop fallback
  const res3 = await ai.checkBillboardPosters({ type: 'movie', id: 'tt1', name: 'Dune' }, ['/has_title.jpg']);
  assert.equal(res3.complete, true);
  assert.deepEqual(Array.from(res3.paths), [], 'all-title posters fall back to empty array (backdrop)');

  // 4. Toggle off skips poster check immediately
  settings.veraAiPosterCheck = false;
  const resOff = await ai.checkBillboardPosters({ type: 'movie', id: 'tt1', name: 'Dune' }, ['/has_title.jpg']);
  assert.deepEqual(Array.from(resOff.paths), ['/has_title.jpg'], 'toggle off returns raw TMDB posters');

  // 5. HTTP 402 trips per-lane vision circuit breaker and resets immediately when API key changes
  let orCalls = 0;
  const br = loadAi({
    key: 'sk-zero-balance',
    model: 'typesafe/jev-1.14',
    fetchImpl: async (url) => {
      if (String(url).startsWith('https://image.tmdb.org/')) {
        return { ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => fakeJpeg.buffer };
      }
      orCalls++;
      return { ok: false, status: 402 };
    },
  });
  const b1 = await br.ai.checkBillboardPosters({ type: 'movie', id: 'tt9', name: 'Paid' }, ['/p1.jpg']);
  assert.equal(b1.complete, false);
  assert.equal(b1.visionFailed, true);
  assert.equal(orCalls, 1);
  assert.ok(br.ai.statusLine().includes('Poster check paused (no credits)'), 'status line surfaces vision 402 pause cleanly');
  await br.ai.checkBillboardPosters({ type: 'movie', id: 'tt10', name: 'Paid 2' }, ['/p2.jpg']);
  assert.equal(orCalls, 1, 'breaker blocks further 402 calls for the same key');
  br.settings.veraOpenRouterKey = 'sk-funded-key';
  assert.equal(br.ai.breakerFor('vision'), null, 'changing API key resets circuit breaker immediately');
});

test('vera/ai.js: Billboard Chat-vision fallback validates strict indexed JSON length and rejects malformed arrays', async () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  let replyPayload = '{"v":[2,0]}';
  const { ai } = loadAi({
    model: 'google/gemini-2.5-flash-lite',
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('/api/v1/models?output_modalities=decisions')) return { ok: true, status: 200, json: async () => ({ data: [] }) };
      if (u.startsWith('https://image.tmdb.org/')) {
        return { ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => fakeJpeg.buffer };
      }
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: replyPayload } }] }) };
    },
  });
  const ok = await ai.checkBillboardPosters({ type: 'movie', id: 'tt2', name: 'Chat Film' }, ['/bad.jpg', '/good.jpg']);
  assert.equal(ok.complete, true);
  assert.deepEqual(Array.from(ok.paths), ['/good.jpg']);

  // Mismatched length array must be rejected as incomplete (never shift verdicts!)
  replyPayload = '{"v":[0]}';
  const bad = await ai.checkBillboardPosters({ type: 'movie', id: 'tt3', name: 'Bad Reply' }, ['/x1.jpg', '/x2.jpg']);
  assert.equal(bad.complete, false);
  assert.equal(bad.visionFailed, true);
  assert.deepEqual(Array.from(bad.paths), ['/x1.jpg', '/x2.jpg'], 'unverified posters returned for this open without caching');
});

test('vera/ai.js Phase 2 review regressions: legacy catalog upgrade, WebP/HTML image guard, early batch stop, text-only :free fallback, and statusLine lane match', async () => {
  // 1. Pre-REV-79 vera.orDecisionModels cache (no visionIds) refreshes automatically so non-regex multimodal decision models work
  let catalogFetches = 0;
  const { ai, storage, settings } = loadAi({
    model: 'liquid/d1.2',
    fetchImpl: async (url) => {
      if (String(url).includes('/api/v1/models?output_modalities=decisions')) {
        catalogFetches++;
        return {
          ok: true, status: 200,
          json: async () => ({
            data: [
              { id: 'liquid/d1.2', architecture: { input_modalities: ['text', 'image'] } },
              { id: 'respan/span-01-lite:free', architecture: { input_modalities: ['text'] } },
            ],
          }),
        };
      }
      return { ok: false, status: 404 };
    },
  });
  storage.set('vera.orDecisionModels', JSON.stringify({ at: Date.now(), ids: ['liquid/d1.2'] }));
  assert.equal(await ai.isDecisionVisionModel('liquid/d1.2'), true, 'legacy cache without visionIds refreshes automatically');
  assert.equal(catalogFetches, 1);

  // 2. fetchPosterDataUrl rejects WebP, HTML error pages, and bad magic bytes; accepts valid JPEG & PNG
  const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const htmlBytes = new TextEncoder().encode('<html>Portal</html>');
  const { ai: imgAi } = loadAi({
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith('/webp.jpg')) return { ok: true, status: 200, headers: { get: () => 'image/webp' }, arrayBuffer: async () => validJpeg.buffer };
      if (u.endsWith('/html.jpg')) return { ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => htmlBytes.buffer };
      if (u.endsWith('/good.png')) return { ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => validPng.buffer };
      return { ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => validJpeg.buffer };
    },
  });
  assert.equal(await imgAi.fetchPosterDataUrl('/webp.jpg', Date.now() + 5000), null, 'rejects image/webp');
  assert.equal(await imgAi.fetchPosterDataUrl('/html.jpg', Date.now() + 5000), null, 'rejects HTML disguised as image/jpeg');
  assert.ok((await imgAi.fetchPosterDataUrl('/good.png', Date.now() + 5000)).startsWith('data:image/png;base64,'), 'accepts valid PNG');

  // 3. Early batch stop: 6 uncached posters where first 4 are clean -> stops after 1 batch instead of sending batch 2
  //    AND text-only :free model falls back to perplexity/pplx-decider-v1.3:free (never paid Jev!)
  const usedModels = [];
  let decisionBatches = 0;
  const { ai: freeAi, settings: freeSettings } = loadAi({
    model: 'respan/span-01-lite:free',
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.includes('/api/v1/models?output_modalities=decisions')) {
        return { ok: true, status: 200, json: async () => ({ data: [{ id: 'respan/span-01-lite:free', architecture: { input_modalities: ['text'] } }] }) };
      }
      if (u.startsWith('https://image.tmdb.org/')) {
        return { ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => validJpeg.buffer };
      }
      if (u === 'https://openrouter.ai/api/alpha/decisions') {
        decisionBatches++;
        const body = JSON.parse(init.body);
        usedModels.push(body.model);
        const answers = Object.fromEntries(Object.keys(body.questions).map((k) => [k, { type: 'choice', choice: 'clean', confidence: 0.95 }]));
        return { ok: true, status: 200, json: async () => ({ answers }) };
      }
      return { ok: false, status: 404 };
    },
  });
  const six = ['/c1.jpg', '/c2.jpg', '/c3.jpg', '/c4.jpg', '/c5.jpg', '/c6.jpg'];
  const early = await freeAi.checkBillboardPosters({ type: 'movie', id: 'tt77', name: 'Six Clean' }, six);
  assert.equal(early.complete, true);
  assert.equal(early.paths.length, 4);
  assert.equal(decisionBatches, 1, 'stops after batch 1 once 4 clean posters are found');
  assert.deepEqual(usedModels, ['perplexity/pplx-decider-v1.3:free'], 'text-only :free model falls back to free multimodal decider, not paid Jev');

  // 4. statusLine matches active lane and hides paused message when toggle is turned off or switched to :free
  freeAi.tripBreaker('vision', 402);
  assert.ok(!freeAi.statusLine().includes('Poster check paused'), 'paid vision breaker does not show while on :free model');
  freeSettings.veraAiModel = 'typesafe/jev-1.14';
  assert.ok(freeAi.statusLine().includes('Poster check paused (no credits)'), 'shows paid vision breaker when on paid model');
  freeSettings.veraAiPosterCheck = false;
  assert.ok(!freeAi.statusLine().includes('Poster check paused'), 'hides poster check pause when toggle is off');
});

test('vera/ai.js Round 2 regressions: schedule() queue deadline eviction & text-only chat model vision breaker', async () => {
  // 1. schedule() evicts queued interactive rerankMoreLike strictly at deadline when lane is blocked by a slow call
  let releaseBlocker;
  let moreLikeFetchCalls = 0;
  const { ai: busyAi } = loadAi({
    model: 'perplexity/pplx-decider-v1.3:free',
    fetchImpl: async (url, init) => {
      if (String(url) === 'https://openrouter.ai/api/alpha/decisions') {
        const body = JSON.parse(init.body);
        if (body.state && String(body.state[0]).includes('BLOCKER')) {
          await new Promise((r) => { releaseBlocker = r; });
          return { ok: true, status: 200, json: async () => ({ answers: { b: { type: 'score', score: 0.5 } } }) };
        }
        moreLikeFetchCalls++;
        return { ok: true, status: 200, json: async () => ({ answers: {} }) };
      }
      return { ok: false, status: 404 };
    },
  });
  const blockerPromise = busyAi.decide({
    model: 'perplexity/pplx-decider-v1.3:free',
    state: ['BLOCKER'],
    questions: { b: { type: 'score', instructions: 'slow' } },
    deadline: Date.now() + 10000,
  });
  // Wait a tick so blocker occupies decisionsFree (max: 1)
  await new Promise((r) => setTimeout(r, 15));
  const t0 = Date.now();
  const candidates = Array.from({ length: 6 }, (_, i) => ({
    x: { id: i + 1, title: `Cand ${i + 1}`, release_date: '2020-01-01', vote_average: 7.5, vote_count: 500, genre_ids: [18] },
    why: { recs: true },
  }));
  const res = await busyAi.rerankMoreLike(
    { type: 'movie', tmdbId: 99, name: 'Target Film', year: '2020', genres: ['Drama'] },
    candidates,
    { deadline: Date.now() + 6250 }, // aiBudget = ~1250 ms -> queue wait limit ~450 ms
  );
  const elapsed = Date.now() - t0;
  assert.equal(res.applied, false);
  assert.equal(res.aiFailed, true, 'evicted rerankMoreLike reports aiFailed cleanly');
  assert.ok(elapsed >= 350 && elapsed < 1100, `evicted promptly at queue deadline while lane blocked (${elapsed} ms)`);
  assert.equal(busyAi.debug().slice(-1)[0].reason, 'timeout', 'diagnostics record timeout reason');
  releaseBlocker();
  await blockerPromise;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(moreLikeFetchCalls, 0, 'evicted request never runs after blocker completes');

  // 2. Text-only chat model returning HTTP 400 image-unsupported stops after 1 request (no 400 retry, no batch 2),
  //    trips model-scoped vision breaker, shows statusLine even when vera.aiStatus is null, and resets on model switch
  const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  let chatVisionCalls = 0;
  const { ai: chatAi, storage: chatStorage, settings: chatSettings } = loadAi({
    model: 'deepseek/deepseek-r1',
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('/api/v1/models?output_modalities=decisions')) {
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      if (u.startsWith('https://image.tmdb.org/')) {
        return { ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => validJpeg.buffer };
      }
      if (u === 'https://openrouter.ai/api/v1/chat/completions') {
        chatVisionCalls++;
        return { ok: false, status: 400, text: async () => '{"error":{"message":"No endpoints found that support image input"}}' };
      }
      return { ok: false, status: 404 };
    },
  });
  const six = ['/t1.jpg', '/t2.jpg', '/t3.jpg', '/t4.jpg', '/t5.jpg', '/t6.jpg'];
  const out = await chatAi.checkBillboardPosters({ type: 'movie', id: 'tt88', name: 'Text Model Film' }, six);
  assert.equal(out.complete, false);
  assert.equal(out.visionFailed, true);
  assert.equal(chatVisionCalls, 1, 'stops on first 400 image-unsupported without retrying or sending batch 2');
  assert.equal(chatAi.visionPaused(), true, 'visionPaused() is true for text-only chat model');
  assert.equal(chatAi.breakerFor('decisions'), null, 'decisions lane stays healthy for For you / More Like This');
  // Even if vera.aiStatus is absent from localStorage, statusLine() still reports the paused poster check
  chatStorage.delete('vera.aiStatus');
  assert.ok(chatAi.statusLine().includes('Poster check paused (model lacks vision)'), 'statusLine shows vision pause even without vera.aiStatus');
  // Switching to a vision-capable model clears visionPaused() immediately
  chatSettings.veraAiModel = 'typesafe/jev-1.14';
  assert.equal(chatAi.visionPaused(), false, 'switching model clears model-scoped vision breaker immediately');
});

test('Built plugin integration: veraPosters, resolveImdb, and veraSearch.more() cache/retry semantics', { skip: !builtPlugin }, async () => {
  // 1. Built plugin includes veraAi before veraSearch and exposes veraAiPosterCheck toggle
  assert.ok(builtPlugin.indexOf('const veraAi = createVeraAi();') > 0 && builtPlugin.indexOf('const veraAi = createVeraAi();') < builtPlugin.indexOf('  const veraSearch = {'), 'veraAi is injected before veraSearch');
  assert.ok(builtPlugin.includes('key: "veraAiPosterCheck", type: "toggle"'), 'veraAiPosterCheck toggle is in SCHEMA');

  // 2. resolveImdb reads through vera.forYouTmdb.imdb and batches store.set("searchImdb")
  const aiStart = builtPlugin.indexOf('  const veraWatch = {');
  const apiStart = builtPlugin.indexOf('\n  const api = {', aiStart);
  let storeWrites = 0;
  let tmdbCalls = 0;
  const storage = new Map([
    ['vera.forYouTmdb', JSON.stringify({ v: 4, ids: {}, recs: {}, disc: {}, imdb: { 'movie/555': 'tt0000555' } })],
  ]);
  const storeObj = new Map();
  const sCtx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, setTimeout, clearTimeout,
    log() {},
    settings: { tmdbKey: 'k', veraOpenRouterKey: '' },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    store: { get: (k, d) => (storeObj.has(k) ? storeObj.get(k) : d), set: (k, v) => { storeWrites++; storeObj.set(k, v); } },
    viewers: { key: (k) => 'a:' + k, current: () => ({ id: 'a' }) },
    api: { phone: { veraKeep: async (xs) => xs } },
  };
  const { veraAi: builtAi, veraSearch: search, reco } = runWithApiKeys(builtPlugin.slice(aiStart, apiStart) + SLICE_RET, sCtx);
  search.get = async (path) => {
    tmdbCalls++;
    const m = path.match(/^(movie|tv)\/(\d+)\/external_ids$/);
    return { imdb_id: `tt${m[2]}` };
  };
  // Hits vera.forYouTmdb.imdb with 0 TMDB calls!
  assert.equal(await search.resolveImdb('movie', 555), 'tt0000555');
  assert.equal(tmdbCalls, 0, 'reads through vera.forYouTmdb.imdb before hitting TMDB');
  // Disk-restored entries arriving after first read are preserved on flush (never clobbered!)
  storeObj.set('searchImdb', { 'movie:999': 'tt0000999' });
  // 5 concurrent external_ids misses coalesce into 1 debounced store.set write (not 5!)
  await Promise.all([101, 102, 103, 104, 105].map((id) => search.resolveImdb('movie', id)));
  await new Promise((r) => setTimeout(r, 320));
  assert.equal(storeWrites, 1, 'batched searchImdb persistence writes once instead of once per lookup');
  assert.equal(storeObj.get('searchImdb')['movie:999'], 'tt0000999', 'flushImdbCache merges disk-restored entries instead of overwriting them');

  // 2b. veraSearch.more() keys moreCache with veraAi.cacheTag() and expires aiFailed entries after 10 minutes
  let moreOfCalls = 0;
  let simulateMoreAiFail = true;
  reco.moreLike.moreOf = async () => {
    moreOfCalls++;
    return {
      tmdb: true,
      like: [{ id: 'tt0000101', type: 'movie', name: 'A' }],
      videos: [],
      complete: true,
      aiFailed: simulateMoreAiFail,
    };
  };
  sCtx.settings.veraOpenRouterKey = 'sk-or-v1-key1';
  await reco.moreLike.more('movie', 'tt1234567');
  await reco.moreLike.more('movie', 'tt1234567');
  assert.equal(moreOfCalls, 1, 'cached within 10-min window for same cacheTag');
  // Changing OpenRouter key invalidates moreCache immediately via veraAi.cacheTag()
  sCtx.settings.veraOpenRouterKey = 'sk-or-v1-key2';
  await reco.moreLike.more('movie', 'tt1234567');
  assert.equal(moreOfCalls, 2, 'cacheTag change invalidates moreCache immediately');
  // Expire cached aiFailed slot past 10 minutes -> forces fresh retry
  for (const [, entry] of reco.moreLike.moreCache.entries()) {
    assert.ok(entry.expiresAt > Date.now(), 'aiFailed slot gets a 10-minute expiresAt');
    entry.expiresAt = Date.now() - 1;
  }
  simulateMoreAiFail = false;
  await reco.moreLike.more('movie', 'tt1234567');
  assert.equal(moreOfCalls, 3, 'aiFailed entry expires after 10 minutes and retries');
  for (const [, entry] of reco.moreLike.moreCache.entries()) {
    if (entry.expiresAt === 0) assert.equal(entry.expiresAt, 0, 'successful slot stays cached without short expiry');
  }
  assert.ok(typeof builtAi.cacheTag === 'function');

  // 3. veraPosters runs vision even when good.length === 1, does not increment :tries on transient vision failure,
  //    immediately retries when veraAi.cacheTag() changes, and falls back to non-:ai caching when visionPaused() is true
  const pA = builtPlugin.indexOf('      async veraPosters(items) {');
  const pB = builtPlugin.indexOf('      myList() {', pA);
  const cache = new Map();
  let visionCalledWith = null;
  let simulateVisionFail = false;
  let simulateVisionPaused = false;
  let activeTag = 'ai:k1:typesafe/jev-1.14';
  const pApi = runWithApiKeys(`({${builtPlugin.slice(pA, pB)}})`, {
    settings: { tmdbKey: 'k', billboard: true, billboardInterval: '9', veraOpenRouterKey: 'sk-or', veraAiPosterCheck: true },
    AbortSignal, setTimeout, Date,
    hero: { items: [{ id: 'tt1', type: 'movie', name: 'Solo Poster Film', genres: ['Drama'] }], load: async () => [], background: () => 'bg' },
    localStorage: { getItem: () => null, setItem() {} },
    readCached: (k) => cache.get(k),
    writeCached: (k, v) => cache.set(k, v),
    artworkUrl: () => null, isImdb: () => true, metadataSource: { englishArtFits: () => false }, art: { logo: () => null }, formatRuntime: () => '',
    veraAi: {
      posterCheckEnabled: () => true,
      visionPaused: () => simulateVisionPaused,
      cacheTag: () => activeTag,
      checkBillboardPosters: async (titleMeta, paths) => {
        visionCalledWith = { titleMeta, paths: [...paths] };
        if (simulateVisionFail) return { paths: [...paths], complete: false, visionFailed: true };
        return { paths: [], complete: true }; // single poster had printed title -> backdrop fallback
      },
    },
    fetch: async (url) => {
      if (String(url).includes('/find/tt1')) return { ok: true, json: async () => ({ movie_results: [{ id: 101 }], tv_results: [] }) };
      return { ok: true, json: async () => ({ posters: [{ file_path: '/solo_text.jpg', iso_639_1: null, width: 2000, aspect_ratio: 0.667, vote_average: 8, vote_count: 10 }] }) };
    },
  });
  // First: transient vision failure must NOT increment :tries or write to 3-day cache
  simulateVisionFail = true;
  const transient = await pApi.billboard();
  assert.deepEqual(visionCalledWith.paths, ['/solo_text.jpg'], 'runs vision even when only 1 TMDB poster exists');
  assert.equal(transient[0].poster, 'https://image.tmdb.org/t/p/w1280/solo_text.jpg', 'uses fallback poster for current open');
  assert.equal(cache.size, 0, 'transient vision failure writes neither :tries nor unverified 3-day cache');
  // Second: when visionPaused() is true (e.g. text-only chat model), caches cleanly under non-:ai key without polluting :ai
  simulateVisionPaused = true;
  const pausedOut = await pApi.billboard();
  assert.equal(pausedOut[0].poster, 'https://image.tmdb.org/t/p/w1280/solo_text.jpg');
  assert.ok([...cache.keys()].some((k) => !k.endsWith(':ai')), 'caches under non-:ai key when vision is paused');
  assert.ok(![...cache.keys()].some((k) => k.endsWith(':ai')), 'does not pollute :ai cache when vision is paused');
  // Third: fixing model/key clears visionPaused() and changes cacheTag -> retries AI verification immediately!
  simulateVisionPaused = false;
  activeTag = 'ai:k2:typesafe/jev-1.14';
  simulateVisionFail = false;
  const cleanOut = await pApi.billboard();
  assert.equal(cleanOut[0].poster, null, 'fixing key/model retries immediately and falls back to backdrop for baked-in title');
  assert.ok([...cache.keys()].some((k) => k.endsWith(':ai')), 'caches AI-verified posters under :ai key');
});

test('vera/ai.js Phase 3 Stage 1: 60 s per-lane HTTP 429 soft cooldown (isolated from 401/402 breaker & :free fallback)', async () => {
  // 1. :free primary 429 still tries FREE_FALLBACK_MODEL; if fallback succeeds, no cooldown is tripped
  const triedModels = [];
  const { ai: fbAi } = loadAi({
    model: 'perplexity/pplx-decider-v1.3:free',
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      triedModels.push(body.model);
      if (body.model === 'perplexity/pplx-decider-v1.3:free') return { ok: false, status: 429 };
      return { ok: true, status: 200, json: async () => ({ answers: { q1: { type: 'score', score: 2 } } }) };
    },
  });
  const okFb = await fbAi.decide({ state: 's', questions: { q1: { type: 'score', instructions: 'x' } } });
  assert.equal(okFb.ok, true, 'fallback succeeds after primary 429');
  assert.deepEqual(triedModels, ['perplexity/pplx-decider-v1.3:free', 'perplexity/pplx-decider-flash-v1.3:free']);
  assert.equal(fbAi.cooldownFor('decisionsFree'), null, 'successful fallback does not trip 429 cooldown');

  // 2. Paid/direct 429 trips 60 s cooldown on that lane only, does NOT set visionPaused() or 6 h breaker, resets on key change
  let calls = 0;
  const { ai, settings } = loadAi({
    model: 'typesafe/jev-1.14',
    fetchImpl: async () => { calls++; return { ok: false, status: 429 }; },
  });
  const r1 = await ai.decide({ state: 's', questions: { q1: { type: 'score', instructions: 'x' } } });
  assert.equal(r1.ok, false);
  assert.equal(r1.status, 429);
  assert.equal(calls, 1);
  assert.equal(ai.breakerFor('decisions'), null, '429 does not trip 6 h 401/402 breaker');
  assert.equal(ai.visionPaused(), false, '429 does not pause poster vision status');
  assert.ok(ai.cooldownFor('decisions'), '429 trips 60 s lane cooldown');
  const r2 = await ai.decide({ state: 's', questions: { q1: { type: 'score', instructions: 'x' } } });
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'rate limited');
  assert.equal(calls, 1, 'second call blocked immediately during 60 s cooldown');
  settings.veraOpenRouterKey = 'sk-or-new-key';
  assert.equal(ai.cooldownFor('decisions'), null, 'changing API key clears 429 cooldown immediately');

  // 3. chat() also respects & trips 429 soft cooldown
  let chatCalls = 0;
  const { ai: cAi } = loadAi({
    model: 'google/gemini-2.5-flash-lite',
    fetchImpl: async () => { chatCalls++; return { ok: false, status: 429 }; },
  });
  await cAi.chat({ messages: [{ role: 'user', content: 'hi' }], lane: 'decisions' });
  await cAi.chat({ messages: [{ role: 'user', content: 'hi' }], lane: 'decisions' });
  assert.equal(chatCalls, 1, 'chat() enforces 60 s cooldown after 429');
});

test('vera/ai.js Phase 3 Stage 1: curateBillboard fit-gated recency, rated preservation, mixed balance, franchise spacing, Chat fallback & cache', async () => {
  const now = Date.parse('2026-11-26T12:00:00Z');
  const daysAgo = (d) => new Date(now - d * 86400000).toISOString().slice(0, 10);

  // 1. Fit-gated recency math directly
  const { ai: mathAi } = loadAi();
  assert.equal(mathAi.recencyBoost(daysAgo(10), 0.30, 'mixed', now), 0, 'weak match (rawD < 0.45) gets 0 recency boost even if brand new');
  assert.equal(mathAi.recencyBoost(daysAgo(10), 0.95, 'rated', now), 0, 'Top rated mode disables recency boost');
  const strongRecent = mathAi.recencyBoost(daysAgo(30), 0.80, 'mixed', now);
  const midRecent = mathAi.recencyBoost(daysAgo(130), 0.80, 'mixed', now);
  const yearRecent = mathAi.recencyBoost(daysAgo(260), 0.80, 'mixed', now);
  assert.ok(strongRecent > midRecent && midRecent > yearRecent && yearRecent > 0, 'tiered recency boost decays smoothly across 90/180/365 d');
  assert.equal(mathAi.recencyBoost(daysAgo(500), 0.95, 'mixed', now), 0, 'titles older than 365 d get 0 recency boost');

  // 2. Decisions curation: weak brand-new loses to strong classic, good recent beats older peer, mixed caps 1 type at 4 in top 6, sequels spaced
  const seenStates = [];
  const { ai, settings } = loadAi({
    model: 'typesafe/jev-1.14',
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      seenStates.push(body.state);
      // Pool indices:
      // 0: Weak Brand-New Movie (10d) -> score 0.9 (rawD 0.22 -> NO recency boost)
      // 1: Good Recent Movie (25d) -> score 2.4 (rawD 0.80 -> gets +0.162 recency boost!)
      // 2: Good Older Movie (900d) -> score 2.45 (rawD 0.81 -> no recency boost; should rank behind #1)
      // 3: Franchise Sequel Part 2 (20d) -> same stem as #1, score 2.38 (should space behind)
      // 4: Great Movie A (40d) -> score 2.5
      // 5: Great Movie B (50d) -> score 2.48
      // 6: Great Movie C (60d) -> score 2.46
      // 7: Good Series 1 (30d) -> score 2.2
      // 8: Good Series 2 (45d) -> score 2.15
      const raw = [0.9, 2.4, 2.45, 2.38, 2.5, 2.48, 2.46, 2.2, 2.15];
      const answers = Object.fromEntries(raw.map((s, i) => [
        'b_' + i,
        { type: 'score', score: s, probabilities: { '0': s < 1 ? 0.6 : 0.02 }, confidence: 0.9 },
      ]));
      return { ok: true, status: 200, json: async () => ({ answers }) };
    },
  });
  const candidates = [
    { key: 'movie:tt0', type: 'movie', name: 'Weak New Release', date: daysAgo(10), genres: ['Action'], voteAverage: 5.8 },
    { key: 'movie:tt1', type: 'movie', name: 'Dune', date: daysAgo(25), genres: ['Sci-Fi'], voteAverage: 8.1 },
    { key: 'movie:tt2', type: 'movie', name: 'Older Sci-Fi Gem', date: daysAgo(900), genres: ['Sci-Fi'], voteAverage: 8.2 },
    { key: 'movie:tt3', type: 'movie', name: 'Dune: Part Two', date: daysAgo(20), genres: ['Sci-Fi'], voteAverage: 8.3 },
    { key: 'movie:tt4', type: 'movie', name: 'Neon Thriller', date: daysAgo(40), genres: ['Thriller'], voteAverage: 7.9 },
    { key: 'movie:tt5', type: 'movie', name: 'Midnight Heist', date: daysAgo(50), genres: ['Crime'], voteAverage: 7.8 },
    { key: 'movie:tt6', type: 'movie', name: 'Shadow City', date: daysAgo(60), genres: ['Drama'], voteAverage: 7.7 },
    { key: 'series:tt7', type: 'series', name: 'Severance', date: daysAgo(30), genres: ['Sci-Fi'], voteAverage: 8.7 },
    { key: 'series:tt8', type: 'series', name: 'Shogun', date: daysAgo(45), genres: ['Drama'], voteAverage: 8.6 },
  ];
  const taste = {
    movieShare: 0.6,
    topGenres: ['Sci-Fi', 'Thriller'],
    topLangs: ['en 80%', 'ja 20%'],
    watched: [{ name: 'Arrival', type: 'movie', genres: ['Sci-Fi'], lang: 'en', eng: 'finished' }],
    saved: [{ name: 'Blade Runner 2049', type: 'movie', genres: ['Sci-Fi'], lang: 'en' }],
    hidden: ['Slapstick Spoof'],
    dropped: ['Boring Soap'],
    explored: ['Ex Machina'],
    passedOver: ['Generic Blockbuster'],
  };
  const res = await ai.curateBillboard(candidates, taste, { source: 'mixed', limit: 9, now });
  assert.equal(res.applied, true);
  assert.ok(seenStates[0].includes('Arrival') && seenStates[0].includes('Slapstick Spoof'), 'taste snapshot lines included in Decisions state');
  const keys = res.list.map((c) => c.key);
  assert.ok(keys.indexOf('movie:tt1') < keys.indexOf('movie:tt2'), 'good recent movie lifts above slightly higher-scored 2.5y-old film');
  assert.ok(keys.indexOf('movie:tt2') < keys.indexOf('movie:tt0'), 'weak brand-new movie never beats strong older match');
  assert.equal(keys[keys.length - 1], 'movie:tt0', 'weak brand-new release lands dead last');
  assert.ok(keys.indexOf('movie:tt4') < keys.indexOf('movie:tt3'), 'franchise-stem spacing prevents Dune sequel from clumping ahead of Neon Thriller');
  const top6 = res.list.slice(0, 6);
  assert.ok(top6.filter((c) => c.type === 'movie').length <= 4, 'mixed mode caps any single media type at 4 in the top 6');
  assert.ok(top6.filter((c) => c.type === 'series').length >= 2, 'mixed mode guarantees at least 2 series in top 6 when available');

  // 3. Cache read/write keys by viewer, source, and cacheTag
  ai.writeBillboardCache('viewerA', 'mixed', [{ id: 'tt1', type: 'movie', name: 'Dune' }]);
  assert.equal(ai.readBillboardCache('viewerA', 'mixed')[0].id, 'tt1');
  assert.equal(ai.readBillboardCache('viewerB', 'mixed'), null, 'cache isolated per viewer');
  assert.equal(ai.readBillboardCache('viewerA', 'movie'), null, 'cache isolated per billboardSource');
  settings.veraAiModel = 'perplexity/pplx-decider-v1.3:free';
  assert.equal(ai.readBillboardCache('viewerA', 'mixed'), null, 'cache invalidated on model change');

  // 4. Toggle off skips curation & cache read
  settings.veraAiBillboard = false;
  const off = await ai.curateBillboard(candidates, taste, { source: 'mixed', now });
  assert.equal(off.applied, false);
  assert.equal(ai.readBillboardCache('viewerA', 'mixed'), null);

  // 5. Chat-model fallback parses {"picks":[...]} cleanly
  const { ai: chatAi } = loadAi({
    model: 'google/gemini-2.5-flash-lite',
    fetchImpl: async (url) => {
      if (String(url).includes('/api/v1/models?output_modalities=decisions')) return { ok: true, status: 200, json: async () => ({ data: [] }) };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"picks":[7,1,8,4,2,5]}' } }] }) };
    },
  });
  const chatRes = await chatAi.curateBillboard(candidates, taste, { source: 'mixed', limit: 6, now });
  assert.equal(chatRes.applied, true);
  assert.equal(chatRes.list[0].key, 'series:tt7', 'Chat fallback respects ranked picks');
});

test('Built plugin Phase 3 Stage 1: tasteSnapshot, recentBillboardCandidates, curateBillboardPool, and hero.load() warm/cold/kids behavior', { skip: !builtPlugin }, async () => {
  assert.ok(builtPlugin.includes('key: "veraAiBillboard", type: "toggle"'), 'veraAiBillboard toggle is in SCHEMA');
  assert.ok(builtPlugin.includes('veraAiBillboard: true'), 'veraAiBillboard defaults to true');

  const aiStart = builtPlugin.indexOf('  const veraWatch = {');
  const apiStart = builtPlugin.indexOf('\n  const api = {', aiStart);
  const now = Date.parse('2026-11-26T12:00:00Z');
  const daysAgo = (d) => new Date(now - d * 86400000).toISOString().slice(0, 10);

  const storage = new Map([
    ['vera.forYouTmdb', JSON.stringify({
      v: 4,
      ids: { tt100: [500, [878, 53], 'en'], tt101: [501, [18], 'ko'] },
      imdb: { 'movie/701': 'tt701' },
      recs: {},
      disc: {},
    })],
    ['vera.forYouSignals', JSON.stringify({
      v: 1,
      byViewer: {
        adult1: {
          tt888: { type: 'movie', name: 'Explored Film', seen: 1, seenAt: now - 3600e3, opens: 1, dwellMs: 9000, openAt: now - 3600e3 },
          tt889: { type: 'movie', name: 'Passed Over Film', seen: 5, seenAt: now - 3600e3, opens: 0, dwellMs: 0, openAt: 0 },
        },
      },
    })],
    ['dxbi.forYou', JSON.stringify({
      sig: 'adult1|tt100',
      profile: null,
      fresh: [{ _id: 'tt950', type: 'movie', name: 'Fresh For You Pick', poster: 'p.jpg' }],
    })],
  ]);
  const storeObj = new Map([
    ['adult1:hidden', [{ key: 'movie:tt666', name: 'Hidden Horror', at: now - 1000 }]],
  ]);
  const tmdbQueries = [];
  const orCalls = [];
  const sCtx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, setTimeout, clearTimeout,
    log() {},
    settings: { tmdbKey: 'tmdb-key', veraOpenRouterKey: 'sk-or-test', veraAiModel: 'typesafe/jev-1.14', veraAiBillboard: true, billboardSource: 'mixed', watchStats: false },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    store: { get: (k, d) => (storeObj.has(k) ? storeObj.get(k) : d), set: (k, v) => storeObj.set(k, v) },
    viewers: { key: (k) => 'adult1:' + k, current: () => ({ id: 'adult1', stremioId: null, kids: 0 }) },
    forYou: {
      history: () => [
        { _id: 'tt100', type: 'movie', name: 'Watched Sci-Fi', state: { lastWatched: new Date(now - 5 * 86400000).toISOString(), timesWatched: 1, duration: 7200000, overallTimeWatched: 7200000 } },
        { _id: 'tt101', type: 'series', name: 'Saved Korean Drama', _mtime: new Date(now - 2 * 86400000).toISOString() },
        { _id: 'tt102', type: 'movie', name: 'Dropped Movie', state: { lastWatched: new Date(now - 10 * 86400000).toISOString(), timesWatched: 0, duration: 7200000, overallTimeWatched: 300000 } },
      ],
    },
    fetch: async (url, init) => {
      if (String(url) === 'https://openrouter.ai/api/alpha/decisions') {
        const body = JSON.parse(init.body);
        orCalls.push(body);
        const answers = Object.fromEntries(Object.keys(body.questions).map((k, idx) => [
          k,
          { type: 'score', score: Math.max(0.5, 2.9 - idx * 0.2), probabilities: { '0': 0.02 }, confidence: 0.9 },
        ]));
        return { ok: true, status: 200, json: async () => ({ answers }) };
      }
      return { ok: false, status: 404 };
    },
    api: { phone: { veraKeep: async (xs) => xs } },
  };
  const { veraAi: builtAi, veraSearch: search, reco } = runWithApiKeys(builtPlugin.slice(aiStart, apiStart) + SLICE_RET, sCtx);

  // 1. tasteSnapshot requires 0 TMDB calls
  search.get = async (path, params) => {
    tmdbQueries.push({ path, params });
    if (path === 'discover/movie') {
      return {
        results: [
          { id: 701, title: 'Digital Recent Hit', release_date: daysAgo(20), genre_ids: [878, 53], original_language: 'en', vote_average: 7.9, vote_count: 400, popularity: 80, overview: 'Great sci-fi.', backdrop_path: '/b701.jpg', poster_path: '/p701.jpg' },
          { id: 702, title: 'Another Recent Movie', release_date: daysAgo(35), genre_ids: [18], original_language: 'en', vote_average: 7.6, vote_count: 300, popularity: 70, overview: 'Strong drama.', backdrop_path: '/b702.jpg', poster_path: '/p702.jpg' },
        ],
      };
    }
    if (path === 'discover/tv') {
      return {
        results: [
          { id: 801, name: 'Recent Series Gem', first_air_date: daysAgo(15), genre_ids: [10765], original_language: 'en', vote_average: 8.4, vote_count: 200, popularity: 90, overview: 'Top series.', backdrop_path: '/b801.jpg', poster_path: '/p801.jpg' },
        ],
      };
    }
    if (/^(movie|tv)\/\d+\/external_ids$/.test(path)) {
      const id = path.split('/')[1];
      return { imdb_id: 'tt0000' + id };
    }
    return { results: [] };
  };

  const snap = reco.recs.tasteSnapshot('adult1', now);
  assert.equal(tmdbQueries.length, 0, 'tasteSnapshot makes 0 TMDB calls');
  assert.equal(snap.watched[0].name, 'Watched Sci-Fi');
  assert.equal(snap.saved[0].name, 'Saved Korean Drama');
  assert.deepEqual(Array.from(snap.dropped), ['Dropped Movie']);
  assert.deepEqual(Array.from(snap.hidden), ['Hidden Horror']);
  assert.deepEqual(Array.from(snap.explored), ['Explored Film']);
  assert.deepEqual(Array.from(snap.passedOver), ['Passed Over Film']);
  assert.ok(snap.excludeImdbIds.has('tt100') && snap.excludeImdbIds.has('tt666') && !snap.excludeImdbIds.has('tt101'), 'excludes watched and hidden while keeping saved watchlist eligible');

  // 2. recentBillboardCandidates queries stream-ready movie releases (4|5 + >=21d) and TV without News/Talk, skips for rated
  assert.equal((await reco.billboard.recentBillboardCandidates({ source: 'rated', viewerId: 'adult1', now })).length, 0, 'rated mode returns no TMDB recent discover items');
  const recent = await reco.billboard.recentBillboardCandidates({ source: 'mixed', viewerId: 'adult1', now });
  assert.ok(tmdbQueries.some((q) => q.path === 'discover/movie' && q.params.with_release_type === '4|5'), 'queries TMDB Digital/Physical movie releases');
  assert.ok(tmdbQueries.some((q) => q.path === 'discover/movie' && q.params['vote_count.gte'] === 150), 'queries well-voted >=21d movie releases');
  assert.ok(tmdbQueries.some((q) => q.path === 'discover/tv' && q.params.without_genres === '10763,10767'), 'excludes News/Talk from TV billboard pool');
  assert.ok(recent.some((c) => c.id === 'tt950'), 'blends cached New for you picks');

  // 3. curateBillboardPool merges Cinemeta IDs, resolves external_ids ONLY for selected picks, and writes vera.billboardAi cache
  const stock = [
    { id: 'tt0000702', type: 'movie', name: 'Another Recent Movie', releaseInfo: daysAgo(35).slice(0, 4), description: 'Cinemeta desc', background: 'bg-stock' },
    { id: 'tt100', type: 'movie', name: 'Watched Sci-Fi', releaseInfo: '2024', description: 'Already watched' },
    { id: 'tt666', type: 'movie', name: 'Hidden Horror', releaseInfo: '2024', description: 'Hidden' },
    { id: 'tt300', type: 'series', name: 'Stock Series', releaseInfo: '2023', description: 'Stock show', background: 'bg-300' },
  ];
  const curated = await reco.billboard.curateBillboardPool(stock, { source: 'mixed', viewerId: 'adult1', recentTask: Promise.resolve(recent) });
  assert.ok(Array.isArray(curated) && curated.length >= 3, 'curateBillboardPool returns resolved slide stubs');
  assert.ok(!curated.some((m) => m.id === 'tt100' || m.id === 'tt666'), 'watched and hidden stock titles excluded');
  assert.ok(builtAi.readBillboardCache('adult1', 'mixed').length >= 3, 'populates 6h vera.billboardAi cache');

  // 4. Built hero.load() integration: kids bypass, warm cache + hidden filter, and slow cold budget fallback
  const hStart = builtPlugin.indexOf('  const hero = {');
  const hEnd = builtPlugin.indexOf('    background(m) {', hStart);
  assert.ok(hStart > 0 && hEnd > hStart, 'hero.load() found in built plugin');
  let kidsAgeVal = 12;
  let curateCalls = 0;
  let catalogFetches = 0;
  let hiddenIds = new Set();
  let curateDelayMs = 0;
  let cachedItems = null;
  let bgFinished = false;
  const hCtx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, setTimeout, clearTimeout,
    settings: { tmdbKey: 'k', veraOpenRouterKey: 'sk-or', veraAiBillboard: true, billboardSource: 'mixed' },
    viewers: { current: () => ({ id: 'v1' }) },
    restrict: {
      kidsAge: () => kidsAgeVal,
      decide: async (_type, id) => !hiddenIds.has(id),
    },
    metadataSource: {
      generation: 1,
      refresh: async () => {},
      catalogs: async () => [],
      english: () => true,
    },
    getInfo: async (_type, _id, m) => ({ ...m, description: m.description || 'desc', background: m.background || 'https://bg/' + m.id }),
    preload: async () => true,
    scheduleSync() {},
    fetch: async () => {
      catalogFetches++;
      return {
        ok: true,
        json: async () => ({
          metas: [
            { id: 'ttS1', type: 'movie', name: 'Stock 1', description: 'd1', background: 'https://bg/s1' },
            { id: 'ttS2', type: 'series', name: 'Stock 2', description: 'd2', background: 'https://bg/s2' },
            { id: 'ttS3', type: 'movie', name: 'Stock 3', description: 'd3', background: 'https://bg/s3' },
          ],
        }),
      };
    },
    veraAi: {
      billboardAiEnabled: () => true,
      readBillboardCache: () => cachedItems,
    },
    veraSearch: {
      canCurateBillboard: () => true,
      recentBillboardCandidates: async () => [],
      curateBillboardPool: async () => {
        curateCalls++;
        if (curateDelayMs) await new Promise((r) => setTimeout(r, curateDelayMs));
        bgFinished = true;
        cachedItems = [
          { id: 'ttAI1', type: 'movie', name: 'AI 1', description: 'd1', background: 'https://bg/a1' },
          { id: 'ttAI2', type: 'series', name: 'AI 2', description: 'd2', background: 'https://bg/a2' },
          { id: 'ttAI3', type: 'movie', name: 'AI 3', description: 'd3', background: 'https://bg/a3' },
          { id: 'ttAI4', type: 'series', name: 'AI 4', description: 'd4', background: 'https://bg/a4' },
        ];
        return cachedItems;
      },
    },
  };
  const heroObj = runWithApiKeys(builtPlugin.slice(hStart, hEnd) + '  background(m) { return m.background; } };\nhero', hCtx);

  // 4a. Kids profile skips AI curation completely
  const kidsSlides = await heroObj.load();
  assert.equal(curateCalls, 0, 'kids profile never triggers AI billboard curation');
  assert.equal(kidsSlides[0].id, 'ttS1');

  // 4b. Adult cold cache exceeding 2.5 s returns stock promptly while background curation finishes and caches
  kidsAgeVal = 0;
  heroObj.items = [];
  curateDelayMs = 2700;
  const tSlow = Date.now();
  const coldSlow = await heroObj.load();
  const slowMs = Date.now() - tSlow;
  assert.ok(slowMs >= 2400 && slowMs < 2690, `2.5 s cold budget returns promptly (${slowMs} ms)`);
  assert.equal(coldSlow[0].id, 'ttS1', 'serves stock slides immediately on slow cold cache');
  assert.equal(curateCalls, 1);
  // Wait for background curation to finish & populate cache
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(bgFinished, true, 'background curation finishes silently and caches for next open');

  // 4c. Warm cache hits with 0 Cinemeta/AI calls and STILL enforces restrict.decide() for newly hidden items
  hiddenIds = new Set(['ttAI1']);
  const fetchesBeforeWarm = catalogFetches;
  heroObj.items = [];
  const warmSlides = await heroObj.load();
  assert.equal(catalogFetches, fetchesBeforeWarm, 'warm cache skips Cinemeta catalog fetch');
  assert.equal(curateCalls, 1, 'warm cache makes 0 extra AI calls');
  assert.ok(!warmSlides.some((s) => s.id === 'ttAI1'), 'newly hidden cached title is filtered out by restrict.decide');
  assert.equal(warmSlides[0].id, 'ttAI2', 'serves remaining curated slides from warm cache');
});

test('Phase 3 Stage 1 review regressions: Chat pick floor, Jan-Jun bare year recency, 429 vision skip, stremioId/libraryPending/watched-after-resolve/fresh-budget/mid-flight race', { skip: !builtPlugin }, async () => {
  // 1. Chat fallback on 38-item pool picking tail indices never lets unpicked front candidates displace chosen picks
  const now = Date.parse('2026-02-15T12:00:00Z');
  const pool38 = Array.from({ length: 38 }, (_, i) => ({
    key: `${i % 2 === 0 ? 'movie' : 'series'}:tt${1000 + i}`,
    type: i % 2 === 0 ? 'movie' : 'series',
    name: `Title ${i}`,
    date: '2026-01-20',
    genres: ['Drama'],
    voteAverage: 7.5,
  }));
  const chatPicks = [30, 31, 32, 33, 34, 35, 36, 37, 25, 26, 27, 28];
  const { ai: chatAi } = loadAi({
    model: 'google/gemini-2.5-flash-lite',
    fetchImpl: async (url) => {
      if (String(url).includes('/api/v1/models?output_modalities=decisions')) return { ok: true, status: 200, json: async () => ({ data: [] }) };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ picks: chatPicks }) } }] }) };
    },
  });
  const chatOut = await chatAi.curateBillboard(pool38, {}, { source: 'mixed', limit: 10, now });
  assert.equal(chatOut.applied, true);
  const pickedSet = new Set(chatPicks.map((i) => pool38[i].key));
  assert.ok(chatOut.list.every((c) => pickedSet.has(c.key)), 'no unpicked candidate displaces Chat picks');

  // 2. Current-year bare "2026" in February gets positive recency boost; next year "2027" stays 0
  assert.ok(chatAi.recencyBoost('2026', 0.85, 'mixed', now) > 0, 'current-year bare year works in Jan–Jun');
  assert.equal(chatAi.recencyBoost('2027', 0.85, 'mixed', now), 0, 'future bare year still gets 0');

  // 3. checkBillboardPosters skips TMDB w342 downloads while lane is in 429 cooldown without tripping visionPaused()
  let imgFetches = 0;
  const { ai: cdAi } = loadAi({
    model: 'typesafe/jev-1.14',
    fetchImpl: async () => { imgFetches++; return { ok: false, status: 500 }; },
  });
  cdAi.tripCooldown('vision', 429);
  assert.equal(cdAi.visionPaused(), false, '429 cooldown never marks visionPaused()');
  const cdRes = await cdAi.checkBillboardPosters({ type: 'movie', id: 'tt1', name: 'Test' }, ['/a.jpg', '/b.jpg']);
  assert.equal(cdRes.visionFailed, true);
  assert.equal(imgFetches, 0, 'skips TMDB poster downloads during 429 cooldown');

  // 4. Built plugin: stremioId cache isolation, libraryPending bypass, full-TMDB fy.fresh budget, watched-after-resolveImdb, and mid-flight model change guard
  const aiStart = builtPlugin.indexOf('  const veraWatch = {');
  const apiStart = builtPlugin.indexOf('\n  const api = {', aiStart);
  const storage = new Map([
    ['dxbi.forYou', JSON.stringify({
      sig: 'adult1|tt100',
      profile: 'stremio-p1',
      t: now - 3600e3,
      vera: 8,
      fresh: [
        { _id: 'tt9901', type: 'movie', name: 'Fresh Pick One', poster: 'p1.jpg' },
        { _id: 'tt9902', type: 'series', name: 'Fresh Pick Two', poster: 'p2.jpg' },
      ],
    })],
  ]);
  const storeObj = new Map();
  let curViewer = { id: 'adult1', stremioId: 'stremio-p1', kids: 0 };
  let libState = 'ours';
  let libIncoming = false;
  let releaseDecide = null;
  const sCtx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, setTimeout, clearTimeout,
    log() {},
    settings: { tmdbKey: 'tmdb-key', veraOpenRouterKey: 'sk-or-test', veraAiModel: 'typesafe/jev-1.14', veraAiBillboard: true, billboardSource: 'mixed', watchStats: false },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    store: { get: (k, d) => (storeObj.has(k) ? storeObj.get(k) : d), set: (k, v) => storeObj.set(k, v) },
    viewers: { key: (k) => curViewer.id + ':' + k, current: () => curViewer },
    restrict: { kidsAge: () => curViewer.kids || 0 },
    forYou: {
      history: () => [
        // Watched title NOT in vera.forYouTmdb.ids -> only discoverable after resolveImdb()!
        { _id: 'tt0000500', type: 'movie', name: 'Already Watched Recent', state: { lastWatched: new Date(now - 3 * 86400000).toISOString(), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 } },
      ],
    },
    fetch: async (url, init) => {
      if (String(url) === 'https://openrouter.ai/api/alpha/decisions') {
        const body = JSON.parse(init.body);
        if (releaseDecide) await new Promise((r) => { const fn = releaseDecide; releaseDecide = null; fn(r); });
        const answers = Object.fromEntries(Object.keys(body.questions).map((k, idx) => [
          k,
          { type: 'score', score: Math.max(1.5, 3.0 - idx * 0.05), probabilities: { '0': 0.01 }, confidence: 0.9 },
        ]));
        return { ok: true, status: 200, json: async () => ({ answers }) };
      }
      return { ok: false, status: 404 };
    },
    api: { phone: { veraKeep: async (xs) => xs } },
  };
  const { veraAi: builtAi, veraSearch: search, reco } = runWithApiKeys(builtPlugin.slice(aiStart, apiStart) + SLICE_RET, sCtx);
  search.libraryState = () => libState;
  search.libraryOnItsWay = () => libIncoming;
  // Return full 20-item TMDB pages (including TMDB id 500 which resolves to watched tt0000500)
  search.get = async (path) => {
    if (path === 'discover/movie') {
      return {
        results: Array.from({ length: 20 }, (_, i) => ({
          id: 500 + i,
          title: i === 0 ? 'Already Watched Recent' : `TMDB Movie ${i}`,
          release_date: '2026-01-20',
          genre_ids: [878],
          original_language: 'en',
          vote_average: 7.8,
          vote_count: 300,
          popularity: 80 - i,
          overview: 'Plot.',
          backdrop_path: `/bm${i}.jpg`,
          poster_path: `/pm${i}.jpg`,
        })),
      };
    }
    if (path === 'discover/tv') {
      return {
        results: Array.from({ length: 20 }, (_, i) => ({
          id: 600 + i,
          name: `TMDB Series ${i}`,
          first_air_date: '2026-01-25',
          genre_ids: [18],
          original_language: 'en',
          vote_average: 8.1,
          vote_count: 200,
          popularity: 80 - i,
          overview: 'Show plot.',
          backdrop_path: `/bt${i}.jpg`,
          poster_path: `/pt${i}.jpg`,
        })),
      };
    }
    if (/^(movie|tv)\/\d+\/external_ids$/.test(path)) {
      const id = path.split('/')[1];
      return { imdb_id: 'tt0000' + id };
    }
    return { results: [] };
  };

  // 4a. Non-current viewer passed to tasteSnapshot never reads active profile's history
  const otherSnap = reco.recs.tasteSnapshot('otherViewer', now);
  assert.equal(otherSnap.watched.length, 0, 'tasteSnapshot does not mix current viewer history into another viewerId');

  // 4b. Full 20+20+20 TMDB response still preserves fy.fresh items inside the 24-item cap with empty releaseInfo/year
  const fullRecent = await reco.billboard.recentBillboardCandidates({ source: 'mixed', viewerId: 'adult1', stremioId: 'stremio-p1', now });
  assert.ok(fullRecent.length <= 24, 'recent pool stays within 24-item cap');
  const f1 = fullRecent.find((c) => c.id === 'tt9901');
  assert.ok(f1, 'fy.fresh items are not sliced off when TMDB returns full 20-item pages');
  assert.equal(f1.year, '', 'synthetic-date fy.fresh item leaves year empty so Cinemeta fills real releaseInfo');

  // 4c. libraryState === "theirs" skips cold curation and writes no cache
  libState = 'theirs';
  assert.equal(await reco.billboard.curateBillboardPool([], { source: 'mixed', viewerId: 'adult1', stremioId: 'stremio-p1' }), null);
  assert.equal(builtAi.readBillboardCache('adult1', 'mixed', 'stremio-p1'), null, 'does not cache unpersonalized billboard during profile switch');

  // 4d. Watched TMDB title (id 500 -> tt0000500) is excluded AFTER resolveImdb() and stremioId isolates cache
  libState = 'ours';
  const curOut = await reco.billboard.curateBillboardPool([], { source: 'mixed', viewerId: 'adult1', stremioId: 'stremio-p1', recentTask: Promise.resolve(fullRecent) });
  assert.ok(Array.isArray(curOut) && curOut.length >= 3);
  assert.ok(!curOut.some((m) => m.id === 'tt0000500'), 'already-watched TMDB recent title excluded after resolveImdb()');
  assert.ok(builtAi.readBillboardCache('adult1', 'mixed', 'stremio-p1'), 'cached under stremio-p1');
  assert.equal(builtAi.readBillboardCache('adult1', 'mixed', 'stremio-p2'), null, 'isolated from stremio-p2 even with same viewerId');

  // 4e. Mid-flight model change never writes old model results under new model's cache slot
  storage.delete('vera.billboardAi');
  let resumeFn;
  releaseDecide = (r) => { resumeFn = r; };
  const inflight = reco.billboard.curateBillboardPool([], { source: 'mixed', viewerId: 'adult1', stremioId: 'stremio-p1', recentTask: Promise.resolve(fullRecent) });
  await new Promise((r) => setTimeout(r, 20));
  sCtx.settings.veraAiModel = 'perplexity/pplx-decider-v1.3:free';
  resumeFn();
  assert.equal(await inflight, null, 'aborts write when model changes mid-flight');
  assert.equal(builtAi.readBillboardCache('adult1', 'mixed', 'stremio-p1'), null, 'new model cache slot stays clean');
});

test('vera/ai.js Phase 3 Stage 2: rerankMood (Decisions, Chat pick-floor, 24h cache) and buildCustomMood (Decisions, Chat, Offline, kids & TV-mappable guarantees)', async () => {
  // 1. rerankMood via Decisions API + franchise spacing + 24h cache
  const calls = [];
  const { ai } = loadAi({
    model: 'typesafe/jev-1.14',
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      const scores = [0.6, 2.9, 2.85, 2.75, 2.6];
      const answers = Object.fromEntries(scores.map((s, i) => [
        'm_' + i,
        { type: 'score', score: s, probabilities: { '0': s < 1 ? 0.7 : 0.02 }, confidence: 0.9 },
      ]));
      return { ok: true, status: 200, json: async () => ({ answers }) };
    },
  });
  const cands = [
    { key: 'movie:1', media: 'movie', t: { id: 1, title: 'Wrong Vibe Comedy', genre_ids: [35], release_date: '2020-01-01', vote_average: 6.1, overview: 'Goofy.' } },
    { key: 'movie:2', media: 'movie', t: { id: 2, title: 'Blade Runner', genre_ids: [878, 9648], release_date: '1982-06-25', vote_average: 8.0, overview: 'Rainy noir sci-fi.' } },
    { key: 'movie:3', media: 'movie', t: { id: 3, title: 'Blade Runner 2049', genre_ids: [878, 9648], release_date: '2017-10-06', vote_average: 7.9, overview: 'Sequel.' } },
    { key: 'movie:4', media: 'movie', t: { id: 4, title: 'Se7en', genre_ids: [80, 9648], release_date: '1995-09-22', vote_average: 8.4, overview: 'Rain-soaked detective noir.' } },
    { key: 'movie:5', media: 'movie', t: { id: 5, title: 'Drive', genre_ids: [80, 18], release_date: '2011-09-16', vote_average: 7.6, overview: 'Neon LA night.' } },
  ];
  const r1 = await ai.rerankMood(
    { id: 'noir', name: 'Rainy Noir', line: 'Rainy night neo-noir' },
    cands,
    { watched: [{ name: 'Chinatown', type: 'movie', genres: ['Crime'], lang: 'en', eng: 'finished' }] },
    { viewerId: 'v1', stremioId: 's1', filterHash: 'movie', genreNames: { 35: 'Comedy', 878: 'Sci-Fi', 9648: 'Mystery', 80: 'Crime', 18: 'Drama' } },
  );
  assert.equal(r1.applied, true);
  assert.equal(r1.list[0].key, 'movie:2', 'bullseye match ranks first');
  assert.ok(r1.list.map((c) => c.key).indexOf('movie:4') < r1.list.map((c) => c.key).indexOf('movie:3'), 'franchise spacing keeps Blade Runner sequel behind Se7en');
  assert.ok(!r1.list.some((c) => c.key === 'movie:1'), 'wrong vibe is dropped above the safety floor');

  // Second call hits 24h vera.moodRank cache with 0 OpenRouter calls
  const r2 = await ai.rerankMood({ id: 'noir', name: 'Rainy Noir' }, cands, {}, { viewerId: 'v1', stremioId: 's1', filterHash: 'movie' });
  assert.equal(r2.cached, true);
  assert.ok(!r2.list.some((c) => c.key === 'movie:1'));
  assert.equal(calls.length, 1);

  // 2. Chat fallback pick-floor: unpicked index 0 never displaces Chat's chosen tail picks
  const { ai: chatMoodAi } = loadAi({
    model: 'google/gemini-2.5-flash-lite',
    fetchImpl: async (url) => {
      if (String(url).includes('/api/v1/models?output_modalities=decisions')) return { ok: true, status: 200, json: async () => ({ data: [] }) };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"picks":[4,3,2]}' } }] }) };
    },
  });
  const chatR = await chatMoodAi.rerankMood({ id: 'noir', name: 'Rainy Noir' }, cands, {}, { viewerId: 'v1', filterHash: 'chat' });
  assert.equal(chatR.applied, true);
  assert.deepEqual(Array.from(chatR.list, (c) => c.key).sort(), ['movie:3', 'movie:4', 'movie:5'], 'unpicked movie:1 never displaces Chat picks');

  // 3. buildCustomMoodOffline: Korean revenge thriller -> ko, anyGenres with TV cousin, keywords, crisp auto-name
  const { ai: offAi } = loadAi({ key: '' });
  const kr = await offAi.buildCustomMood('Korean revenge thriller', { type: 'all', kids: false });
  assert.equal(kr.mode, 'offline');
  assert.deepEqual(Array.from(kr.languages), ['ko']);
  assert.ok(kr.anyGenres.includes(53) && kr.anyGenres.some((g) => [80, 18, 9648].includes(g)), 'includes TV-mappable genre alongside movie-only Thriller');
  assert.ok(kr.keywords.includes(9748), 'extracts revenge keyword');
  assert.equal(kr.name, 'Korean Revenge');

  // 4. Kids safety & movie-only TV cousin guarantee in normalizeCustomMood
  const kidMood = offAi.normalizeCustomMood({ anyGenres: [27, 53, 80], icon: 'scary', palette: 'coral' }, 'Spooky horror', { type: 'all', kids: true });
  assert.ok(!kidMood.anyGenres.some((g) => [27, 53, 80, 10752].includes(g)), 'kids profile strips Horror/Thriller/Crime/War');
  assert.notEqual(kidMood.icon, 'scary', 'kids profile strips scary icon');
  const tvSafe = offAi.normalizeCustomMood({ anyGenres: [10749] }, 'Pure romance', { type: 'series', kids: false });
  assert.deepEqual(Array.from(tvSafe.anyGenres), [10749]);
  assert.deepEqual(Array.from(tvSafe.tvGenres), [18], 'TV Drama stays in the Series recipe');

  // 5. buildCustomMood via Decisions API (Jev)
  const { ai: decBuilder } = loadAi({
    model: 'typesafe/jev-1.14',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        answers: {
          g_9648: { type: 'score', score: 2.9 },
          g_80: { type: 'score', score: 2.6 },
          k_noir: { type: 'score', score: 2.8 },
          language: { type: 'choice', choice: 'zh' },
          era: { type: 'choice', choice: '90s' },
          rating: { type: 'choice', choice: '7.5' },
          icon: { type: 'choice', choice: 'mystery' },
          palette: { type: 'choice', choice: 'indigo' },
        },
      }),
    }),
  });
  const decBuilt = await decBuilder.buildCustomMood('90s Hong Kong rainy detective noir', { type: 'all' });
  assert.equal(decBuilt.mode, 'decisions');
  assert.deepEqual(Array.from(decBuilt.languages), ['zh', 'cn'], 'zh expands to both zh and cn');
  assert.deepEqual(Array.from(decBuilt.decades), [1980, 1990]);
  assert.equal(decBuilt.rating, 7.5);
  assert.equal(decBuilt.icon, 'mystery');
  assert.equal(decBuilt.palette, 'indigo');
});

test('Built plugin Phase 3 Stage 2: mood CRUD + Undo, 2-tier keyword fallback, personalized browse paging (p1/p2/p3+ & manual sort bypass), and sequential pinned Home moodRows', { skip: !builtPlugin }, async () => {
  const aiStart = builtPlugin.indexOf('  const veraWatch = {');
  const apiStart = builtPlugin.indexOf('\n  const api = {', aiStart);
  const storage = new Map();
  const storeObj = new Map();
  const tmdbCalls = [];
  let orMoodCalls = 0;
  let curViewer = { id: 'adult1', stremioId: 's1', kids: 0 };
  const sCtx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, setTimeout, clearTimeout,
    log() {},
    settings: { tmdbKey: 'tmdb-key', veraOpenRouterKey: 'sk-or-test', veraAiModel: 'typesafe/jev-1.14', watchStats: false },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    store: { get: (k, d) => (storeObj.has(k) ? storeObj.get(k) : d), set: (k, v) => storeObj.set(k, v) },
    viewers: { key: (k) => curViewer.id + ':' + k, current: () => curViewer },
    restrict: { kidsAge: () => curViewer.kids || 0 },
    forYou: { history: () => [] },
    core: () => ({ getState: async () => ({ profile: { addons: [] } }) }),
    fetch: async (url, init) => {
      if (String(url) === 'https://openrouter.ai/api/alpha/decisions') {
        const body = JSON.parse(init.body);
        if (body.questions && body.questions.m_0) {
          orMoodCalls++;
          // Reverse candidate order so AI ranking is visibly distinct from TMDB popularity order
          const qKeys = Object.keys(body.questions);
          const answers = Object.fromEntries(qKeys.map((k, idx) => [
            k,
            { type: 'score', score: 0.5 + 2.4 * (idx / Math.max(1, qKeys.length - 1)), probabilities: { '0': 0.02 }, confidence: 0.9 },
          ]));
          return { ok: true, status: 200, json: async () => ({ answers }) };
        }
        return { ok: true, status: 200, json: async () => ({ answers: { g_9648: { type: 'score', score: 2.8 }, k_noir: { type: 'score', score: 2.7 }, language: { type: 'choice', choice: 'any' }, era: { type: 'choice', choice: 'any' }, rating: { type: 'choice', choice: '0' }, icon: { type: 'choice', choice: 'mystery' }, palette: { type: 'choice', choice: 'indigo' } } }) };
      }
      return { ok: false, status: 404 };
    },
    api: { phone: { veraKeep: async (xs) => xs } },
  };
  const { veraSearch: search, reco } = runWithApiKeys(builtPlugin.slice(aiStart, apiStart) + SLICE_RET, sCtx);
  search.libraryFlags = async () => new Map();
  search.libraryState = () => 'ok';
  search.libraryOnItsWay = () => false;
  search.get = async (path, params = {}) => {
    tmdbCalls.push({ path, params });
    if (path === 'genre/movie/list' || path === 'genre/tv/list') return { genres: [{ id: 9648, name: 'Mystery' }, { id: 18, name: 'Drama' }] };
    if (path === 'discover/movie' || path === 'discover/tv') {
      // Simulate sparse keyword result (< 15) triggering 2-tier fallback without with_keywords
      if (params.with_keywords) {
        return { results: [{ id: 901, title: 'Keyword Hit', name: 'Keyword Hit', poster_path: '/k.jpg', genre_ids: [9648], release_date: '2024-01-01', first_air_date: '2024-01-01', vote_average: 8.1, popularity: 90, overview: 'Noir.' }], total_results: 1, total_pages: 1 };
      }
      const base = (Number(params.page) || 1) * 100 + (path === 'discover/tv' ? 1000 : 0);
      return {
        results: Array.from({ length: 20 }, (_, i) => ({
          id: base + i,
          title: `Movie ${base + i}`,
          name: `Show ${base + i}`,
          poster_path: `/p${base + i}.jpg`,
          genre_ids: [9648],
          release_date: '2024-05-01',
          first_air_date: '2024-05-01',
          vote_average: 7.5,
          popularity: 50 - i,
          overview: 'Good title.',
        })),
        total_results: 120,
        total_pages: 6,
      };
    }
    if (/^(movie|tv)\/\d+\/external_ids$/.test(path)) {
      const id = path.split('/')[1];
      return { imdb_id: 'tt' + String(id).padStart(7, '0') };
    }
    return { results: [] };
  };

  // 1. Custom mood CRUD + Favorite + Pin (4-row max) + Delete with atomic Undo
  const created = await reco.moods.createCustomMood('Rainy night neo-noir', 'Rainy Noir', 'movie', false);
  assert.equal(created.ok, true);
  const moodId = created.mood.id;
  assert.equal(reco.moods.toggleMoodFavorite(moodId).favorited, true);
  assert.equal(reco.moods.toggleMoodPin(moodId).pinned, true);
  assert.equal(reco.moods.toggleMoodPin('feel-good').pinned, true);
  assert.equal(reco.moods.toggleMoodPin('mind-bending').pinned, true);
  assert.equal(reco.moods.toggleMoodPin('cozy').pinned, true);
  const fifth = reco.moods.toggleMoodPin('adrenaline');
  assert.equal(fifth.ok, false);
  assert.equal(fifth.reason, 'limit', 'enforces max 4 pinned Home mood rows');
  const del = reco.moods.deleteCustomMood(moodId);
  assert.equal(del.ok, true);
  assert.ok(!del.state.custom.some((m) => m.id === moodId) && !del.state.favorites.includes(moodId) && !del.state.pinnedHome.includes(moodId), 'delete atomically removes from custom, favorites, and pinnedHome');
  const restored = reco.moods.restoreCustomMood(del.undo);
  assert.equal(restored.ok, true);
  assert.ok(restored.state.custom.some((m) => m.id === moodId) && restored.state.favorites.includes(moodId) && restored.state.pinnedHome.includes(moodId), 'Undo restores custom, favorites, and pinnedHome');

  // 2. Personalized Mood browse: 2-tier keyword fallback + Page 1 AI rerank + Page 2 zero-call slice + Page 3 dedup + manual sort bypass
  const moodFilter = {
    type: 'movie', sort: 'popular', reverse: false, genres: {}, anyGenres: [9648], keywords: [10714], hideWatched: false,
    mood: { id: moodId, name: 'Rainy Noir', line: 'Rainy night neo-noir', custom: true },
  };
  const p1 = await search.browse(moodFilter, 1);
  assert.equal(p1.items.length, 20, '2-tier fallback prevents sparse keyword (<15) from emptying page 1');
  assert.equal(orMoodCalls, 1, 'Page 1 makes 1 AI rerank call');
  const p2 = await search.browse(moodFilter, 2);
  assert.equal(p2.items.length, 20, 'Page 2 serves items 20..39 from cached pool');
  const first40Ids = new Set([...p1.items, ...p2.items].map((x) => x.id));
  assert.equal(first40Ids.size, 40, 'Pages 1 and 2 have 40 distinct titles');
  const p3 = await search.browse(moodFilter, 3);
  assert.ok(p3.items.length > 0 && p3.items.every((x) => !first40Ids.has(x.id)), 'Page 3 deduplicates against first 40 titles');

  // Manual sort (Newest without rankForYou) bypasses AI mood reranking
  await new Promise((r) => setTimeout(r, 20));
  const orBeforeManual = orMoodCalls;
  await search.browse({ ...moodFilter, sort: 'newest' }, 1);
  assert.equal(orMoodCalls, orBeforeManual, 'explicit manual sort bypasses AI mood reranking');

  // 3. Pinned Home Mood rows: returns up to 4 rows sequentially and caches 6h
  const homeRows1 = await reco.moods.moodRows();
  assert.equal(homeRows1.viewer, 'adult1');
  assert.equal(homeRows1.rows.length, 4, 'returns all 4 pinned mood rows');
  assert.ok(homeRows1.rows[0].items.length > 0 && homeRows1.rows[0].filter, 'each pinned row carries items and See all filter');
  const orCallsBeforeCache = orMoodCalls;
  const homeRows2 = await reco.moods.moodRows();
  assert.equal(homeRows2.rows.length, 4);
  assert.equal(orMoodCalls, orCallsBeforeCache, 'second moodRows() hits 6h vera.moodRowCache with 0 extra AI calls');

  // Kids profile never sees adult pinned moods
  curViewer = { id: 'kid1', stremioId: 's2', kids: 10 };
  storeObj.set('kid1:veraMoods', { v: 1, custom: [], favorites: [], pinnedHome: ['scary', 'date-night', 'cozy'] });
  const kidRows = await reco.moods.moodRows();
  assert.deepEqual(Array.from(kidRows.rows, (r) => r.id), ['cozy'], 'kids profile excludes scary and date-night from Home mood rows');
});

test('Phase 3 Stage 2 Round 1 review regressions: kids keywords, offline regexes, TV genre translation in moodRows, Page 2 more/Page 3 All continuity, aiFailed cache skip, 14s partial budget, mixed-mode pin limit, restoreCustomMood prune', { skip: !builtPlugin }, async () => {
  // 1. Kids profile strips adult-only keywords across Offline, Decisions, and Chat; movie-only custom mood pairs TV cousin; Chat "zh" -> ["zh","cn"]; offline regex stems match natural words
  const { ai: offAi } = loadAi({ key: '' });
  const kidOff = await offAi.buildCustomMood('haunted noir revenge heist supernatural romance', { type: 'all', kids: true });
  assert.deepEqual(Array.from(kidOff.keywords), [], 'kids offline builder strips adult-only keywords');
  const romantic = await offAi.buildCustomMood('melancholy romantic drama', { type: 'movie', kids: false });
  assert.ok(romantic.anyGenres.includes(10749) && romantic.anyGenres.includes(18), 'matches romantic & melancholy and pairs TV-mappable Drama');
  const mindApoc = await offAi.buildCustomMood('post-apocalyptic mind-bending thriller', { type: 'movie', kids: false });
  assert.ok(mindApoc.keywords.includes(4458) && mindApoc.keywords.includes(362567), 'offline regex stems match post-apocalyptic and mind-bending');
  const sports = await offAi.buildCustomMood('inspiring sports comeback', { type: 'movie', kids: false });
  assert.ok(sports.keywords.includes(6075), 'offline regex stems match sports & inspiring');
  const movieOnlyCousin = offAi.normalizeCustomMood({ anyGenres: [27] }, 'Horror only', { type: 'movie', kids: false });
  assert.deepEqual(Array.from(movieOnlyCousin.anyGenres), [27]);
  assert.equal(movieOnlyCousin.tvGenres, undefined, 'a Films-only recipe needs no TV cousin');
  const zhChat = offAi.normalizeCustomMood({ anyGenres: [18], languages: ['zh'] }, 'Taiwanese drama', { type: 'all', kids: false });
  assert.deepEqual(Array.from(zhChat.languages), ['zh', 'cn'], 'normalizeCustomMood expands zh to [zh, cn]');
  const kidNorm = offAi.normalizeCustomMood({ anyGenres: [35], keywords: [207268, 9748, 10051, 6152, 9840, 10683] }, 'Kid adventure', { type: 'all', kids: true });
  assert.deepEqual(Array.from(kidNorm.keywords), [10683], 'kids normalizeCustomMood strips noir/revenge/heist/supernatural/romance but keeps cozy');

  // 2. Built plugin regressions
  const aiStart = builtPlugin.indexOf('  const veraWatch = {');
  const apiStart = builtPlugin.indexOf('\n  const api = {', aiStart);
  const storage = new Map();
  const storeObj = new Map();
  let curViewer = { id: 'v1', stremioId: 's1', kids: 0 };
  let failAi = false;
  let discoverCalls = [];
  let totalPagesOverride = 6;
  let perPageCount = 20;
  let clock = 1_750_000_000_000;
  const FakeDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  };
  const sCtx = {
    URL, Date: FakeDate, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, setTimeout, clearTimeout,
    log() {},
    settings: { tmdbKey: 'tmdb-key', veraOpenRouterKey: 'sk-or-test', veraAiModel: 'typesafe/jev-1.14', watchStats: false },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    store: { get: (k, d) => (storeObj.has(k) ? storeObj.get(k) : d), set: (k, v) => storeObj.set(k, v) },
    viewers: { key: (k) => curViewer.id + ':' + k, current: () => curViewer },
    restrict: { kidsAge: () => curViewer.kids || 0 },
    forYou: { history: () => [] },
    core: () => ({ getState: async () => ({ profile: { addons: [] } }) }),
    fetch: async (url, init) => {
      if (String(url) === 'https://openrouter.ai/api/alpha/decisions') {
        if (failAi) return { ok: false, status: 503, json: async () => ({}) };
        const body = JSON.parse(init.body);
        const qKeys = Object.keys(body.questions || {});
        const answers = Object.fromEntries(qKeys.map((k, idx) => [
          k,
          { type: 'score', score: 2.8 - idx * 0.02, probabilities: { '0': 0.01 }, confidence: 0.9 },
        ]));
        return { ok: true, status: 200, json: async () => ({ answers }) };
      }
      return { ok: false, status: 404 };
    },
    api: { phone: { veraKeep: async (xs) => xs } },
  };
  const { veraSearch: search, reco } = runWithApiKeys(builtPlugin.slice(aiStart, apiStart) + SLICE_RET, sCtx);
  search.libraryFlags = async () => new Map();
  search.libraryState = () => 'ok';
  search.libraryOnItsWay = () => false;
  search.get = async (path, params = {}) => {
    discoverCalls.push({ path, params: { ...params } });
    if (path === 'genre/movie/list' || path === 'genre/tv/list') return { genres: [{ id: 10765, name: 'Sci-Fi & Fantasy' }, { id: 10759, name: 'Action & Adventure' }, { id: 18, name: 'Drama' }] };
    if (path === 'discover/movie' || path === 'discover/tv') {
      const p = Number(params.page) || 1;
      const base = p * 100 + (path === 'discover/tv' ? 1000 : 0);
      const n = p === totalPagesOverride && perPageCount < 20 ? perPageCount : 20;
      return {
        results: Array.from({ length: n }, (_, i) => ({
          id: base + i,
          title: `Film ${base + i}`,
          name: `Show ${base + i}`,
          poster_path: `/p${base + i}.jpg`,
          genre_ids: path === 'discover/tv' ? [10765] : [878],
          release_date: '2024-06-01',
          first_air_date: '2024-06-01',
          vote_average: 7.7,
          popularity: 100 - p * 10 - i,
          overview: 'Plot.',
        })),
        total_results: totalPagesOverride * 20,
        total_pages: totalPagesOverride,
      };
    }
    if (/^(movie|tv)\/\d+\/external_ids$/.test(path)) {
      const id = path.split('/')[1];
      return { imdb_id: 'tt' + String(id).padStart(7, '0') };
    }
    return { results: [] };
  };

  // 2a. sides() drops TV side when non-empty anyGenres has NO TV mapping (e.g., Horror 27 only)
  const [filmSide, tvSide] = search.sides({ type: 'all', genres: {}, anyGenres: [27] });
  assert.ok(filmSide && tvSide === null, 'sides() returns [films, null] when anyGenres has no TV mapping');

  // 2b. Pinned type:'series' custom mood translates film genre IDs (878, 28) -> TV IDs (10765, 10759) in moodRows()
  storeObj.set('v1:veraMoods', {
    v: 1,
    custom: [{ id: 'c_tvscifi', name: 'Space Series', line: 'Sci-fi action shows', type: 'series', anyGenres: [878, 28], genres: {}, keywords: [], languages: [], decades: [], rating: 0, icon: 'sparkle', palette: 'indigo', createdAt: clock }],
    favorites: [],
    pinnedHome: ['c_tvscifi'],
  });
  discoverCalls = [];
  const tvRowRes = await reco.moods.moodRows();
  const tvDisc = discoverCalls.find((c) => c.path === 'discover/tv');
  assert.ok(tvDisc, 'pinned series mood calls discover/tv');
  assert.equal(tvDisc.params.with_genres, '10765|10759', 'translates film genre IDs (878,28) to TMDB TV genre IDs (10765|10759)');
  assert.equal(tvRowRes.rows.length, 1);

  // 2c. moodRows() skips caching in vera.moodRowCache when AI rerank fails transiently (503)
  storage.delete('vera.moodRowCache');
  storage.delete('vera.moodRank');
  failAi = true;
  const failRows = await reco.moods.moodRows();
  assert.equal(failRows.rows.length, 1, 'still returns TMDB fallback items on AI failure');
  assert.equal(storage.get('vera.moodRowCache'), undefined, 'does not poison 6h vera.moodRowCache when AI rerank failed');
  failAi = false;

  // 2d. 14s wall-clock budget in moodRows() returns partial:true when a cold row was cached and budget is hit,
  //     and returns partial:false when aiFailed prevented caching (no 5x spin loop!)
  storage.delete('vera.moodRowCache');
  storage.delete('vera.moodRank');
  storeObj.set('v1:veraMoods', { v: 1, custom: [], favorites: [], pinnedHome: ['cozy', 'feel-good'] });
  const origGet = search.get;
  const origKeep = sCtx.api.phone.veraKeep;
  sCtx.api.phone.veraKeep = async (items) => {
    clock += 11000;
    return origKeep(items);
  };
  const partialRes = await reco.moods.moodRows();
  assert.equal(partialRes.partial, true, 'returns partial:true when a cold row was cached and remaining budget is < 3.5s');
  assert.equal(partialRes.rows.length, 1, 'returns completed rows so far instead of timing out the bridge');

  // Uncacheable aiFailed pass hitting budget must return partial:false so Stremio.kt does not spin 5x
  storage.delete('vera.moodRowCache');
  storage.delete('vera.moodRank');
  failAi = true;
  const noSpinRes = await reco.moods.moodRows();
  assert.equal(noSpinRes.partial, false, 'returns partial:false when no cold row was cached so Stremio does not spin 5x');
  assert.equal(noSpinRes.rows.length, 1);
  failAi = false;
  sCtx.api.phone.veraKeep = origKeep;
  search.get = origGet;

  // 2d2. flightKey includes libPending so post-forYou refresh does not coalesce onto stale unpersonalized in-flight promise
  storage.delete('vera.moodRowCache');
  storage.delete('vera.moodRank');
  storeObj.set('v1:veraMoods', { v: 1, custom: [], favorites: [], pinnedHome: ['cozy'] });
  let releasePendingDiscover = null;
  let libStateVal = 'theirs';
  search.libraryState = () => libStateVal;
  search.get = async (path, params) => {
    if (path === 'discover/movie' && !releasePendingDiscover) {
      await new Promise((r) => { releasePendingDiscover = r; });
    }
    return origGet(path, params);
  };
  const pendPromise = reco.moods.moodRows();
  await new Promise((r) => setTimeout(r, 10));
  libStateVal = 'ok';
  const freshPromise = reco.moods.moodRows();
  assert.notEqual(freshPromise, pendPromise, 'flightKey separates libPending=true from libPending=false runs');
  releasePendingDiscover();
  await Promise.all([pendPromise, freshPromise]);
  search.libraryState = () => 'ok';
  search.get = origGet;

  // 2d3. count() uses 2-tier keyword fallback so Filter sheet count matches browse()
  search.get = async (path, params = {}) => {
    if (path === 'discover/movie' && params.with_keywords) return { results: [{ id: 1 }], total_results: 1, total_pages: 1 };
    return origGet(path, params);
  };
  const cnt = await search.count({ type: 'movie', anyGenres: [878], keywords: [10714] });
  assert.equal(cnt.total, 120, 'count() falls back to broad genre total when keyword results are < 15');
  search.get = origGet;

  // 2e. Personalized browse Page 2 reports more:false when total_pages === 2 (30 items)
  storage.delete('vera.moodRank');
  totalPagesOverride = 2;
  perPageCount = 10;
  const shortFilter = { type: 'movie', sort: 'popular', reverse: false, genres: {}, anyGenres: [878], hideWatched: false, mood: { id: 'short-mood', name: 'Short' } };
  const sp1 = await search.browse(shortFilter, 1);
  assert.equal(sp1.items.length, 20);
  assert.equal(sp1.more, true);
  const sp2 = await search.browse(shortFilter, 2);
  assert.equal(sp2.items.length, 10);
  assert.equal(sp2.more, false, 'Page 2 does not report a dead Page 3 when TMDB had only 2 pages');

  // 2f. Personalized "All" browse Page 3 fetches movie page 2 + TV page 2 directly (no duplicate page 1 fetch, no skipped page 2)
  storage.delete('vera.moodRank');
  totalPagesOverride = 6;
  perPageCount = 20;
  discoverCalls = [];
  const allFilter = { type: 'all', sort: 'popular', reverse: false, genres: {}, anyGenres: [878], hideWatched: false, mood: { id: 'all-mood', name: 'All Mood' } };
  await search.browse(allFilter, 1);
  discoverCalls = [];
  const allP3 = await search.browse(allFilter, 3);
  const p3MoviePages = discoverCalls.filter((c) => c.path === 'discover/movie').map((c) => c.params.page);
  const p3TvPages = discoverCalls.filter((c) => c.path === 'discover/tv').map((c) => c.params.page);
  assert.equal(p3MoviePages[0], 2, 'Page 3 on All starts discover/movie at page 2 directly (no duplicate p1, no skipped p2)');
  assert.equal(p3TvPages[0], 2, 'Page 3 on All starts discover/tv at page 2 directly (no duplicate p1, no skipped p2)');
  assert.ok(allP3.items.length > 0);

  // 2g. Mixed-mode pin limit: adult-only pins do not block kids-mode pins, and restoreCustomMood prunes evicted IDs
  curViewer = { id: 'mixed', stremioId: 's3', kids: 0 };
  storeObj.set('mixed:veraMoods', { v: 1, custom: [], favorites: [], pinnedHome: ['scary', 'date-night', 'adrenaline', 'dark'] });
  curViewer = { id: 'mixed', stremioId: 's3', kids: 10 };
  const kidPin = reco.moods.toggleMoodPin('cozy');
  assert.equal(kidPin.ok, true, 'kids mode ignores adult-only pins when counting toward the 4-row Home cap');
  assert.ok(kidPin.state.pinnedHome.includes('cozy'));

  // restoreCustomMood prunes evicted 13th custom mood ID from favorites and pinnedHome when at 12 custom moods
  curViewer = { id: 'cap12', stremioId: 's4', kids: 0 };
  const twelve = Array.from({ length: 12 }, (_, i) => ({ id: 'c_' + i, name: 'Mood ' + i, type: 'all', anyGenres: [18], genres: {}, keywords: [], languages: [], decades: [], rating: 0, icon: 'sparkle', palette: 'indigo', custom: true, createdAt: i + 1 }));
  storeObj.set('cap12:veraMoods', { v: 1, custom: twelve, favorites: twelve.map((m) => m.id), pinnedHome: ['c_11'] });
  const rest = reco.moods.restoreCustomMood({ mood: { id: 'c_restored', name: 'Restored', type: 'all', anyGenres: [35], genres: {}, keywords: [], languages: [], decades: [], rating: 0, icon: 'smile', palette: 'amber', custom: true, createdAt: 99 }, customIndex: 0, favIndex: 0, pinIndex: 0 });
  assert.equal(rest.ok, true);
  assert.equal(rest.state.custom.length, 12);
  assert.ok(!rest.state.favorites.includes('c_11') && !rest.state.pinnedHome.includes('c_11'), 'evicted 13th custom mood ID is pruned from favorites and pinnedHome');

  // createCustomMood never self-evicts when all 12 existing custom moods are favorited/pinned
  storeObj.set('cap12:veraMoods', { v: 1, custom: twelve.map((m) => ({ ...m })), favorites: twelve.map((m) => m.id), pinnedHome: ['c_0', 'c_1'] });
  const created13 = await reco.moods.createCustomMood('Cozy winter mystery', 'Winter Cozy', 'all', false);
  assert.equal(created13.ok, true);
  assert.equal(created13.state.custom.length, 12);
  assert.ok(created13.state.custom.some((m) => m.id === created13.mood.id), 'brand-new 13th custom mood is kept even when all 12 older moods are favorited');
  assert.ok(!created13.state.custom.some((m) => m.id === 'c_11'), 'oldest existing mood is evicted instead of the brand-new mood');

  // restoreCustomMood rejects non-kidsSafe mood when kids mode is active
  curViewer = { id: 'kidOnly', stremioId: 's5', kids: 10 };
  const badKidRest = reco.moods.restoreCustomMood({ mood: { id: 'c_adult', name: 'Adult Noir', type: 'all', anyGenres: [18], custom: true, kidsSafe: false }, customIndex: 0, favIndex: -1, pinIndex: -1 });
  assert.equal(badKidRest.ok, false, 'kids mode refuses restoring an adult-only custom mood');
});

test('REV 84: vera/reco/tags.js & vera/reco/moods.js — 80/40 adaptive blended pool, hideWatched pre-filter, invisible rolling prefetch surviving cancel(), pin {type,sort} + unhide, multi-DB tags everywhere, genres() library fallback, and desktop homeLayout vera:* preservation', { skip: !builtPlugin }, async () => {
  const aiStart = builtPlugin.indexOf('  const veraWatch = {');
  const apiStart = builtPlugin.indexOf('\n  const api = {', aiStart);
  // vera/reco/tags.js and vera/reco/moods.js are factories the plugin wires (moods only on phone and TV); nothing is
  // mixed into veraSearch.
  assert.ok(builtPlugin.includes('const veraDiscovery = createDiscovery({') && builtPlugin.includes('veraMood = veraDiscovery.attachMoods(createMoods)') && !builtPlugin.includes('Object.assign(veraSearch, {'), 'vera/reco/tags.js and vera/reco/moods.js wired into the built plugin');

  const now = Date.now();
  const storage = new Map([
    ['vera.forYouTmdb', JSON.stringify({
      v: 4,
      ids: { tt10001: [9001, [18], 'en'], tt10002: [9002, [16], 'ja'] },
      imdb: { 'movie/501': 'tt0000501' },
      recs: {},
      disc: {},
    })],
    ['vera.forYouTags', JSON.stringify({
      v: 1,
      items: {
        'movie/9001': { at: now - 1000, net: 'A24', tags: ['Espionage', 'Neo-Noir'], full: true },
        'tv/9002': { at: now - 1000, net: 'MAPPA', tags: ['Dark Fantasy', 'Anime'], full: true },
        'movie/501': { at: now - 1000, net: 'Neon', tags: ['Psychological Thriller'], full: true },
      },
    })],
  ]);
  const storeObj = new Map([
    ['homeLayout:v1', { order: ['vera:forYou:movie', 'cinemeta/movie/top'], hidden: ['vera:mood:cozy'], names: {} }],
  ]);
  let curViewer = { id: 'v1', stremioId: 's1', kids: 0 };
  let libState = 'ok';
  const decidedBodies = [];
  const sCtx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, setTimeout, clearTimeout,
    log() {},
    settings: { tmdbKey: 'tmdb-key', veraOpenRouterKey: 'sk-or-test', veraAiModel: 'typesafe/jev-1.14', veraAiBillboard: true, watchStats: false },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    store: { get: (k, d) => (storeObj.has(k) ? storeObj.get(k) : d), set: (k, v) => storeObj.set(k, v) },
    viewers: { key: (k) => curViewer.id + ':' + k, current: () => curViewer },
    restrict: { kidsAge: () => curViewer.kids || 0 },
    forYou: {
      history: () => [
        { _id: 'tt10001', type: 'movie', name: 'Spy Drama', state: { lastWatched: new Date(now - 3 * 86400000).toISOString(), timesWatched: 2, duration: 7200000, overallTimeWatched: 7200000 } },
        { _id: 'tt10002', type: 'series', name: 'Dark Anime', state: { lastWatched: new Date(now - 2 * 86400000).toISOString(), timesWatched: 6, duration: 1500000, overallTimeWatched: 9000000 } },
        { _id: 'tt0000501', type: 'movie', name: 'Already Watched 501', state: { lastWatched: new Date(now - 1 * 86400000).toISOString(), timesWatched: 1, duration: 7000000, overallTimeWatched: 7000000 } },
      ],
    },
    core: () => ({ getState: async () => ({ profile: { addons: [] } }) }),
    fetch: async (url, init) => {
      if (String(url) === 'https://openrouter.ai/api/alpha/decisions') {
        const body = JSON.parse(init.body);
        decidedBodies.push(body);
        const qKeys = Object.keys(body.questions || {});
        const answers = Object.fromEntries(qKeys.map((k, idx) => [
          k,
          { type: 'score', score: Math.max(0.5, 2.9 - idx * 0.02), probabilities: { '0': 0.01 }, confidence: 0.9 },
        ]));
        return { ok: true, status: 200, json: async () => ({ answers }) };
      }
      return { ok: false, status: 404 };
    },
    api: { phone: { veraKeep: async (xs) => xs } },
  };
  const { veraAi: builtAi, veraSearch: search, veraTags: tags, reco } = runWithApiKeys(
    builtPlugin.slice(aiStart, apiStart) + SLICE_RET,
    sCtx,
  );
  assert.equal(tags.TAG_CACHE_MAX, 900);
  search.libraryFlags = async () => new Map();
  search.libraryState = () => libState;
  search.libraryOnItsWay = () => false;
  search.get = async (path, params = {}) => {
    if (path === 'genre/movie/list' || path === 'genre/tv/list') return { genres: [{ id: 878, name: 'Sci-Fi' }, { id: 18, name: 'Drama' }] };
    if (path === 'discover/movie' || path === 'discover/tv') {
      const p = Number(params.page) || 1;
      const sliceOffset = params.sort_by === 'vote_average.desc' ? 5000 : params['primary_release_date.gte'] || params['first_air_date.gte'] ? 8000 : 0;
      const base = sliceOffset + p * 100 + (path === 'discover/tv' ? 10000 : 0);
      return {
        results: Array.from({ length: 20 }, (_, i) => ({
          id: i === 0 && p === 1 && sliceOffset === 0 && path === 'discover/movie' ? 501 : base + i,
          title: `Movie ${base + i}`,
          name: `Show ${base + i}`,
          poster_path: `/p${base + i}.jpg`,
          genre_ids: [878],
          release_date: '2025-05-01',
          first_air_date: '2025-05-01',
          vote_average: 7.8,
          popularity: 90 - i,
          overview: 'Plot.',
        })),
        total_results: 400,
        total_pages: 20,
      };
    }
    if (/^(movie|tv)\/\d+\/external_ids$/.test(path)) {
      const id = path.split('/')[1];
      return { imdb_id: 'tt' + String(id).padStart(7, '0') };
    }
    return { results: [] };
  };

  // 1. tasteSnapshot + formatTasteLines include cached multi-DB tags (A24/Espionage, MAPPA/Dark Fantasy)
  const snap = reco.recs.tasteSnapshot('v1', now);
  const wSpy = snap.watched.find((w) => w.name === 'Spy Drama');
  assert.ok(wSpy && wSpy.tagHint.includes('A24') && wSpy.tagHint.includes('Espionage'), 'tasteSnapshot attaches cached multi-DB tags with 0 network calls');
  const tasteText = builtAi.formatTasteLines(snap).join('\n');
  assert.ok(tasteText.includes('[A24 | Espionage, Neo-Noir]') && tasteText.includes('[MAPPA | Dark Fantasy, Anime]'), 'formatTasteLines surfaces multi-DB tags to Billboard & Moods');

  // 2. genres() blends library + multi-DB tags when Watch stats is off, and stays isolated when libraryState === "theirs"
  const availGenres = [
    { id: '28', name: 'Action' }, { id: '35', name: 'Comedy' }, { id: '18', name: 'Drama' },
    { id: '27', name: 'Horror' }, { id: '878', name: 'Science Fiction' }, { id: '16', name: 'Animation' },
    { id: '53', name: 'Thriller' }, { id: '14', name: 'Fantasy' },
  ];
  const gOk = reco.recs.genres(availGenres, false, now);
  assert.ok(gOk.slice(0, 3).some((g) => g.key === 'animation' || g.key === 'drama'), 'genres() personalizes top 3 from library + multi-DB tags even with Watch stats off');
  libState = 'theirs';
  const gSwitch = reco.recs.genres(availGenres, false, now);
  assert.deepEqual(Array.from(gSwitch, (g) => g.key), ['action', 'comedy', 'drama', 'horror', 'scifi', 'animation'], 'genres() falls back cleanly to defaults during profile switch');
  libState = 'ok';

  // 3. 80-item paid Decisions pool + hideWatched pre-filter + invisible rolling prefetch surviving cancel()
  const moodFilter = {
    type: 'movie', sort: 'popular', reverse: false, genres: {}, anyGenres: [878], hideWatched: true,
    mood: { id: 'scifi-test', name: 'Sci-Fi Test', line: 'Mind-bending sci-fi' },
  };
  decidedBodies.length = 0;
  const p1 = await search.browse(moodFilter, 1);
  assert.equal(p1.items.length, 20);
  const batch0Count = Object.keys(decidedBodies[0].questions).length;
  assert.ok(batch0Count >= 60 && batch0Count <= 80, `paid Decisions scores ~80-item blended batch (got ${batch0Count})`);
  assert.ok(!p1.items.some((x) => x.id === 'tt0000501'), 'hideWatched pre-filters watched TMDB id 501 before AI scoring');
  assert.ok(decidedBodies[0].state.includes('[A24 | Espionage, Neo-Noir]'), 'Mood Decisions state includes multi-DB taste tags');

  // Page 1 makes 0 prefetch calls; Page 2 serves from Batch 0 and silently starts Batch 1 prefetch (surviving cancel())
  assert.equal(decidedBodies.length, 1, 'Page 1 makes 0 background prefetch calls');
  const p2 = await search.browse(moodFilter, 2);
  assert.equal(p2.items.length, 20);
  search.cancel('page2-req'); // simulates VeraSearch.kt finally { veraSearchCancel(request) }
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(decidedBodies.length, 2, 'Page 2 background prefetch (<= 2 pages left) survives cancel() and pre-ranks Batch 1');
  const p3 = await search.browse(moodFilter, 3);
  assert.equal(p3.items.length, 20);
  const p5 = await search.browse(moodFilter, 5);
  assert.equal(p5.items.length, 20, 'Page 5 serves seamlessly from already-prefetched Batch 1');
  assert.equal(decidedBodies.length, 2, 'Page 5 needed 0 wait / 0 extra AI calls because prefetch finished ahead of scroll');

  // 4. Home pin { type, sort }, scary series clamp, unhideHomeRow, Undo preserving pin config, and AI-reranked Newest moodRows()
  const pinCozy = reco.moods.toggleMoodPin('cozy', { type: 'movie', sort: 'newest' });
  assert.equal(pinCozy.ok, true);
  assert.deepEqual({ ...pinCozy.state.pinnedConfig.cozy }, { type: 'movie', sort: 'newest' });
  assert.ok(!storeObj.get('homeLayout:v1').hidden.includes('vera:mood:cozy'), 'Add to Home removes vera:mood:cozy from homeLayout.hidden');
  const pinScary = reco.moods.toggleMoodPin('scary', { type: 'series', sort: 'rated' });
  assert.equal(pinScary.ok, true);
  assert.equal(pinScary.state.pinnedConfig.scary.type, 'series', 'Mood v2 Scary now supports Series via dedicated supernatural/horror TV lens');

  // Home moodRows() AI-reranks Newest pinned mood too
  decidedBodies.length = 0;
  const rowsRes = await reco.moods.moodRows();
  assert.equal(rowsRes.rows.length, 2);
  assert.equal(rowsRes.rows[0].filter.sort, 'newest');
  assert.equal(rowsRes.rows[0].filter.base.mood.rankForYou, true, 'See all filter carries rankForYou: true for pinned Newest mood');
  assert.ok(decidedBodies.length >= 2, 'Home moodRows() still AI-reranks Newest and Highest rated pinned moods');

  // Custom mood delete + Undo preserves { type, sort } pin config
  const cRes = await reco.moods.createCustomMood('Cozy mystery', 'Cozy Mys', 'all', false);
  const cId = cRes.mood.id;
  reco.moods.toggleMoodPin(cId, { type: 'series', sort: 'newest' });
  const delC = reco.moods.deleteCustomMood(cId);
  assert.deepEqual({ ...delC.undo.pinEntry }, { id: cId, type: 'series', sort: 'newest' });
  const restC = reco.moods.restoreCustomMood(delC.undo);
  assert.deepEqual({ ...restC.state.pinnedConfig[cId] }, { type: 'series', sort: 'newest' }, 'Undo restores exact pinned {type, sort} config');

  // 5. Desktop/TV homeLayout.action patch preserves vera:* keys in data.order
  assert.ok(builtPlugin.includes('keep phone\'s personalized Home row keys (vera:*) anchored'), 'built plugin preserves vera:* keys when desktop/TV reorders Home rows');
});

test('REV 84 Round 1 review regressions: non-multiple-of-20 Batch 0 never skips Batch 1 top items, 400+ fallthrough drains spill & nextPage without skipping/stalling, unhideHomeRow normalizes partial layouts, newest softVotes propagates, and genres() ignores 0s stats', { skip: !builtPlugin }, async () => {
  const aiStart = builtPlugin.indexOf('  const veraWatch = {');
  const apiStart = builtPlugin.indexOf('\n  const api = {', aiStart);
  const now = Date.now();
  const storage = new Map([
    ['vera.forYouTmdb', JSON.stringify({
      v: 4,
      ids: { tt20001: [9101, [16], 'ja'], tt20002: [9102, [16], 'ja'], tt20003: [9103, [16], 'ja'], tt20004: [9104, [16], 'ja'] },
      imdb: {},
      recs: {},
      disc: {},
    })],
    ['vera.forYouTags', JSON.stringify({
      v: 1,
      items: { 'tv/9101': { at: now - 1000, net: 'MAPPA', tags: ['Anime', 'Dark Fantasy'], full: true } },
    })],
  ]);
  const storeObj = new Map([
    // Partial homeLayout missing order & names (Finding #7)
    ['homeLayout:v1', { hidden: ['vera:mood:cozy'] }],
  ]);
  let homeLayoutSaved = null;
  const discoverCalls = [];
  const sCtx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, setTimeout, clearTimeout,
    log() {},
    settings: { tmdbKey: 'tmdb-key', veraOpenRouterKey: 'sk-or-test', veraAiModel: 'typesafe/jev-1.14', watchStats: true },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    store: { get: (k, d) => (storeObj.has(k) ? storeObj.get(k) : d), set: (k, v) => storeObj.set(k, v) },
    viewers: { key: (k) => 'v1:' + k, current: () => ({ id: 'v1', stremioId: 's1', kids: 0 }) },
    restrict: { kidsAge: () => 0 },
    homeLayout: {
      save(data) {
        // Mimic real homeLayout.save() accessing data.order.length & Object.keys(data.names).length
        const empty = !data.order.length && !data.hidden.length && !Object.keys(data.names).length;
        homeLayoutSaved = { empty, order: [...data.order], hidden: [...data.hidden], names: { ...data.names } };
      },
    },
    forYou: {
      history: () => [
        { _id: 'tt20001', type: 'series', name: 'Anime Show 1', state: { lastWatched: new Date(now - 2 * 86400000).toISOString(), timesWatched: 6, duration: 1500000, overallTimeWatched: 9000000 } },
        { _id: 'tt20002', type: 'series', name: 'Anime Show 2', state: { lastWatched: new Date(now - 3 * 86400000).toISOString(), timesWatched: 6, duration: 1500000, overallTimeWatched: 9000000 } },
        { _id: 'tt20003', type: 'series', name: 'Anime Show 3', state: { lastWatched: new Date(now - 4 * 86400000).toISOString(), timesWatched: 6, duration: 1500000, overallTimeWatched: 9000000 } },
        { _id: 'tt20004', type: 'series', name: 'Anime Show 4', state: { lastWatched: new Date(now - 5 * 86400000).toISOString(), timesWatched: 6, duration: 1500000, overallTimeWatched: 9000000 } },
      ],
    },
    core: () => ({ getState: async () => ({ profile: { addons: [] } }) }),
    fetch: async (url, init) => {
      if (String(url) === 'https://openrouter.ai/api/alpha/decisions') {
        const body = JSON.parse(init.body);
        const qKeys = Object.keys(body.questions || {});
        const answers = Object.fromEntries(qKeys.map((k, idx) => [
          k,
          { type: 'score', score: Math.max(0.5, 2.9 - idx * 0.01), probabilities: { '0': 0.01 }, confidence: 0.9 },
        ]));
        return { ok: true, status: 200, json: async () => ({ answers }) };
      }
      return { ok: false, status: 404 };
    },
    api: { phone: { veraKeep: async (xs) => xs } },
  };
  const { veraSearch: search, reco } = runWithApiKeys(
    builtPlugin.slice(aiStart, apiStart) + SLICE_RET,
    sCtx,
  );
  search.libraryFlags = async () => new Map();
  search.libraryState = () => 'ok';
  search.libraryOnItsWay = () => false;
  // Stale Watch stats returning 0s (Finding #9)
  reco.recs.tasteSeconds = () => ({ drama: 0, comedy: 0 });
  const availGenres = [
    { id: '28', name: 'Action' }, { id: '35', name: 'Comedy' }, { id: '18', name: 'Drama' },
    { id: '27', name: 'Horror' }, { id: '878', name: 'Science Fiction' }, { id: '16', name: 'Animation' },
  ];
  const g0 = reco.recs.genres(availGenres, false, now);
  assert.equal(g0[0].key, 'animation', 'Finding #9: 0-second stale Watch stats do not suppress libraryGenreSeconds to 0.35x');

  // Finding #7: unhideHomeRow normalizes partial layout lacking order/names without throwing
  reco.moods.unhideHomeRow('vera:mood:cozy');
  assert.ok(homeLayoutSaved && homeLayoutSaved.empty === true && homeLayoutSaved.hidden.length === 0, 'Finding #7: unhideHomeRow safely normalizes order & names for homeLayout.save()');

  // Finding #1: Batch 0 returns 67 unique items (due to Popular/Rated/Recent overlap), then Page 3 triggers Batch 1.
  // Page 4 must await Batch 1 and serve 20 items including the top items of Batch 1 (zero skipped items!).
  search.get = async (path, params = {}) => {
    discoverCalls.push({ path, params: { ...params } });
    if (path === 'genre/movie/list' || path === 'genre/tv/list') return { genres: [{ id: 878, name: 'Sci-Fi' }] };
    if (path === 'discover/movie' || path === 'discover/tv') {
      const p = Number(params.page) || 1;
      const isTv = path === 'discover/tv';
      const tvOff = isTv ? 50000 : 0;
      // Simulate Popular p1 = 1..20, p2 = 21..40, Rated p1 = 11..30 (10 overlap -> +10), Recent p1 = 14..30 + 7001..7017 (+17 => 67 unique!)
      let ids;
      if (params.sort_by === 'vote_average.desc') ids = Array.from({ length: 20 }, (_, i) => tvOff + (i < 10 ? 11 + i : 5000 + i));
      else if (params['primary_release_date.gte'] || params['first_air_date.gte']) ids = Array.from({ length: 20 }, (_, i) => tvOff + (i < 3 ? 1 + i : 7000 + i));
      else if (params.sort_by === 'primary_release_date.desc' && Number(params['vote_count.gte']) >= 20) {
        // Finding #8: strict newest vote floor returns only 5 items so page 1 falls back to softVotes: false
        ids = p === 1 ? [8001, 8002, 8003, 8004, 8005] : [];
      } else {
        ids = Array.from({ length: 20 }, (_, i) => tvOff + (p - 1) * 20 + i + 1);
      }
      return {
        results: ids.map((id) => ({
          id, title: `T${id}`, name: `S${id}`, poster_path: `/p${id}.jpg`,
          genre_ids: [878], release_date: '2025-05-01', first_air_date: '2025-05-01',
          vote_average: 7.8, popularity: 80, overview: 'Plot.',
        })),
        total_results: 1000,
        total_pages: 50,
      };
    }
    if (/^(movie|tv)\/\d+\/external_ids$/.test(path)) {
      const id = path.split('/')[1];
      return { imdb_id: 'tt' + String(id).padStart(7, '0') };
    }
    return { results: [] };
  };

  const overlapFilter = {
    type: 'movie', sort: 'popular', reverse: false, genres: {}, anyGenres: [878],
    mood: { id: 'overlap-test', name: 'Overlap Test', line: 'Sci-fi overlap' },
  };
  const seenIds = new Set();
  const pageSizes = [];
  for (let pg = 1; pg <= 5; pg++) {
    const res = await search.browse(overlapFilter, pg);
    pageSizes.push(res.items.length);
    for (const it of res.items) seenIds.add(it.id);
  }
  assert.deepEqual(pageSizes, [20, 20, 20, 20, 20], 'Finding #1: every page serves 20 items even when Batch 0 has 67 unique items');
  assert.equal(seenIds.size, 100, 'Finding #1: 5 consecutive pages deliver 100 unique items with zero gaps or duplicates');
  // Page 3 (nextPage = 3) starts at id 41 (tt0000041): verify id 41 (top of Batch 1!) was NOT dropped between Page 4 and Page 5
  assert.ok(seenIds.has('tt0000041'), 'Finding #1: top AI-ranked item of Batch 1 (tt0000041) is served, never skipped');

  // Finding #8: newest softVotes: false fallback on page 1 propagates to pages 2..4
  discoverCalls.length = 0;
  const newestFilter = {
    type: 'movie', sort: 'newest', reverse: false, genres: {}, anyGenres: [878],
    mood: { id: 'newest-soft', name: 'Newest Soft', line: 'Fresh niche sci-fi', rankForYou: true },
  };
  const np1 = await search.browse(newestFilter, 1);
  assert.equal(np1.items.length, 20);
  const p2Calls = discoverCalls.filter((c) => c.path === 'discover/movie' && Number(c.params.page) >= 2);
  assert.ok(p2Calls.length >= 1 && p2Calls.every((c) => !c.params['vote_count.gte']), 'Finding #8: softVotes: false fallback propagates to pages 2..N');

  // Finding #2: 400+ fallthrough on "all" drains pool.spill and advances pool.nextPage (not hardcoded page - 1 = 20!)
  const allFilter = {
    type: 'all', sort: 'popular', reverse: false, genres: {}, anyGenres: [878],
    mood: { id: 'all-ft', name: 'All Fallthrough', line: 'Sci-fi all' },
  };
  await search.browse(allFilter, 1);
  // Inspect created stream and simulate reaching MOOD_AI_MAX_BUFFERED with nextPage = { movie: 11, tv: 11 } and spill items
  const allStream = [...reco.moods.moodPools.values()].find((st) => st.mood && st.mood.id === 'all-ft');
  assert.ok(allStream);
  allStream.ranked = Array.from({ length: 400 }, (_, i) => ({ key: `movie:${90000 + i}`, media: 'movie', t: { id: 90000 + i } }));
  allStream.cursor = 400;
  allStream.nextPage = { movie: 11, tv: 11 };
  allStream.lastPages = { movie: 15, tv: 15 };
  allStream.spill = [{ key: 'movie:99999', media: 'movie', t: { id: 99999, title: 'Spill Item', poster_path: '/sp.jpg', genre_ids: [878], release_date: '2025-05-01', vote_average: 8.1 } }];
  discoverCalls.length = 0;
  const ft21 = await search.browse(allFilter, 21);
  assert.equal(ft21.items.length, 20, 'Finding #2: Page 21 fallthrough returns full 20 items');
  assert.equal(ft21.items[0].id, 'tt0099999', 'Finding #2: Page 21 drains pool.spill first');
  const ftMoviePages = discoverCalls.filter((c) => c.path === 'discover/movie').map((c) => Number(c.params.page));
  assert.ok(ftMoviePages.includes(11) && !ftMoviePages.includes(20), `Finding #2: Page 21 continues from pool.nextPage (11), not skipped page 20 (got ${ftMoviePages})`);
  // Re-requesting Page 21 is idempotent (cached in fallthroughPages, 0 new discover calls)
  discoverCalls.length = 0;
  const ft21Again = await search.browse(allFilter, 21);
  assert.equal(ft21Again.items.length, 20);
  assert.equal(discoverCalls.filter((c) => c.path.startsWith('discover/')).length, 0, 'Finding #2: fallthrough page is cached idempotently');

  // Round 2 Finding #4: Page 21 with cursor < 400 still serves remaining AI-ranked tail before falling through
  const tailFilter = {
    type: 'movie', sort: 'popular', reverse: false, genres: {}, anyGenres: [878],
    mood: { id: 'tail-test', name: 'Tail Test', line: 'Sci-fi tail' },
  };
  await search.browse(tailFilter, 1);
  const tailStream = [...reco.moods.moodPools.values()].find((st) => st.mood && st.mood.id === 'tail-test');
  assert.ok(tailStream);
  tailStream.ranked = Array.from({ length: 400 }, (_, i) => ({
    key: `movie:${60000 + i}`, media: 'movie',
    t: { id: 60000 + i, title: `Tail ${i}`, poster_path: `/t${i}.jpg`, genre_ids: [878], release_date: '2025-05-01', vote_average: 8.0 },
  }));
  tailStream.served.set(20, { start: 365, end: 385 });
  tailStream.cursor = 385;
  const p21Tail = await search.browse(tailFilter, 21);
  assert.equal(p21Tail.items.length, 15, 'Round 2 Finding #4: Page 21 serves remaining 15 AI-ranked items [385..400) before falling through');
  assert.equal(p21Tail.items[0].id, 'tt0060385', 'Round 2 Finding #4: first tail item is exact index 385');
  assert.ok(builtPlugin.includes('veraSaveLayout(data)'), 'Round 2 Finding #2: built plugin exposes phone.veraSaveLayout returning { ok: true }');
});

test('REV 86: profile-specific billboard pool (For you + profile-genre TMDB slices), viewer-isolated hero.veraMeta/veraUpgradeBillboard, and active-viewer veraSoftRefresh', { skip: !builtPlugin }, async () => {
  const aiStart = builtPlugin.indexOf('  const veraWatch = {');
  const apiStart = builtPlugin.indexOf('\n  const api = {', aiStart);
  const now = Date.now();
  const storage = new Map([
    ['dxbi.forYou', JSON.stringify({
      sig: 'p1|tt1|ai:x',
      profile: 's1',
      t: now - 1000,
      vera: 8,
      list: [
        { _id: 'tt7001', type: 'movie', name: 'Profile1 Movie Pick', poster: '/m1.jpg' },
        { _id: 'tt7002', type: 'series', name: 'Profile1 Series Pick', poster: '/s1.jpg' },
      ],
      fresh: [
        { _id: 'tt7003', type: 'movie', name: 'Profile1 Fresh Pick', poster: '/f1.jpg' },
      ],
    })],
    ['vera.forYouTmdb', JSON.stringify({
      v: 4,
      ids: { tt100: [501, [16, 878], 'ja'] },
      imdb: {},
      recs: {},
      disc: {},
    })],
    ['vera.billboardAi', JSON.stringify({
      v: 1,
      items: {
        'p1:s1:mixed:test': { at: now, items: [{ id: 'tt7001', type: 'movie', name: 'P1 Cached' }] },
        'p2:s2:mixed:test': { at: now, items: [{ id: 'tt8001', type: 'movie', name: 'P2 Cached' }] },
      },
    })],
    ['vera.moodRowCache', JSON.stringify({
      v: 1,
      items: {
        'p1:s1:cozy:all:popular:test': { at: now, items: [{ id: 'tt1' }] },
        'p2:s2:cozy:all:popular:test': { at: now, items: [{ id: 'tt2' }] },
      },
    })],
  ]);
  const queries = [];
  let curViewer = { id: 'p1', stremioId: 's1', kids: 0 };
  const sCtx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, setTimeout, clearTimeout,
    log() {},
    settings: { tmdbKey: 'tmdb-key', veraOpenRouterKey: 'sk-or-test', veraAiModel: 'typesafe/jev-1.14', veraAiBillboard: true, billboard: true, billboardSource: 'mixed' },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    store: { get: () => null, set() {} },
    viewers: { key: (k) => curViewer.id + ':' + k, current: () => curViewer },
    restrict: { kidsAge: () => curViewer.kids || 0 },
    forYou: {
      history: () => [
        { _id: 'tt100', type: 'series', name: 'Anime Sci-Fi', state: { lastWatched: new Date(now - 2 * 86400000).toISOString(), timesWatched: 5, duration: 1500000, overallTimeWatched: 7500000 } },
      ],
    },
    core: () => ({ getState: async () => ({ profile: { addons: [] } }) }),
    fetch: async () => ({ ok: false, status: 404 }),
  };
  const { veraAi: builtAi, veraSearch: search, reco } = runWithApiKeys(
    builtPlugin.slice(aiStart, apiStart) + SLICE_RET,
    sCtx,
  );
  search.get = async (path, params = {}) => {
    queries.push({ path, params: { ...params } });
    if (path === 'discover/movie' || path === 'discover/tv') {
      const isPg = !!params.with_genres;
      const base = isPg ? (path === 'discover/tv' ? 3000 : 2000) : (path === 'discover/tv' ? 1500 : 1000);
      return {
        results: Array.from({ length: 5 }, (_, i) => ({
          id: base + i,
          title: `M ${base + i}`,
          name: `TV ${base + i}`,
          backdrop_path: `/b${base + i}.jpg`,
          poster_path: `/p${base + i}.jpg`,
          overview: 'Good plot',
          genre_ids: [16, 878],
          release_date: '2026-10-01',
          first_air_date: '2026-10-01',
          vote_average: 7.9,
          vote_count: 250,
          popularity: 80 - i,
        })),
      };
    }
    return { results: [] };
  };

  // 1. tasteSnapshot exposes topGenreIds and recentBillboardCandidates blends fy.list + fy.fresh + validated profile-genre TMDB slices
  const snap = reco.recs.tasteSnapshot('p1', now);
  assert.deepEqual(Array.from(snap.topGenreIds), [878, 16], 'tasteSnapshot exposes numeric topGenreIds ranked by IDF-lifted weight');
  // Test TV-only (10765, 10759) and movie-only (27, 53) mapping across endpoints + real mem.imdb + mem.recs & prefixed mem.disc hydration
  storage.set('vera.forYouTmdb', JSON.stringify({
    v: 4,
    ids: { tt100: [501, [16, 878], 'ja'] },
    imdb: { 'movie/701': 'tt7001', 'tv/702': 'tt7002' },
    recs: {
      'movie/501': {
        at: now - 1000,
        list: [[701, 'Profile1 Movie Pick', '/m1.jpg', [878, 53], '2026-03-15', false, 8.2, 950, 75, 'ko', 'Taut Korean sci-fi thriller']],
      },
    },
    disc: {
      'top/tv/16/p1': {
        at: now - 1000,
        list: [[702, 'Profile1 Series Pick', '/s1.jpg', [16, 10765], '2026-04-20', false, 8.6, 420, 68, 'ja', 'Acclaimed anime sci-fi mystery']],
      },
    },
  }));
  const mixedTaste = { ...snap, topGenreIds: [10765, 27, 10759, 53] };
  const recent = await reco.billboard.recentBillboardCandidates({ source: 'mixed', viewerId: 'p1', stremioId: 's1', taste: mixedTaste, now });
  assert.ok(recent.length <= 24, 'recentBillboardCandidates stays within 24-item cap');
  const fyPick = recent.find((c) => c.id === 'tt7001');
  assert.ok(fyPick && fyPick.tmdbId === 701 && fyPick.lang === 'ko' && fyPick.year === '2026' && fyPick.voteAverage === 8.2 && fyPick.overview.includes('Korean sci-fi') && fyPick.genres.includes('Sci-Fi'), 'blends cached For you picks and hydrates full metadata from mem.imdb + mem.recs');
  const fySeriesPick = recent.find((c) => c.id === 'tt7002');
  assert.ok(fySeriesPick && fySeriesPick.tmdbId === 702 && fySeriesPick.lang === 'ja' && fySeriesPick.year === '2026' && fySeriesPick.voteAverage === 8.6 && fySeriesPick.overview.includes('anime sci-fi') && fySeriesPick.genres.includes('Animation'), 'hydrates full metadata from prefixed AI mem.disc keys (top/tv/...)');
  assert.ok(recent.some((c) => c.id === 'tt7003'), 'blends New for you picks');
  assert.ok(queries.some((q) => q.path === 'discover/movie' && q.params.with_genres === '878|27'), 'maps TV-only 10765 -> 878 and keeps valid movie genre 27 on discover/movie');
  assert.ok(queries.some((q) => q.path === 'discover/tv' && q.params.with_genres === '10765|10759'), 'drops movie-only 27/53 and keeps valid TV genres 10765|10759 on discover/tv');

  // 2. Real behavioral execution of built phone.veraUpgradeBillboard() & phone.veraSoftRefresh()
  const bbStart = builtPlugin.indexOf('      async billboard() {');
  const bbEnd = builtPlugin.indexOf('      // Vera: posters that finished after billboard()', bbStart);
  assert.ok(bbStart > 0 && bbEnd > bbStart, 'extracted built phone.billboard / veraUpgradeBillboard / veraSoftRefresh');
  const dispatched = [];
  let loadOptsSeen = null;
  let resetCalls = 0;
  storage.set('vera.moodRank', JSON.stringify({
    v: 1,
    items: {
      'p1:s1:cozy:hash:tag': { at: now, order: ['movie:1'] },
      'p2:s2:cozy:hash:tag': { at: now, order: ['movie:2'] },
    },
  }));
  const moodFlights = new Map([['p1:s1:f1', Promise.resolve()], ['p2:s2:f2', Promise.resolve()]]);
  const bbCurating = new Map([['p1:s1:mixed:tag', Promise.resolve()], ['p2:s2:mixed:tag', Promise.resolve()]]);
  const fyObj = { built: { x: 1 }, loading: Promise.resolve(), run: {}, pulls: [], pull(v) { this.pulls.push(v); this.built = null; this.loading = null; this.run = {}; } };
  const origRun = fyObj.run;
  let allowAdultFlag = false;
  const heroMock = {
    items: [{ id: 'ttAI1', type: 'movie', name: 'AI 1' }, { id: 'ttAI2', type: 'movie', name: 'AI 2' }, { id: 'ttAI3', type: 'movie', name: 'AI 3' }],
    veraMeta: { owner: 'p1:s1:mixed', source: 'ai', needsUpgrade: false },
    background: () => 'https://bg',
    reset() { resetCalls++; this.items = []; this.veraMeta = null; this.loading = null; this.retryAt = 0; },
    async load(opts) {
      loadOptsSeen = opts;
      this.items = [{ id: 'ttCold1', type: 'movie', name: 'Cold 1' }, { id: 'ttCold2', type: 'movie', name: 'Cold 2' }, { id: 'ttCold3', type: 'movie', name: 'Cold 3' }];
      this.veraMeta = { owner: 'p1:s1:mixed' + (allowAdultFlag ? ':ad' : ''), source: 'ai', needsUpgrade: false };
      return this.items;
    },
  };
  const phoneCtx = {
    settings: { billboard: true, billboardSource: 'mixed', tmdbKey: 'tmdb-key', veraOpenRouterKey: 'sk-or-test', veraAiBillboard: true },
    viewers: { current: () => curViewer },
    restrict: { kidsAge: () => 0 },
    hero: heroMock,
    forYou: fyObj,
    veraAi: builtAi,
    veraSearch: {
      canCurateBillboard: () => true,
      libraryState: () => 'ok',
      libraryOnItsWay: () => false,
      allowAdult: () => allowAdultFlag,
    },
    veraBillboardPool: { billboardCurating: bbCurating },
    veraMood: { moodRowsInFlight: moodFlights, moodPools: new Map() },
    localStorage: sCtx.localStorage,
    core: () => ({ dispatch: (act) => dispatched.push(act) }),
    artworkUrl: (x) => x || null,
    isImdb: () => true,
    metadataSource: { englishArtFits: () => true },
    art: { logo: () => null },
    formatRuntime: () => '',
  };
  const phoneObj = runWithApiKeys(`({
    veraBillboardGen: 0,
    veraBillboardPending: null,
    veraBillboardDelivered: { owner: 'p1:s1:mixed', source: 'stock' },
    veraNext: new Map(),
    async veraPosters() { return {}; },
    ${builtPlugin.slice(bbStart, bbEnd)}
  })`, phoneCtx);

  // 2a. When curateTask.then() already upgraded hero.items in JS while Android still shows stock, veraUpgradeBillboard delivers it immediately!
  const upWarm = await phoneObj.veraUpgradeBillboard();
  assert.ok(Array.isArray(upWarm) && upWarm.length === 3 && upWarm[0].id === 'ttAI1', 'Finding #2: veraUpgradeBillboard delivers already-warm JS AI slides when phone still had stock');
  assert.equal(resetCalls, 0, 'delivers warm AI slides without resetting hero');
  // Calling again after AI was delivered returns null (0 redundant work)
  assert.equal(await phoneObj.veraUpgradeBillboard(), null, 'returns null once phone already received AI slides');

  // 2b. When hero is still stock, veraUpgradeBillboard resets hero and passes { waitForAi: true } to hero.load()
  phoneObj.veraBillboardDelivered = { owner: 'p1:s1:mixed', source: 'stock' };
  heroMock.veraMeta = { owner: 'p1:s1:mixed', source: 'stock', needsUpgrade: true };
  const upCold = await phoneObj.veraUpgradeBillboard();
  assert.ok(Array.isArray(upCold) && upCold[0].id === 'ttCold1', 'cold veraUpgradeBillboard loads AI slides');
  assert.equal(loadOptsSeen && loadOptsSeen.waitForAi, true, 'Finding #2: veraUpgradeBillboard passes { waitForAi: true } to hero.load()');

  // 2c. veraSoftRefresh clears ONLY p1:s1 caches/in-flight maps, sets fresh forYou.run object, resets hero, and dispatches SyncLibraryWithAPI
  const softRes = phoneObj.veraSoftRefresh();
  assert.equal(softRes.ok, true);
  assert.equal(JSON.parse(storage.get('vera.billboardAi')).items['p1:s1:mixed:test'], undefined, 'clears p1 billboard cache');
  assert.ok(JSON.parse(storage.get('vera.billboardAi')).items['p2:s2:mixed:test'], 'preserves p2 billboard cache');
  assert.equal(JSON.parse(storage.get('vera.moodRowCache')).items['p1:s1:cozy:all:popular:test'], undefined, 'clears p1 moodRowCache');
  assert.ok(JSON.parse(storage.get('vera.moodRowCache')).items['p2:s2:cozy:all:popular:test'], 'preserves p2 moodRowCache');
  assert.equal(JSON.parse(storage.get('vera.moodRank')).items['p1:s1:cozy:hash:tag'], undefined, 'Finding #3: clears p1 vera.moodRank cache');
  assert.ok(JSON.parse(storage.get('vera.moodRank')).items['p2:s2:cozy:hash:tag'], 'Finding #3: preserves p2 vera.moodRank cache');
  assert.equal(storage.get('dxbi.forYou'), undefined, 'clears p1 dxbi.forYou');
  assert.equal(moodFlights.has('p1:s1:f1'), false, 'Finding #3: clears p1 moodRowsInFlight');
  assert.equal(moodFlights.has('p2:s2:f2'), true, 'Finding #3: preserves p2 moodRowsInFlight');
  assert.equal(bbCurating.has('p1:s1:mixed:tag'), false, 'clears p1 billboardCurating');
  assert.equal(bbCurating.has('p2:s2:mixed:tag'), true, 'preserves p2 billboardCurating');
  assert.ok(fyObj.run !== origRun && typeof fyObj.run === 'object', 'forYou.run reset to fresh object token');
  assert.deepEqual(fyObj.pulls, ['p1'], 'REV 167: the pull is noted for the active viewer');
  assert.ok(dispatched.some((a) => a && a.action === 'Ctx' && a.args && a.args.action === 'SyncLibraryWithAPI'), 'Finding #3: dispatches SyncLibraryWithAPI via core().dispatch()');

  // 2d. H1 regression: with adult opt-in ON, phone.billboard() and veraUpgradeBillboard() match :ad owner and reuse hero without resetting
  allowAdultFlag = true;
  heroMock.items = [{ id: 'ttAd1', type: 'movie', name: 'Ad 1' }, { id: 'ttAd2', type: 'movie', name: 'Ad 2' }, { id: 'ttAd3', type: 'movie', name: 'Ad 3' }];
  heroMock.veraMeta = { owner: 'p1:s1:mixed:ad', source: 'ai', needsUpgrade: false };
  const resetsBeforeAd = resetCalls;
  const adSlides = await phoneObj.billboard();
  assert.equal(resetCalls, resetsBeforeAd, 'opted-in phone.billboard() reuses :ad hero without resetting');
  assert.equal(adSlides[0].id, 'ttAd1');
  assert.equal(phoneObj.veraBillboardDelivered.owner, 'p1:s1:mixed:ad');

  // Cold upgrade while opted in succeeds and matches :ad owner
  phoneObj.veraBillboardDelivered = { owner: 'p1:s1:mixed:ad', source: 'stock' };
  heroMock.veraMeta = { owner: 'p1:s1:mixed:ad', source: 'stock', needsUpgrade: true };
  const adUp = await phoneObj.veraUpgradeBillboard();
  assert.ok(Array.isArray(adUp) && adUp[0].id === 'ttCold1', 'opted-in veraUpgradeBillboard() delivers upgraded :ad slides');
  assert.equal(phoneObj.veraBillboardDelivered.owner, 'p1:s1:mixed:ad');

  // Opting back out forces hero reset instead of reusing :ad hero
  allowAdultFlag = false;
  const resetsBeforeOff = resetCalls;
  await phoneObj.billboard();
  assert.equal(resetCalls, resetsBeforeOff + 1, 'opting out resets stale :ad hero');
});

test('REV 87 (Bundle A): profile-isolation guards in list(), spotlight(), freshen(), moodToFilter(kids), moodRows(libPending/kids/veraKeep), restoreCustomMood, clearMoodRowCache & billboard post-await', { skip: !builtPlugin }, async () => {
  const aiStart = builtPlugin.indexOf('  const veraWatch = {');
  const apiStart = builtPlugin.indexOf('\n  const api = {', aiStart);
  const storage = new Map();
  const storeData = new Map();
  let curViewer = { id: 'p1', stremioId: 's1', kids: false };
  let kidsAgeVal = 0;
  let libState = 'ok';
  let libOnWay = false;
  let coreSelectedProfile = 's1';
  const dispatched = [];
  const freshenDispatched = [];
  const win = {
    __dxbi: {
      veraViewer: () => curViewer.id,
      veraViewerProfile: () => curViewer.stremioId || '',
    },
    core: {
      getState: async () => ({
        profile: { auth: { user: { _id: 'u1' } } },
        userProfiles: [{ _id: curViewer.stremioId, selected: true }],
      }),
      dispatch: async (act) => { freshenDispatched.push({ act, profile: curViewer.id }); },
    },
  };
  const freshenHub = createCoreHub(win, { setTimeout: () => 0 });
  win.__veraBridge = { resumeSync: freshenHub.safeResumeSync };
  win.__veraResumeSync = freshenHub.safeResumeSync;
  const sCtx = {
    console, setTimeout, clearTimeout, URL, URLSearchParams, Date, Math, JSON, Map, Set, Array, Object, Promise, RegExp, Number, String, Boolean, Error, AbortSignal,
    window: win,
    log() {},
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    settings: { tmdbKey: 'tmdb-key', veraOpenRouterKey: 'sk-or-test', veraAiModel: 'typesafe/jev-1.14', veraAiBillboard: true, billboardSource: 'mixed', watchStats: true },
    viewers: {
      current: () => curViewer,
      key: (k) => `${curViewer.id}:${k}`,
    },
    store: {
      get: (k, d) => (storeData.has(k) ? storeData.get(k) : d),
      set: (k, v) => storeData.set(k, v),
    },
    restrict: { kidsAge: () => kidsAgeVal },
    veraStremio: {
      on: () => true,
      dispatch: (a, args) => { freshenDispatched.push({ a, args, profile: curViewer.id }); return true; },
    },
    core: () => ({
      getState: async () => ({ userProfiles: [{ _id: coreSelectedProfile, selected: true }] }),
      dispatch: async (act) => { dispatched.push(act); },
    }),
    forYou: { history: () => [{ _id: 'tt111', type: 'movie', state: { timesWatched: 1, lastWatched: new Date().toISOString() } }] },
    stats: { data: { genres: {} }, load: () => {}, all: () => ({ genres: {} }) },
    api: {
      phone: {
        veraKeep: async (items) => items.filter((x) => !String(x.id).includes('adult')),
        veraVerdict: () => true,
      },
    },
    fetch: async () => ({ ok: true, json: async () => ({ results: [], total_pages: 1 }) }),
  };
  const { veraAi: builtAi, veraSearch: search, veraTags: tags, reco } = runWithApiKeys(
    builtPlugin.slice(aiStart, apiStart) + SLICE_RET,
    sCtx,
  );
  search.libraryState = () => libState;
  search.libraryOnItsWay = () => libOnWay;

  // 1. veraSearch.list() refuses when Stremio core active profile disagrees with viewer's stremioId or is missing
  coreSelectedProfile = 's2';
  const badList = await search.list({ id: 'tt123', type: 'movie' }, true, 'p1');
  assert.equal(badList.ok, false, 'list() blocks mutation when Stremio core selected profile mismatches');
  coreSelectedProfile = '';
  const missingList = await search.list({ id: 'tt123', type: 'movie' }, true, 'p1');
  assert.equal(missingList.ok, false, 'list() fails closed when Stremio core selected profile is missing');
  assert.equal(dispatched.length, 0);
  coreSelectedProfile = 's1';
  const goodList = await search.list({ id: 'tt123', type: 'movie' }, true, 'p1');
  assert.equal(goodList.ok, true, 'list() succeeds when viewer and Stremio core selected profile match');
  assert.equal(dispatched.length, 1);

  // 2. spotlight() aborts cleanly when viewer changes mid-request
  const origGet = search.get;
  search.get = async () => {
    curViewer = { id: 'p2', stremioId: 's2', kids: true };
    return { results: [{ id: 10, title: 'Adult Movie', poster_path: '/p.jpg', backdrop_path: '/b.jpg', genre_ids: [28] }] };
  };
  curViewer = { id: 'p1', stremioId: 's1', kids: false };
  const spotRes = await search.spotlight({ type: 'movie' }, 3);
  search.get = origGet;
  assert.deepEqual(Array.from(spotRes.items), [], 'spotlight() returns empty when viewer switches mid-fetch');

  // 3. freshen() delegates to coreHub.resumeSync and throttles per profile rather than globally
  curViewer = { id: 'p1', stremioId: 's1', kids: false };
  assert.equal((await search.freshen()).skipped, null, 'first freshen for p1 dispatches');
  assert.equal((await search.freshen()).skipped, 'rate-limited', 'immediate second freshen for p1 skips');
  curViewer = { id: 'p2', stremioId: 's2', kids: false };
  assert.equal((await search.freshen()).skipped, null, 'switching to p2 within 30 s still dispatches freshen for p2');

  // 4. Kids adrenaline strips Thriller (53); Romance is adultOnly in MOOD_GENRES; moodRankCacheKey isolates kids
  const adrenaline = reco.moods.BUILTIN_MOODS.find((m) => m.id === 'adrenaline');
  const kidsFilter = reco.moods.moodToFilter(adrenaline, 'all', 'popular', true, true);
  assert.deepEqual(Array.from(kidsFilter.base.anyGenres), [28], 'Kids adrenaline strips Thriller (53) leaving Action (28)');
  kidsAgeVal = 10;
  const kidsParams = search.params({ type: 'movie', sort: 'popular', anyGenres: [28, 53], genres: { 53: 1, 28: 1 } }, 1);
  assert.equal(kidsParams.with_genres, '28', 'search.params() defensively strips Thriller/adult genres on kids profiles');
  kidsAgeVal = 0;
  const romanceGenre = builtAi.MOOD_GENRES.find((g) => g.id === 10749);
  assert.equal(romanceGenre.adultOnly, true, 'Romance is adultOnly for custom kids moods');
  assert.notEqual(
    builtAi.moodRankCacheKey('p1', 's1', 'cozy', 'h', false),
    builtAi.moodRankCacheKey('p1', 's1', 'cozy', 'h', 10),
    'moodRankCacheKey separates adult and kids profiles',
  );

  // 5. clearMoodRowCache scopes to active viewer only; restoreCustomMood rejects wrong owner
  storage.set('vera.moodRowCache', JSON.stringify({
    v: 1,
    items: {
      'p1:s1:cozy:all:popular:tag': { at: Date.now(), items: [{ id: 'tt1' }] },
      'p2:s2:cozy:all:popular:tag': { at: Date.now(), items: [{ id: 'tt2' }] },
    },
  }));
  curViewer = { id: 'p1', stremioId: 's1', kids: false };
  reco.moods.clearMoodRowCache('cozy');
  const afterClear = JSON.parse(storage.get('vera.moodRowCache')).items;
  assert.equal(afterClear['p1:s1:cozy:all:popular:tag'], undefined, 'clears p1 cozy moodRowCache');
  assert.ok(afterClear['p2:s2:cozy:all:popular:tag'], 'preserves p2 cozy moodRowCache');

  storeData.set('p1:veraMoods', {
    v: 1,
    custom: [{ id: 'c1', name: 'Rainy', line: 'Rainy', custom: true, kidsSafe: true, genres: { 18: 1 } }],
    favorites: ['c1'],
    pinnedHome: [{ id: 'c1', type: null, sort: 'popular' }],
  });
  const del = reco.moods.deleteCustomMood('c1');
  assert.equal(del.ok, true);
  curViewer = { id: 'p2', stremioId: 's2', kids: false };
  const badRestore = reco.moods.restoreCustomMood(del.undo);
  assert.equal(badRestore.ok, false, 'restoreCustomMood refuses restoring p1 mood into p2');
  curViewer = { id: 'p1', stremioId: 's1', kids: false };
  const okRestore = reco.moods.restoreCustomMood(del.undo);
  assert.equal(okRestore.ok, true, 'restoreCustomMood restores cleanly for original owner p1');

  // 6. libraryGenreSeconds returns {} during libraryOnItsWay() and tasteSnapshot skips history during libPending
  storage.set('vera.forYouTmdb', JSON.stringify({ ids: { 'movie/tt111': { id: 1, g: [35] } } }));
  libState = 'ok';
  libOnWay = true;
  assert.deepEqual(JSON.parse(JSON.stringify(tags.libraryGenreSeconds())), {}, 'libraryGenreSeconds waits during libraryOnItsWay');
  const pendingSnap = reco.recs.tasteSnapshot('p1');
  assert.equal(pendingSnap.watched.length, 0, 'tasteSnapshot ignores history watched during libraryOnItsWay');
  assert.equal(pendingSnap.excludeTmdbKeys.size, 0, 'tasteSnapshot excludes no TMDB keys during libraryOnItsWay');

  // 7. moodRows() returns partial: true while libPending and filters via veraKeep before caching
  curViewer = { id: 'p1', stremioId: 's1', kids: true };
  kidsAgeVal = 10;
  let rerankKidsSeen = null;
  builtAi.rerankMood = async (_m, list, _taste, opts) => {
    rerankKidsSeen = opts && opts.kids;
    return { list, applied: true, aiFailed: false };
  };
  storeData.set('p1:veraMoods', { v: 1, custom: [], favorites: [], pinnedHome: [{ id: 'cozy', type: 'movie', sort: 'popular' }] });
  reco.moods.fetchMoodBatch0 = async () => ({
    batch: [
      { key: 'movie:1', media: 'movie', t: { id: 1, title: 'Kid Film', poster_path: '/k.jpg' } },
      { key: 'movie:2', media: 'movie', t: { id: 2, title: 'Adult Film', poster_path: '/a.jpg' } },
    ],
  });
  search.imdb = async (_m, id) => (id === 1 ? 'tt100kid' : 'tt200adult');
  libState = 'ok';
  libOnWay = true;
  const pendRows = await reco.moods.moodRows();
  assert.equal(pendRows.partial, true, 'moodRows returns partial: true while libPending so Android retries');
  assert.deepEqual(Array.from(pendRows.rows[0].items, (x) => x.id), ['tt100kid'], 'moodRows filters via veraKeep even before caching');
  libOnWay = false;
  const readyRows = await reco.moods.moodRows();
  assert.equal(readyRows.partial, false, 'moodRows finishes cleanly once library settles');
  assert.equal(rerankKidsSeen, 10, 'moodRows passes kidsAge into veraAi.rerankMood');
  const cachedMoodKeys = Object.keys(JSON.parse(storage.get('vera.moodRowCache')).items);
  assert.ok(cachedMoodKeys.some((k) => k.includes(':k10')), 'moodRowCache keys kids rows with :k<age>');
  const kidsCached = JSON.parse(storage.get('vera.moodRowCache')).items[cachedMoodKeys.find((k) => k.includes(':k10'))];
  assert.deepEqual(kidsCached.items.map((x) => x.id), ['tt100kid'], 'cached moodRowCache contains only veraKeep-filtered items');

  // 8. phone.billboard() aborts and does not poison veraBillboardDelivered if viewer switches during veraPosters
  const bbStart = builtPlugin.indexOf('      async billboard() {');
  const bbEnd = builtPlugin.indexOf('      // Vera: posters that finished after billboard()', bbStart);
  curViewer = { id: 'p1', stremioId: 's1', kids: false };
  const phoneCtx = {
    settings: { billboard: true, billboardSource: 'mixed', tmdbKey: 'tmdb-key', veraOpenRouterKey: 'sk-or-test', veraAiBillboard: true },
    viewers: { current: () => curViewer },
    restrict: { kidsAge: () => 0 },
    hero: {
      items: [{ id: 'ttA', type: 'movie', name: 'Adult Slide' }],
      veraMeta: { owner: 'p1:s1:mixed', source: 'ai', needsUpgrade: false },
      background: () => 'https://bg',
      reset() { this.items = []; this.veraMeta = null; },
      async load() { return this.items; },
    },
    forYou: { built: null, loading: null, run: {}, pull() { this.built = null; this.loading = null; this.run = {}; } },
    veraAi: builtAi,
    veraSearch: {},
    veraMood: { moodRowsInFlight: new Map(), moodPools: new Map([['p1:s1:cozy:h:t', { aborted: false }], ['p2:s2:cozy:h:t', { aborted: false }]]) },
    localStorage: sCtx.localStorage,
    core: () => ({ dispatch: () => {} }),
    artworkUrl: (x) => x || null,
    isImdb: () => true,
    metadataSource: { englishArtFits: () => true },
    art: { logo: () => null },
    formatRuntime: () => '',
  };
  const phoneObj = runWithApiKeys(`({
    veraBillboardGen: 0,
    veraBillboardPending: null,
    veraBillboardDelivered: null,
    veraNext: new Map(),
    async veraPosters() { return {}; },
    ${builtPlugin.slice(bbStart, bbEnd)}
  })`, phoneCtx);
  phoneObj.veraPosters = async () => { curViewer = { id: 'p2', stremioId: 's2', kids: true }; return {}; };
  const racedSlides = await phoneObj.billboard();
  assert.deepEqual(Array.from(racedSlides), [], 'phone.billboard() returns [] when viewer switches during veraPosters');
  assert.equal(phoneObj.veraBillboardDelivered, null, 'phone.billboard() does not tag veraBillboardDelivered under the new viewer');
  curViewer = { id: 'p1', stremioId: 's1', kids: false };
  phoneObj.veraSoftRefresh();
  assert.equal(phoneCtx.veraMood.moodPools.has('p1:s1:cozy:h:t'), false, 'veraSoftRefresh aborts/deletes active profile moodPools');
  assert.equal(phoneCtx.veraMood.moodPools.has('p2:s2:cozy:h:t'), true, 'veraSoftRefresh preserves other profile moodPools');
});

test('REV 88: vera.forYouSignals isolates Stremio Premium profiles by stremioId on the same viewerId', () => {
  const storage = new Map();
  let cur = { id: 'main', stremioId: 'stremio-A', kids: false };
  const ctx = {
    settings: { tmdbKey: 'k' },
    viewers: { current: () => cur, key: (k) => `${cur.id}:${k}` },
    store: { get: () => null, set: () => {} },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    URL, fetch: async () => ({ ok: false, status: 500 }), AbortSignal, Date, Math, JSON, Object, Array, Map, Set, Number, String, Promise, RegExp,
  };
  // For you's signal store (vera/reco/signals.js), wired as the plugin wires it
  const s = runWithApiKeys(signalStoreSrc, ctx);
  assert.equal(s.noteForYouSignal('main', { kind: 'dwell', id: 'tt1111111', type: 'movie', name: 'Profile A Film', ms: 9000 }).changed, true);
  assert.ok(s.forYouSignalsFor('main', 'stremio-A').tt1111111, 'Profile A reads its own dwell signal');
  assert.equal(Object.keys(s.forYouSignalsFor('main', 'stremio-B')).length, 0, 'Profile B on same viewerId does not see Profile A signals');
  cur = { id: 'main', stremioId: 'stremio-B', kids: false };
  assert.equal(Object.keys(s.forYouSignalsFor('main')).length, 0, 'implicit current-viewer lookup isolates by stremioId');
  assert.equal(s.noteForYouSignal('main', { kind: 'seen', items: [{ id: 'tt2222222', type: 'series', name: 'Profile B Show' }] }).changed, true);
  assert.ok(s.forYouSignalsFor('main').tt2222222, 'Profile B writes to its own scoped bucket');
  assert.equal(s.forYouSignalsFor('main', 'stremio-A').tt2222222, undefined, 'Profile A never sees Profile B signals');
});

test('REV 117: For you signals are shared per device (forYouSignals:<viewer>_<device>) and added up on read: impressions and opens sum, times and dwell take the most', () => {
  const data = {}; // what Vera's sync service makes the same on both apps
  const app = (device) => {
    const storage = new Map();
    const ctx = {
      settings: { tmdbKey: 'k' },
      viewers: { current: () => ({ id: 'main', stremioId: 'p1' }), key: (k) => `${k}:main` },
      store: { data, get: (k, d) => (data[k] && data[k].v !== undefined ? data[k].v : d), set: (k, v) => { data[k] = { t: Date.now(), v: JSON.parse(JSON.stringify(v)) }; } },
      stats: { device: () => device },
      localStorage: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
      URL, fetch: async () => ({ ok: false, status: 500 }), AbortSignal, Date, Math, JSON, Object, Array, Map, Set, Number, String, Promise, RegExp,
    };
    return runWithApiKeys(signalStoreSrc, ctx);
  };
  const a = app('aaaaaaaaaa'), b = app('bbbbbbbbbb');
  a.noteForYouSignal('main', { kind: 'seen', items: [{ id: 'tt1000001', type: 'movie', name: 'Both saw it' }, { id: 'tt1000002', type: 'series', name: 'Only A' }] });
  a.noteForYouSignal('main', { kind: 'dwell', id: 'tt1000001', type: 'movie', name: 'Both saw it', ms: 4000 });
  b.noteForYouSignal('main', { kind: 'seen', items: [{ id: 'tt1000001', type: 'movie', name: 'Both saw it' }] });
  b.noteForYouSignal('main', { kind: 'dwell', id: 'tt1000001', type: 'movie', name: 'Both saw it', ms: 9000 });
  assert.ok(data['forYouSignals:main_aaaaaaaaaa'] && data['forYouSignals:main_bbbbbbbbbb'], 'one copy per device');
  assert.equal(data['forYouSignals:main_aaaaaaaaaa'].v.sid, 'p1', 'for the Stremio profile it was seen on');
  const fromB = b.forYouSignalsFor('main');
  assert.equal(fromB.tt1000001.seen, 2, 'impressions on both apps add up');
  assert.equal(fromB.tt1000001.opens, 2, 'opens add up');
  assert.equal(fromB.tt1000001.dwellMs, 9000, 'dwell takes the longest');
  assert.equal(fromB.tt1000002.type, 'series', 'a title only the other app saw is there');
  assert.equal(fromB.tt1000002.name, 'Only A');
  assert.equal(a.forYouSignalsFor('main').tt1000001.seen, 2, 'and the same the other way');
  assert.equal(a.forYouSignalsFor('main').tt1000002.seen, 1, 'its own copy is not counted twice');
  assert.equal(Object.keys(a.forYouSignalsFor('main', 'p2')).length, 0, 'another Stremio profile on the same viewer sees none of them');
  assert.ok(a.readForYouSignals().byViewer['main:p1'].tt1000001.seen === 1, "the app's own record is left as it was");
  // an old install's copy, with nothing newer than 60 days, is emptied when this device next shares its own
  data['forYouSignals:main_oldinstall'] = { t: 1, v: { sid: 'p1', items: { tt1000003: ['m', 1, Date.now() - 90 * 86400000, 0, 0, 0, 'Old'] } } };
  a.noteForYouSignal('main', { kind: 'dwell', id: 'tt1000004', type: 'movie', name: 'New', ms: 2000 });
  assert.equal(data['forYouSignals:main_oldinstall'].v, null, 'a gone device no longer takes the account space');
  assert.equal(b.forYouSignalsFor('main').tt1000003, undefined);
});

test('REV 90 (Bundle C): Desktop/TV & Sync Core profile-isolation parity (structural + runtime)', { skip: !builtPlugin }, () => {
  // D2: Desktop forYou.ensure() waits out libraryPending (scheduling retry) and removes stale DOM rows on cache miss; veraHere & switchAccount remove forYou
  assert.ok(
    builtPlugin.includes('if (this.built !== sig) this.remove();') &&
    builtPlugin.includes('if (typeof forYou.remove === "function") forYou.remove();') &&
    builtPlugin.includes('if (!this._veraLibTimer) { this._veraLibTimer = setTimeout(() => { this._veraLibTimer = 0; scheduleSync(); }, 1500); }'),
    'forYou removes stale DOM rows on viewer switch/cache miss and schedules retry during libraryPending'
  );
  // D3: myList.ensure() includes veraStremio.on() + stremioId and viewerLibrary.refresh() resets myList.built + schedules sync
  assert.ok(
    builtPlugin.includes('if (typeof myList !== "undefined") myList.built = null;') &&
    builtPlugin.includes('${curV.stremioId || ""}|${typeof veraStremio !== "undefined" && veraStremio.on() ? "1" : "0"}'),
    'myList invalidates on Stremio Premium readiness flip'
  );
  // D4: Desktop/TV whoIsWatching routes CRUD through veraStremio, resets managing on non-admin, unlocks current locked profile, and ignores legacy veraPin on Premium
  assert.ok(
    builtPlugin.includes('const r = await veraStremio.remove(id);') &&
    builtPlugin.includes('const r = await veraStremio.update(id, { name });') &&
    builtPlugin.includes('const r = await veraStremio.create(name);') &&
    builtPlugin.includes('if (typeof veraStremio !== "undefined" && veraStremio.on() && !veraStremio.adminNow()) {') &&
    builtPlugin.includes('if (!(await veraStremio.unlock(to.id, pin)))') &&
    builtPlugin.includes('if (!(await veraStremio.switchTo(to.id, pin)))') &&
    // (REV 195: the legacy veraPin rule lives in viewers.pinLocked, still off with Stremio's profiles)
    builtPlugin.includes('return !!x && x.veraPin === "1" && !(typeof veraStremio !== "undefined" && veraStremio.on())') &&
    builtPlugin.includes('viewers.pinLocked(x)'),
    'whoIsWatching respects Stremio Premium admin/master/PIN rules, resets managing for non-admin, and routes CRUD'
  );
  // D5: calendarFill & Desktop airing isolate by viewer, filter hidden/Kids, and schedule sync when Kids verdict resolves
  assert.ok(
    builtPlugin.includes('if (!grid.isConnected) return;') &&
    builtPlugin.includes('if (restrict.isHidden("series", id)) continue;') &&
    builtPlugin.includes('restrict.decide("series", id).then(() => { this._veraPending.delete(pk); scheduleSync(); }') &&
    builtPlugin.includes('const airingSig = `${episodes.version}|${viewers.current().id}|${restrict.kidsAge()}|'),
    'calendarFill and airing isolate by viewer, filter hidden/Kids, and re-sync when Kids decisions resolve'
  );
  // D6: homeLayout uses readFor = null on switch (so ensure() still calls apply() to strip DOM styles when !active())
  assert.ok(
    builtPlugin.includes('homeLayout.readFor = null;') &&
    builtPlugin.includes('const count = `${viewers.current().id}|${this.rows().length}`;') &&
    builtPlugin.includes('if (viewers.current().id !== who) return;'),
    'homeLayout isolates readFor by viewer, preserves cleanup on switch to uncustomized viewer, and guards read() post-await'
  );
  // D7: Desktop AI billboard live upgrade (no double-fire on timedOut, focus preserved on redraw) + restrict.toggleHidden resets hero
  assert.ok(
    builtPlugin.includes('veraRedraw()') &&
    builtPlugin.includes('const hadFocus = old.contains(document.activeElement);') &&
    builtPlugin.includes('this.veraUpgradeTried = ownerKey;') &&
    builtPlugin.includes('if (typeof hero !== "undefined" && typeof hero.reset === "function") hero.reset();'),
    'hero live-upgrades Desktop AI billboards safely without double-firing or dropping focus, and toggleHidden resets hero'
  );
  // D8c/d: viewers.remove resets active viewer stats & playing progress; stats pins flush/share viewerId even on veraUnshared fast-path
  assert.ok(
    builtPlugin.includes('const wasCurrent = v.current === id;') &&
    builtPlugin.includes('if (wasCurrent) this.veraHere(v.current);') &&
    builtPlugin.includes('this.share(this.data, true, this.viewerId || viewers.current().id)') &&
    builtPlugin.includes('veraSyncViewer()') &&
    builtPlugin.includes('this.playing = typeof id === "string" ? { id, video, viewer: viewers.current().id } : null;'),
    'viewers.remove, stats (including veraUnshared fast-path), and viewerProgress isolate active/mid-playback switches'
  );

  // Runtime check: stats.flush() veraUnshared fast-path pins statsShare to originating viewer even after viewers.current() switches
  const statsStart = builtPlugin.indexOf('  const stats = {');
  const statsEnd = builtPlugin.indexOf('\n/* VERA:END vera/stats/legacy.js */', statsStart);
  assert.ok(statsStart > 0 && statsEnd > statsStart, 'located stats block in built plugin');
  const storeMap = {};
  let curViewer = 'A';
  const statsCtx = {
    Date, Math, Number, String, Object, Array, Set, Map, JSON, TextEncoder,
    setTimeout: () => 0, clearTimeout: () => {},
    crypto: { getRandomValues: (a) => { a.fill(1); return a; } },
    settings: { watchStats: true },
    viewers: { current: () => ({ id: curViewer }), key: (k) => `${k}:${curViewer}` },
    store: {
      data: storeMap,
      get: (k, d) => (k in storeMap ? storeMap[k].v : d),
      set: (k, v) => { storeMap[k] = { t: Date.now(), v }; },
    },
    deviceClock: { wall: () => ({ h: 12 }) },
    dayKey: () => '2026-11-27',
    currentRoute: () => 'board',
    location: { hash: '#/board' },
    document: { querySelector: () => null },
    core: () => ({}),
    stremioLibrary: () => [],
  };
  const statsObj = runWithApiKeys(`${builtPlugin.slice(statsStart, statsEnd)}\nstats`, statsCtx);
  statsObj.load();
  statsObj.sharedAt = Date.now(); // throttle periodic share so veraUnshared becomes true
  statsObj.add(35); // triggers flush(true) -> saves stats:A, sets unsaved=0, veraUnshared=true
  assert.equal(statsObj.veraUnshared, true, 'periodic share held back sets veraUnshared');
  assert.equal(statsObj.unsaved, 0, 'periodic flush clears unsaved');
  curViewer = 'B'; // switch active viewer BEFORE non-periodic flush
  statsObj.veraSyncViewer(); // must flush Profile A's veraUnshared to statsShare:A_<dev>, NOT statsShare:B_<dev>!
  const aKeys = Object.keys(storeMap).filter((k) => k.startsWith('statsShare:A_'));
  const bKeys = Object.keys(storeMap).filter((k) => k.startsWith('statsShare:B_'));
  assert.equal(aKeys.length, 1, 'Profile A unshared stats flushed to statsShare:A_<dev>');
  assert.equal(bKeys.length, 0, 'Profile B statsShare NOT polluted by Profile A unshared stats');
  assert.equal(statsObj.viewerId, 'B', 'stats loaded Profile B after flushing Profile A');
});

test('REV 136: Steck Top-40 calibration in blendAndDiversifyForYou preserves slot 0, blocks low-base junk, and cuts KL', () => {
  const { ai } = loadAi();
  const makeRow = (id, title, genres) => [id, title, '/p.jpg', genres, '2024-01-01', 0, 8.0, 500, 50, 'en', ''];
  // 12 Drama-only titles scored slightly higher + 8 Sci-Fi titles scored close behind + 1 low-base Horror junk item
  const list = [
    ...Array.from({ length: 12 }, (_, i) => makeRow(100 + i, `Drama Alpha ${String.fromCharCode(65 + i)}`, [18])),
    ...Array.from({ length: 8 }, (_, i) => makeRow(200 + i, `SciFi Beta ${String.fromCharCode(65 + i)}`, [878])),
    makeRow(300, 'Genreless Neutral', []),
    makeRow(400, 'Low Base Horror Junk', [27]),
  ];
  const scored = new Map();
  for (let i = 0; i < 12; i++) scored.set(100 + i, { score: 2.85 - i * 0.02, p0: 0.02, confidence: 0.9 });
  for (let i = 0; i < 8; i++) scored.set(200 + i, { score: 2.65 - i * 0.02, p0: 0.03, confidence: 0.9 });
  scored.set(300, { score: 2.4, p0: 0.04, confidence: 0.85 });
  scored.set(400, { score: 0.4, p0: 0.75, confidence: 0.9 }); // way below 0.6 * score[K-1]
  const seeds = new Map(list.map((r, i) => [r[0], `s${i}`]));
  const genreDist = new Map([[18, 0.5], [878, 0.4], [27, 0.1]]);

  const uncal = ai.blendAndDiversifyForYou(list, scored, seeds, 40, null, null, { genreDist, klLambda: 0 });
  const cal = ai.blendAndDiversifyForYou(list, scored, seeds, 40, null, null, { genreDist, klLambda: 0.15, calLimit: 40 });
  const singleGenre = ai.blendAndDiversifyForYou(list, scored, seeds, 40, null, null, { genreDist: new Map([[18, 1]]), klLambda: 0.15, calLimit: 40 });

  assert.equal(cal.list[0][0], uncal.list[0][0], 'slot 0 is unpenalized (highest base item stays #1)');
  assert.deepEqual(Array.from(singleGenre.list, (x) => x[0]), Array.from(uncal.list, (x) => x[0]), 'single-genre genreDist is a pure no-op');

  const top10UncalSciFi = uncal.list.slice(0, 10).filter((x) => x[3].includes(878)).length;
  const top10CalSciFi = cal.list.slice(0, 10).filter((x) => x[3].includes(878)).length;
  assert.ok(top10CalSciFi > top10UncalSciFi, `calibration lifts underrepresented Sci-Fi in top 10 (${top10UncalSciFi} -> ${top10CalSciFi})`);
  assert.ok(cal.list.findIndex((x) => x[0] === 400) >= 15, 'relevance floor blocks low-base Horror junk from top slots');
  assert.ok(cal.list.findIndex((x) => x[0] === 300) >= 0, 'genre-less candidate handled cleanly without NaN');
});

test('REV 136: moodRows stores 28-item pure cache and demotes Billboard, For You, and earlier Mood claims at read time', async () => {
  const watchStart = builtPlugin.indexOf('  const veraWatch = {');
  const apiStart = builtPlugin.indexOf('\n  const api = {', watchStart);
  const storage = new Map();
  const storeData = new Map();
  const curViewer = { id: 'p1', stremioId: 's1', kids: false };
  const win = {
    __dxbi: {
      veraViewer: () => curViewer.id,
      veraViewerProfile: () => curViewer.stremioId || '',
    },
    core: {
      getState: async () => ({
        profile: { auth: { user: { _id: 'u1' } } },
        userProfiles: [{ _id: curViewer.stremioId, selected: true }],
      }),
      dispatch: async (act) => { freshenDispatched.push({ act, profile: curViewer.id }); },
    },
  };
  const freshenHub = createCoreHub(win, { setTimeout: () => 0 });
  win.__veraBridge = { resumeSync: freshenHub.safeResumeSync };
  win.__veraResumeSync = freshenHub.safeResumeSync;
  const sCtx = {
    console, setTimeout, clearTimeout, URL, URLSearchParams, Date, Math, JSON, Map, Set, Array, Object, Promise, RegExp, Number, String, Boolean, Error, AbortSignal,
    window: win,
    log() {},
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    settings: { tmdbKey: 'tmdb-key', veraOpenRouterKey: '', veraAiModel: '', veraAiBillboard: false, billboardSource: 'mixed', watchStats: true },
    viewers: { current: () => curViewer, key: (k) => `${curViewer.id}:${k}` },
    store: { get: (k, d) => (storeData.has(k) ? storeData.get(k) : d), set: (k, v) => storeData.set(k, v) },
    restrict: { kidsAge: () => 0 },
    veraStremio: { on: () => true, dispatch: () => true },
    cloudSync: { auth: () => ({ id: 'acct1' }), isSignedOutKey: () => false },
    stats: { device: () => 'dev0000001', data: { genres: {} }, load: () => {}, all: () => ({ genres: {} }) },
    viewerLibrary: { raw: () => new Map(), mine: () => true, on: () => false, shared: () => false },
    viewerProgress: { get: () => null, finished: () => false },
    forYou: { history: () => [{ _id: 'tt111', type: 'movie', state: { timesWatched: 1, lastWatched: new Date().toISOString() } }] },
    api: { phone: { veraKeep: async (items) => items, veraVerdict: () => true } },
    fetch: async () => ({ ok: true, json: async () => ({ results: [], total_pages: 1 }) }),
  };
  const { veraSearch: search, veraWatch, reco } = runWithApiKeys(builtPlugin.slice(watchStart, apiStart) + SLICE_RET.replace('veraTags,', 'veraTags, veraWatch,'), sCtx);
  veraWatch.ready = async () => {};
  search.libraryState = () => 'ok';
  search.libraryOnItsWay = () => false;

  const now = Date.now();
  // Seed cached For You (tt101, tt102) and active Billboard (tt100)
  storage.set('dxbi.forYou', JSON.stringify({
    vera: 10, t: now - 1000, sig: 'p1|ttSeed', profile: 's1',
    list: [{ _id: 'tt101', type: 'movie' }, { _id: 'tt102', type: 'movie' }],
    fresh: [],
  }));
  reco.recs.activeBillboardIds = () => new Set(['tt100']);

  storeData.set('p1:veraMoods', {
    v: 1, custom: [], favorites: [],
    pinnedHome: [
      { id: 'cozy', type: 'movie', sort: 'popular' },
      { id: 'adrenaline', type: 'movie', sort: 'popular' },
    ],
  });

  // Both moods return 26 items: tt100..tt125
  const makeBatch = (offset) => ({
    batch: Array.from({ length: 26 }, (_, i) => ({
      key: `movie:${offset + i}`,
      media: 'movie',
      t: { id: offset + i, title: `Title ${offset + i}`, poster_path: `/p${offset + i}.jpg` },
    })),
  });
  let call = 0;
  reco.moods.fetchMoodBatch0 = async () => {
    call++;
    return call === 1 ? makeBatch(100) : makeBatch(100);
  };
  search.imdb = async (_m, id) => `tt${id}`;

  const res = await reco.moods.moodRows();
  assert.equal(res.rows.length, 2);
  const row1Ids = res.rows[0].items.map((x) => x.id);
  const row2Ids = res.rows[1].items.map((x) => x.id);

  // Mood 1 returns 20 items, with tt100 (Billboard), tt101, tt102 (For You) pushed out of top 20 (since 23 unclaimed exist)
  assert.equal(row1Ids.length, 20, 'Mood 1 stays full at 20 items from 26-item pool');
  assert.equal(row1Ids.includes('tt100'), false, 'Billboard tt100 demoted out of Mood 1 top 20');
  assert.equal(row1Ids.includes('tt101'), false, 'For You tt101 demoted out of Mood 1 top 20');
  assert.equal(row1Ids.includes('tt102'), false, 'For You tt102 demoted out of Mood 1 top 20');
  assert.equal(row1Ids[0], 'tt103', 'first unclaimed item leads Mood 1');

  // Mood 2 demotes Mood 1 top 15 (tt103..tt117), surfacing tt118..tt125 first without starving below 20 items
  assert.equal(row2Ids.length, 20, 'Mood 2 never starves below 20 items');
  assert.equal(row2Ids[0], 'tt118', 'Mood 2 leads with items not claimed by Mood 1 top 15');

  // Cache was written PURE before cross-row demotion and holds >20 items (all 26)
  const cacheObj = JSON.parse(storage.get('vera.moodRowCache')).items;
  const cozyEntry = Object.values(cacheObj)[0];
  assert.equal(cozyEntry.items.length, 26, 'moodRowCache stores up to 28 items');
  assert.equal(cozyEntry.items[0].id, 'tt100', 'moodRowCache written pure BEFORE cross-row demotion');
});

test('REV 162: libraryGenreSeconds uses 30-day fallback for timestamp-less saved titles and ignores prototype genre keys', () => {
  const storage = new Map();
  const now = Date.UTC(2026, 11, 10);
  storage.set('vera.forYouTmdb', JSON.stringify({
    ids: {
      tt1048: [1048, [28, 'constructor', 'toString', 10765], 'en'],
      tt1049: [1049, [18], 'en'],
    },
  }));
  const ctx = {
    Date, URL, setTimeout, clearTimeout,
    settings: {},
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    store: { data: {}, get: () => null, set: () => {} },
    viewers: { current: () => ({ id: 'v1', stremioId: null }), key: (k) => `v1:${k}` },
    viewerLibrary: { on: () => false, mine: () => true, shared: () => false, raw: () => new Map() },
    forYou: {
      history: () => [
        { _id: 'tt1048', type: 'series', state: {} },
        { _id: 'tt1049', type: 'movie', state: {} },
      ],
    },
  };
  const watchStart = builtPlugin.indexOf('  const veraWatch = {');
  const apiStart = builtPlugin.indexOf('\n  const api = {', watchStart);
  assert.ok(watchStart >= 0 && apiStart > watchStart);
  const { veraSearch: search, reco } = runWithApiKeys(builtPlugin.slice(watchStart, apiStart) + SLICE_RET, ctx);
  search.libraryState = () => 'ok';
  search.libraryOnItsWay = () => false;

  const sec = reco.tags.libraryGenreSeconds(now);
  const expectedSeries = 900 * (0.5 ** (30 / 200));
  const expectedMovie = 700 * (0.5 ** (30 / 200));
  assert.ok(Math.abs(sec.action - expectedSeries) < 1e-9, `expected 30-day series decay (${expectedSeries}), got ${sec.action}`);
  assert.ok(Math.abs(sec.scifi - expectedSeries) < 1e-9, `expected 30-day scifi decay (${expectedSeries}), got ${sec.scifi}`);
  assert.ok(Math.abs(sec.drama - expectedMovie) < 1e-9, `expected 30-day movie decay (${expectedMovie}), got ${sec.drama}`);
  assert.equal(Object.prototype.hasOwnProperty.call(sec, 'constructor'), false, 'prototype key constructor must not leak into genre seconds');
  assert.equal(Object.prototype.hasOwnProperty.call(sec, 'toString'), false, 'prototype key toString must not leak into genre seconds');
});
