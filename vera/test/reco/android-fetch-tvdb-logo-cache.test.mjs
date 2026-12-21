// Formerly vera/test/rev118.test.mjs (REV 118)
import { runWithApiKeys } from "../repo.mjs";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { AI_MODULES, moduleScript } from "../../module-script.mjs";

// REV 118: OpenRouter's requests go through the app on Android (no browser permission check before each Jev
// question), one TVDB login for the titles asking at once, and the TMDB logos and banner logo choice kept on disk.
const here = dirname(fileURLToPath(import.meta.url));
const vera = join(here, '..', '..');
const read = (p) => readFileSync(join(vera, '..', p), 'utf8');
const aiSource = moduleScript(AI_MODULES);
const tagsSource = moduleScript(["vera/reco/tmdb-keywords.js", "vera/reco/genres.js", "vera/reco/tags.js"]) + "\nconst veraTags = createTags({ search: typeof veraSearch !== 'undefined' ? veraSearch : undefined, watch: typeof veraWatch !== 'undefined' ? veraWatch : undefined, genres: veraGenres });";

function loadAi({ fetchImpl, tv } = {}) {
  const storage = new Map();
  const ctx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, Buffer, Uint8Array,
    setTimeout, clearTimeout, log: () => {},
    settings: { veraOpenRouterKey: 'sk-or-test', veraAiModel: 'typesafe/jev-1.14' },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    fetch: fetchImpl || (async () => { throw new Error('the page asked itself'); }),
    window: tv ? { __dxbiTv: tv } : {},
  };
  return runWithApiKeys(aiSource + '\nveraAi', ctx);
}

test('REV 118: Jev is asked through the app where it can, with the key, and the answer read as from fetch', async () => {
  const sent = [];
  const ai = loadAi({
    tv: {
      veraFetch: async (url, init, ms) => {
        sent.push({ path: url.replace('https://openrouter.ai', ''), body: JSON.parse(init.body), auth: init.headers.Authorization, method: init.method, ms });
        return { status: 200, body: JSON.stringify({ answers: { q: { type: 'score', score: 2.5 } } }) };
      },
    },
  });
  const res = await ai.decide({ state: 's', questions: { q: { type: 'score', instructions: 'x', criteria: ['a', 'b'] } } });
  assert.equal(res.ok, true);
  assert.equal(res.answers.q.score, 2.5);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].path, '/api/alpha/decisions');
  assert.equal(sent[0].method, 'POST');
  assert.equal(sent[0].auth, 'Bearer sk-or-test');
  assert.equal(sent[0].body.model, 'typesafe/jev-1.14');
  assert.ok(sent[0].ms > 0 && sent[0].ms <= 20000);
});

test('REV 118: the app answering nothing in time is a timeout; an app that can\'t take it leaves it to the page', async () => {
  const timedOut = loadAi({ tv: { veraFetch: async () => ({ status: 0, body: '' }) } });
  const r1 = await timedOut.decide({ state: 's', questions: { q: { type: 'score', instructions: 'x', criteria: ['a', 'b'] } } });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'network/timeout');

  let pageAsked = 0;
  const declined = loadAi({
    tv: { veraFetch: async () => null },
    fetchImpl: async (url) => {
      pageAsked++;
      assert.equal(String(url), 'https://openrouter.ai/api/alpha/decisions');
      return { ok: true, status: 200, json: async () => ({ answers: { q: { type: 'score', score: 1 } } }) };
    },
  });
  const r2 = await declined.decide({ state: 's', questions: { q: { type: 'score', instructions: 'x', criteria: ['a', 'b'] } } });
  assert.equal(r2.ok, true);
  assert.equal(pageAsked, 1);

  // An error status from OpenRouter through the app trips the same breaker as the page's own fetch
  const refused = loadAi({ tv: { veraFetch: async () => ({ status: 402, body: '{}' }) } });
  const r3 = await refused.decide({ state: 's', questions: { q: { type: 'score', instructions: 'x', criteria: ['a', 'b'] } } });
  assert.equal(r3.ok, false);
  assert.equal(r3.status, 402);
});

test('REV 118: chat requests (vision) go through the app too and keep their 400 retry without extras', async () => {
  const bodies = [];
  const ai = loadAi({
    tv: {
      veraFetch: async (url, init) => {
        assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
        bodies.push(JSON.parse(init.body));
        if (bodies.length === 1) return { status: 400, body: 'response_format not supported' };
        return { status: 200, body: JSON.stringify({ choices: [{ message: { content: '{"ok":1}' } }] }) };
      },
    },
  });
  const res = await ai.chat({ model: 'some/chat-model', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0].response_format && !bodies[1].response_format);
  assert.equal(res.ok, true);
});

test('REV 118: titles asking TVDB at once share one login', async () => {
  let logins = 0;
  let releaseLogin;
  const loginGate = new Promise((r) => { releaseLogin = r; });
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.endsWith('/login')) {
      logins++;
      await loginGate;
      return { ok: true, status: 200, json: async () => ({ data: { token: 'jwt' } }) };
    }
    if (u.includes('/search/remoteid/')) return { ok: true, status: 200, json: async () => ({ data: [] }) };
    return { ok: false, status: 404 };
  };
  const ctx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, setTimeout, clearTimeout,
    settings: { tvdbKey: 'tvdb-key' },
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: fetchImpl,
  };
  const tags = runWithApiKeys(tagsSource + '\nveraTags', ctx);
  const timeout = () => undefined;
  const asks = [tags.tvdbTags('series', 'tt1', timeout), tags.tvdbTags('movie', 'tt2', timeout), tags.tvdbTags('series', 'tt3', timeout)];
  await new Promise((r) => setTimeout(r, 10));
  releaseLogin();
  const out = await Promise.all(asks);
  assert.equal(logins, 1);
  assert.deepEqual(out.map((o) => JSON.stringify(o)), Array(3).fill(JSON.stringify({ tags: [], net: '' })));
  // The token is kept: the next title doesn't log in
  await tags.tvdbTags('series', 'tt4', timeout);
  assert.equal(logins, 1);
});

test('REV 118: TheTVDB is asked through the app too, login and lookups, with the token', async () => {
  const asked = [];
  const ctx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, setTimeout, clearTimeout,
    settings: { tvdbKey: 'tvdb-key' },
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: async () => { throw new Error('the page asked itself'); },
    window: { __dxbiTv: { veraFetch: async (url, init) => {
      asked.push({ url, method: init.method, auth: init.headers.Authorization || '' });
      if (url.endsWith('/login')) return { status: 200, body: JSON.stringify({ data: { token: 'jwt' } }) };
      if (url.includes('/search/remoteid/')) return { status: 200, body: JSON.stringify({ data: [{ series: { id: 7 } }] }) };
      return { status: 200, body: JSON.stringify({ data: { tags: [{ name: 'Found Family', tagName: 'Sub-Genre' }], genres: [{ name: 'Drama' }] } }) };
    } } },
  };
  const tags = runWithApiKeys(tagsSource + '\nveraTags', ctx);
  const out = await tags.tvdbTags('series', 'tt1', () => undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), { tags: ['Found Family', 'Drama'], net: '' });
  assert.deepEqual(asked.map((a) => a.method), ['POST', 'GET', 'GET']);
  assert.equal(asked[1].auth, 'Bearer jwt');
  assert.match(asked[2].url, /^https:\/\/api4\.thetvdb\.com\/v4\/series\/7\/extended\?short=true$/);
});

test("REV 118: the app side: only OpenRouter's two endpoints and TheTVDB's API, the bridge, and the logos and logo choices kept on disk", () => {
  const http = read('tv/app/src/main/java/com/notdxbi/dxbi/tv/diagnostics/VeraHttp.kt');
  assert.match(http, /"https:\/\/openrouter\.ai\/api\/alpha\/decisions",\n\s+"https:\/\/openrouter\.ai\/api\/v1\/chat\/completions",\n\s+"https:\/\/api4\.thetvdb\.com\/v4\/",/);
  assert.match(http, /PAGE_FETCH_HEADERS = setOf\("authorization", "content-type", "accept"\)/);
  const bridge = read('tv/app/src/main/java/com/notdxbi/dxbi/tv/Bridge.kt');
  assert.match(bridge, /fun veraFetch\(token: String, id: String, method: String, url: String, headersJson: String, body: String\?, timeoutMs: Int\) \{\n\s+if \(!allowed\(token\)\) return/);
  const tv = read('tv/app/src/main/assets/dxbi-tv.js');
  assert.match(tv, /tv\.fetchDone = /);
  assert.match(tv, /bridge\.veraFetch\(\s*(?:TOKEN|token),\s*id,/);
  const tmdb = read('tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/net/VeraTmdbClient.kt');
  assert.match(tmdb, /"tmdb:logos:\$key"/);
  const billboard = read('tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/home/VeraBillboardState.kt') + "\n" + read('tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/home/VeraLogoPick.kt');
  assert.match(billboard, /"vera-logo-picks"/);
  assert.match(billboard, /fun clearLogoPicks\(\) \{\n\s+VeraLogoPick\.forget\(\)/);
});
