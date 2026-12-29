import { veraAdultTitleMarked } from "../../core/adult-safety.js";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { runWithApiKeys, androidKtPath, repoRoot as _veraRepoRoot, withAccountGlobals } from "../repo.mjs";
import { moduleScript } from "../../module-script.mjs";

// Home's "For you" row from the profile's whole history (vera/search/index.js, forYou; vera/patch.mjs section 17c)
const source = (process.env.VERA_BUILD || _veraRepoRoot) ? readFileSync(join((process.env.VERA_BUILD || _veraRepoRoot), 'dxbi.plugin.js'), 'utf8') : '';
const skip = !(process.env.VERA_BUILD || _veraRepoRoot);
const DAY = 86400000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const recent = ago(30).slice(0, 10), old = ago(400).slice(0, 10);

// A small TMDB: each library title's id, genres and language, and its recommendations in order
const TMDB = {
  tt1: { id: 1, kind: 'movie', g: [16], lang: 'ja', recs: [[101, 'Off taste, ranked first', [27]], [102, 'Anime pick', [16]], [103, 'Second anime pick', [16]]] },
  tt2: { id: 2, kind: 'movie', g: [16], lang: 'ja', recs: [[201, 'From the older film', [16]], [1, 'Already watched (tt1)', [16]]] },
  tt3: { id: 3, kind: 'movie', g: [35], lang: 'en', recs: [[301, 'Opened and left', [35]]] },
  tt4: { id: 4, kind: 'tv', g: [16, 10765], lang: 'ja', recs: [[401, 'Series pick', [16]], [402, 'Not out yet', [16], '2999-01-01'], [403, 'Adult', [16], '', true], [404, 'Hidden one', [16]]] },
};
function plugin({ key = 'k', aiKey = '', aiModel = '', tvdbKey = '', fetchImpl } = {}) {
  const calls = [];
  const storage = new Map();
  const logs = [];
  const ctx = {
    URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, setTimeout, clearTimeout,
    log: (...a) => logs.push(a.join(' ')),
    settings: { tmdbKey: key, veraOpenRouterKey: aiKey, veraAiModel: aiModel, tvdbKey },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    store: { get: (k, d) => d, set() {} }, viewers: { key: (k) => 'a:' + k, current: () => ({ id: 'a' }) },
  };
  if (fetchImpl) ctx.fetch = fetchImpl;
  const aiStart = source.indexOf('  const veraWatch = {');
  const a = aiStart >= 0 ? aiStart : source.indexOf('  const veraWatch = {'), b = source.indexOf('\n  const api = {', a);
  assert.ok(a >= 0 && b > a);
  // The plugin's search, AI client and recommendation modules (vera/reco/*), as one slice.
  const { p, ai, reco } = runWithApiKeys(source.slice(a, b) + '\n({ p: veraSearch, ai: veraAi, reco: { taste: veraTaste, signals: veraSignals, recs: veraRecs, tags: veraTags, billboard: veraBillboardPool, moreLike: veraMoreLike, moods: veraMood } })', ctx);
  p.get = async (path, params = {}) => {
    calls.push(path);
    let m;
    if ((m = path.match(/^find\/(tt\d+)$/))) {
      const x = TMDB[m[1]];
      return { movie_results: x && x.kind === 'movie' ? [{ id: x.id, genre_ids: x.g, original_language: x.lang }] : [], tv_results: x && x.kind === 'tv' ? [{ id: x.id, genre_ids: x.g, original_language: x.lang }] : [] };
    }
    if ((m = path.match(/^(movie|tv)\/(\d+)\/recommendations$/))) {
      const x = Object.values(TMDB).find((y) => y.id === Number(m[2]) && y.kind === m[1]);
      return { results: (x ? x.recs : []).map(([id, name, g, date, adult]) => ({ id, title: name, name, genre_ids: g, release_date: date || '2020-01-01', first_air_date: date || '2020-01-01', poster_path: `/p${id}.jpg`, adult: !!adult })) };
    }
    if ((m = path.match(/^(movie|tv)\/(\d+)\/external_ids$/))) return { imdb_id: `tt${m[2]}` };
    if ((m = path.match(/^(movie|tv)\/(\d+)$/))) {
      return m[1] === 'movie'
        ? { keywords: { keywords: [{ name: 'slow burn' }, { name: 'cyberpunk' }] }, production_companies: [{ name: 'A24' }] }
        : { keywords: { results: [{ name: 'ensemble cast' }, { name: 'philosophy' }] }, networks: [{ name: 'HBO' }] };
    }
    if ((m = path.match(/^discover\/(movie|tv)$/))) return { results: m[1] === 'movie' ? [{ id: 501, title: 'New anime film', genre_ids: [16], release_date: recent, vote_average: 8, vote_count: 400, popularity: 50 }, { id: 502, title: 'Old one', genre_ids: [16], release_date: old }] : [] };
    throw new Error('unexpected ' + path);
  };
  return { p, ai, reco, calls, storage, logs };
}
const library = [
  { _id: 'tt1', type: 'movie', name: 'Recent anime film', state: { lastWatched: ago(2), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 } },
  { _id: 'tt2', type: 'movie', name: 'Older anime film', state: { lastWatched: ago(300), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 } },
  { _id: 'tt3', type: 'movie', name: 'Comedy opened and left', state: { lastWatched: ago(1), timesWatched: 0, duration: 6000000, overallTimeWatched: 60000 } },
  { _id: 'tt4', type: 'series', name: 'Anime series', state: { lastWatched: ago(5), timesWatched: 6, duration: 1400000, overallTimeWatched: 9000000 } },
  { _id: 'kitsu:9', type: 'series', name: 'Not an IMDb id', state: { lastWatched: ago(1) } },
];

// TMDB as Search's client answers it (veraSearch.get: paths with no leading "/", query in params)
function tmdbGet(calls) {
  return async (path, params = {}) => {
    calls?.push({ path, params });
    let m;
    if ((m = path.match(/^find\/(tt\d+)$/))) {
      const x = TMDB[m[1]];
      return { movie_results: x && x.kind === 'movie' ? [{ id: x.id }] : [], tv_results: x && x.kind === 'tv' ? [{ id: x.id }] : [] };
    }
    if ((m = path.match(/^(movie|tv)\/(\d+)\/recommendations$/))) {
      const x = Object.values(TMDB).find((y) => y.id === Number(m[2]) && y.kind === m[1]);
      return { results: (x ? x.recs : []).map(([id, name, , date]) => ({ id, title: name, name, release_date: date || '2020-01-01', first_air_date: date || '2020-01-01', poster_path: `/p${id}.jpg` })) };
    }
    if ((m = path.match(/^(movie|tv)\/(\d+)\/external_ids$/))) return { imdb_id: `tt${m[2]}` };
    throw new Error('unexpected ' + path);
  };
}

function recommendationRow({ premium = false, recommend, aiKey = '', aiModel = '', shared = null, tmdbKey = '', veraGet, extra = {} } = {}) {
  const state = { viewer: { id: 'a', stremioId: 'p1' }, history: library.slice(0, 3), progress: new Map(), waiting: false, tmdbCalls: [] };
  const settingsObj = { forYou: true, veraOpenRouterKey: aiKey, veraAiModel: aiModel, tmdbKey };
  const storage = new Map();
  const start = source.indexOf('  const forYou = {');
  const end = source.indexOf('\n  };\n', start);
  assert.ok(start >= 0 && end > start);
  const phoneStart = source.indexOf('      forYou() {') >= 0 ? source.indexOf('      forYou() {') : source.indexOf('      async forYou() {');
  const phoneEnd = source.indexOf('\n      },', phoneStart);
  assert.ok(phoneStart >= 0 && phoneEnd > phoneStart);
  const freshStart = source.indexOf('      veraNewForYou() {');
  const freshEnd = source.indexOf('\n      },', freshStart);
  assert.ok(freshStart >= 0 && freshEnd > freshStart);
  const softStart = source.indexOf('      veraSoftRefresh() {');
  const softEnd = source.indexOf('\n      },', softStart);
  assert.ok(softStart >= 0 && softEnd > softStart);
  const watchAt = source.indexOf('  const veraWatch = {'), watch = source.slice(watchAt, source.indexOf('/* VERA:END vera/reco/watch.js */', watchAt));
  assert.ok(watchAt >= 0 && watch.length > 1000);
  const { row, phone } = runWithApiKeys(watch + source.slice(start, end + 5) +
    '\n({ row: forYou, phone: {' + source.slice(phoneStart, phoneEnd + 9) + '\n' + source.slice(freshStart, freshEnd + 9) + '\n' + source.slice(softStart, softEnd + 9) + '} })', {
    settings: settingsObj,
    setTimeout: (callback) => { state.onWait?.(); callback(); },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    viewers: { current: () => state.viewer, key: key => state.viewer.id + ':' + key },
    // (shared: one Map for two apps, as Vera's sync service makes it: REV 117)
    store: shared ? { get: (k, fallback) => (shared.has(k) ? shared.get(k) : fallback), set: (k, v) => shared.set(k, JSON.parse(JSON.stringify(v))) } : { get: (_, fallback) => fallback },
    stremioLibrary: () => state.history.slice(0, 1),
    veraStremio: { on: () => premium },
    viewerLibrary: {
      raw: uid => {
        assert.equal(uid, premium ? state.viewer.stremioId : null);
        return new Map(state.history.map(item => [item._id, item]));
      },
      mine: () => true,
      on: () => !premium,
      shared: id => id === 'tt1' || id === 'tt3',
    },
    viewerProgress: {
      get: id => state.progress.get(id),
      finished: progress => !!progress.done,
    },
    veraSearch: { forYou: recommend, get: veraGet || tmdbGet(state.tmdbCalls), libraryState: () => state.waiting ? 'theirs' : 'ok', libraryOnItsWay: () => state.waiting },
    scheduleSync() {},
    ...extra,
  });
  return { row, state, phone, settings: settingsObj, storage };
}

test("For you seeds come from both library buckets and use only the viewer's progress for shared titles", { skip }, async () => {
  let history;
  const { row, state } = recommendationRow({ recommend: async items => {
    history = items;
    return { list: [{ _id: 'tt101' }] };
  } });
  const ownAt = Date.now() - 86400000;
  state.progress.set('tt3', { at: ownAt, t: 60, d: 1000 });
  const seed = row.seed();
  assert.equal(seed._id, 'tt3');
  row.loading = 'a|tt3';
  await row.load(seed, row.loading);
  const watched = history.filter(item => item.state.lastWatched);
  assert.deepEqual(Array.from(watched, item => item._id), ['tt2', 'tt3']);
  assert.equal(watched[1].state.lastWatched, new Date(ownAt).toISOString());
  assert.equal(watched[1].state.overallTimeWatched, 60);
  assert.equal(watched[1].state.timesWatched, 0);
});

test('For you finishing after a switch leaves the active profile’s completed row in place', { skip }, async () => {
  let finish;
  const { row, state } = recommendationRow({ premium: true, recommend: async ([item]) =>
    item._id === 'tt1' ? new Promise(resolve => { finish = resolve; }) : { list: [{ _id: 'tt202' }] },
  });
  row.loading = 'a|tt1';
  const old = row.load(row.seed(), row.loading);
  state.viewer = { id: 'b', stremioId: 'p2' };
  state.history = [library[1]];
  row.loading = 'b|tt2';
  await row.load(row.seed(), row.loading);
  finish({ list: [{ _id: 'tt101' }] });
  await old;
  assert.equal(row.saved('b|tt2')?.list[0]._id, 'tt202');
});

test('For you on the phone keeps waiting when the active library is still arriving', { skip }, async () => {
  const { phone, state, row } = recommendationRow({ premium: true, recommend: async () => ({
    name: 'My row', list: [{ _id: 'tt202', type: 'movie', name: 'My pick' }],
  }) });
  const load = row.load.bind(row);
  let building;
  row.load = (...args) => (building = load(...args));
  state.history = [];
  state.waiting = true;
  state.onWait = () => {
    state.history = [library[1]];
    state.waiting = false;
  };
  assert.equal(await phone.forYou(), null, 'retry as the row builds');
  assert.ok(building, 'the library that arrived started the build');
  await building;
  assert.equal((await phone.forYou()).items[0].id, 'tt202');
});

test("For you: each seed's best match in turn, the profile's taste first, nothing watched, hidden, unreleased or adult", { skip }, async () => {
  const { p } = plugin();
  const r = await p.forYou(library, ['tt404']);
  const ids = r.list.map((x) => x._id);
  // (the anime film's best match by taste comes before its off-taste first recommendation)
  assert.ok(ids.indexOf('tt102') < ids.indexOf('tt101'), 'taste reorders a seed\'s list');
  // (each seed's best before any seed's second)
  assert.ok(ids.indexOf('tt201') < ids.indexOf('tt103'), 'the older film\'s best before the recent one\'s third');
  for (const no of ['tt1', 'tt402', 'tt403', 'tt404']) assert.ok(!ids.includes(no), no);
  // (a title saved to the library but never played isn't recommended either)
  const saved = await plugin().p.forYou([...library, { _id: 'tt103', type: 'movie', name: 'Saved, never played', state: {} }], []);
  assert.ok(!saved.list.some((x) => x._id === 'tt103'));
  assert.ok(ids.includes('tt401'), 'series too');
  assert.equal(r.list.find((x) => x._id === 'tt401').type, 'series');
  assert.equal(r.list.find((x) => x._id === 'tt102').poster, 'https://image.tmdb.org/t/p/w342/p102.jpg');
  // (named after the two that count most: the recent anime film and the series)
  assert.match(r.name, /^.+ and .+$/);
  assert.ok(r.name.includes('Recent anime film'));
});

test('For you: kept on the device, so a second build asks TMDB nothing it already knows; nothing without a key', { skip }, async () => {
  const { p, calls } = plugin();
  await p.forYou(library, []);
  const first = calls.length;
  await p.forYou(library, []);
  assert.equal(calls.length, first, 'ids, recommendations and IMDb ids from the device');
  assert.equal(await plugin({ key: '' }).p.forYou(library, []), null);
  assert.equal(await plugin().p.forYou([], []), null);
});

test('New for you: only titles out lately, none already in For you or the library, from TMDB\'s newest in the profile\'s genres too', { skip }, async () => {
  const { p } = plugin();
  const r = await p.forYou(library, []);
  const fresh = r.fresh.map((x) => x._id);
  assert.ok(fresh.includes('tt501'), 'TMDB\'s newest in an anime genre');
  assert.ok(!fresh.includes('tt502'), 'not an old one');
  for (const id of fresh) assert.ok(!r.list.some((x) => x._id === id), `${id} isn't in For you too`);
  assert.equal((await plugin().p.forYou(library, [], 30, 0)).fresh.length, 0, 'none asked for');
});

const android = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
const phone = !!android;
test("the phone's Home: For you, then New for you (My List is Library's, REV 44); an unarranged Home's addon rows personal first", { skip: !phone }, () => {
  const home = readFileSync(androidKtPath('ui/HomeScreen.kt'), 'utf8');
  const rows = readFileSync(androidKtPath('ui/home/VeraHomeRows.kt'), 'utf8');
  const place = (text) => (s) => { const i = text.indexOf(s); assert.ok(i > 0, s); return i; };
  const at = place(home), row = place(rows);
  // (REV 55 + REV 84: unified ordered Home rows — For you films/series, New for you, pinned Moods, and addon catalogs
  // via veraArrangeHome so unpositioned personalized rows stay first by default and can be reordered in Customise Home)
  assert.ok(rows.includes('val entries = buildList<VeraHomeEntry>') && home.includes('veraHomeRows(who, '));
  assert.ok(at('item(key = "continue"') < at('orderedHome,\n                key = { it.itemKey }'));
  assert.ok(row('VeraHomeEntry.ForYouMovie(films)') < row('VeraHomeEntry.ForYouSeries(series)'));
  assert.ok(row('VeraHomeEntry.ForYouSeries(series)') < row('VeraHomeEntry.NewForYou(row.name, items)'));
  assert.ok(row('VeraHomeEntry.NewForYou(row.name, items)') < row('VeraHomeEntry.Catalog(row)'));
  // (REV 66: held, the shared hold menu; a title marked Not interested leaves the row at once; main quest phase 1: ⋮ on the title)
  assert.ok(home.includes('PosterRow("Films for you", entry.items.veraShown(veraGone).veraShown(veraHidden), onLongClick = { veraHeld = VeraHomeHeld(it, who = stremio.viewer.value?.id) }, options = veraOptions(entry, "Films for you"), onOpen = onOpen)'));
  assert.ok(home.includes('PosterRow("Series for you", entry.items.veraShown(veraGone).veraShown(veraHidden), onLongClick = { veraHeld = VeraHomeHeld(it, who = stremio.viewer.value?.id) }, options = veraOptions(entry, "Series for you"), onOpen = onOpen)'));
  assert.ok(rows.includes('val films = row.items.filter { it.type == "movie" && fits(it.type) }'));
  assert.ok(!home.includes('item(key = "foryou")'), "no mixed row named after two titles");
  assert.ok(!home.includes('item(key = "list:'), "no My List row on Home (REV 44)");
  assert.ok(home.includes('val orderedHome = remember(') && rows.includes('veraArrangeHome(') && home.includes('items(\n                orderedHome,\n                key = { it.itemKey }'));
  const models = readFileSync(androidKtPath('Models.kt'), 'utf8');
  assert.ok(models.includes('if (order.isEmpty()) return visible.withIndex().sortedWith(compareBy({ veraRank(it.value.name) }, { it.index })).map { it.value }'));
  assert.ok(readFileSync(androidKtPath('Stremio.kt'), 'utf8').includes('veraCallForViewer(who, "phone.veraNewForYou")'));
  // (REV 43: a MyAnimeList row says it's anime, unless the profile named it itself)
  assert.ok(models.includes('names[r.key]?.let { r.copy(name = it) } ?: veraName(r.name)'));
  assert.ok(models.includes('return if (rest.contains("anime", ignoreCase = true)) rest else "Anime $rest"'));
  // (spaces tidied, so "Prime  Video" films and "Prime Video" series are a pair, Films and Series added)
  assert.ok(models.includes('private val COLLAPSE_WS_RE = Regex("\\\\s+")'));
  assert.ok(models.includes('val name = raw.trim().replace(COLLAPSE_WS_RE, " ")'));
});

// Home's unarranged addon rows: which group a row's name puts it in (veraRank, Models.kt), run on the built Kotlin's
// own patterns (REV 48: words, so "Curated" isn't "rated" and "Imax Films" isn't the Max service's)
test("Home's row groups go by whole words", { skip: !phone }, () => {
  const models = readFileSync(androidKtPath('Models.kt'), 'utf8');
  const named = new Map([...models.matchAll(/private val (\w+_RE) = Regex\("((?:[^"\\]|\\.)*)"\)/g)].map(([, k, re]) => [k, re]));
  const body = models.slice(models.indexOf('internal fun veraRank('), models.indexOf('data class HomeLayout('));
  // (Kotlin's "\\b" in a string is the regex \b, as in JavaScript)
  const groups = [...body.matchAll(/(\w+_RE)\.containsMatchIn\(n\) -> (\d)/g)]
    .map(([, k, g]) => [named.get(k), Number(g)])
    .filter(([re]) => typeof re === 'string')
    .map(([re, g]) => [new RegExp(re.replace(/\\\\/g, '\\')), g]);
  assert.equal(groups.length, 4);
  const rank = (name) => { const n = name.toLowerCase(); const hit = groups.find(([re]) => re.test(n)); return hit ? hit[1] : 3; };
  assert.equal(rank('Curated Lists'), 3);
  assert.equal(rank('Top Rated Films'), 2);
  assert.equal(rank('Rated R'), 2);
  assert.equal(rank('Imax Films'), 3);
  assert.equal(rank('Max Films'), 4);
  assert.equal(rank('HBO Max Series'), 4);
  assert.equal(rank('Recommended for you'), 0);
});

test('a For you row saved before this update is built again at once; one saved now is kept (both ways of building it)', { skip }, () => {
  const fy = source.slice(source.indexOf('  const forYou = {'), source.indexOf('  const homeLayout = {'));
  assert.ok(fy.includes('data.profile === (cur.stremioId || null) && data.vera === this.VERSION && Date.now() - data.t < this.KEEP'));
  assert.ok(fy.includes('VERSION: 12,'), 'RecSys v3: lists made before RecSys v3 are made again');
  // REV 116: the phone's For you and New for you rows get each title's year (poster titles & years)
  for (const reply of ['items: data.list.map((i) =>', 'items: ((data && data.fresh) || []).map((i) =>']) {
    const at = source.indexOf(reply);
    assert.ok(at > 0 && source.slice(at, source.indexOf('\n', at)).includes('year: i.year || null'), reply);
  }
  assert.equal((fy.match(/finish\(\{ name:/g) || []).length, 2, "both ways of building a row save it with the same profile check");
});

test('For you: skips abandoned <10% watches as seeds, boosts matching language and multi-seed consensus', { skip }, async () => {
  const { p } = plugin();
  p.get = async (path) => {
    if (path === 'find/tt1') return { movie_results: [{ id: 1, genre_ids: [16], original_language: 'ja' }], tv_results: [] };
    if (path === 'find/tt2') return { movie_results: [{ id: 2, genre_ids: [16], original_language: 'ja' }], tv_results: [] };
    if (path === 'find/tt3') return { movie_results: [{ id: 3, genre_ids: [35], original_language: 'en' }], tv_results: [] };
    if (path === 'movie/1/recommendations') return { results: [
      { id: 101, title: 'English single', genre_ids: [16], original_language: 'en', release_date: '2020-01-01', poster_path: '/p101.jpg', vote_average: 8, vote_count: 500, popularity: 20 },
      { id: 102, title: 'Japanese single', genre_ids: [16], original_language: 'ja', release_date: '2020-01-01', poster_path: '/p102.jpg', vote_average: 8, vote_count: 500, popularity: 20 },
      { id: 103, title: 'Japanese consensus', genre_ids: [16], original_language: 'ja', release_date: '2020-01-01', poster_path: '/p103.jpg', vote_average: 8, vote_count: 500, popularity: 20 },
    ] };
    if (path === 'movie/2/recommendations') return { results: [
      { id: 103, title: 'Japanese consensus', genre_ids: [16], original_language: 'ja', release_date: '2020-01-01', poster_path: '/p103.jpg', vote_average: 8, vote_count: 500, popularity: 20 },
      { id: 104, title: 'Other anime', genre_ids: [16], original_language: 'ja', release_date: '2020-01-01', poster_path: '/p104.jpg', vote_average: 8, vote_count: 500, popularity: 20 },
    ] };
    if (path === 'movie/3/recommendations') return { results: [
      { id: 301, title: 'From abandoned film', genre_ids: [35], original_language: 'en', release_date: '2020-01-01', poster_path: '/p301.jpg', vote_average: 9, vote_count: 1000, popularity: 50 },
    ] };
    const m = path.match(/^movie\/(\d+)\/external_ids$/);
    if (m) return { imdb_id: `tt${m[1]}` };
    if (path.startsWith('discover/')) return { results: [] };
    throw new Error('unexpected ' + path);
  };
  const r = await p.forYou([
    { _id: 'tt1', type: 'movie', name: 'Anime 1', state: { lastWatched: ago(2), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 } },
    { _id: 'tt2', type: 'movie', name: 'Anime 2', state: { lastWatched: ago(4), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 } },
    { _id: 'tt3', type: 'movie', name: 'Abandoned', state: { lastWatched: ago(1), timesWatched: 0, duration: 6000000, overallTimeWatched: 60000 } },
  ], [], 30, 0);
  const ids = r.list.map((x) => x._id);
  assert.ok(!ids.includes('tt301'), 'abandoned <10% movie is not used as a positive seed');
  assert.ok(ids.indexOf('tt103') < ids.indexOf('tt102'), 'multi-seed consensus lifts tt103 above single-seed tt102');
  assert.ok(ids.indexOf('tt102') < ids.indexOf('tt101'), 'matching original language (ja) beats non-matching (en)');
  assert.ok(r.list.every((x) => x.year === '2020'), 'each title keeps its release year for the poster caption');

  // Brand-new profile with only <10% watches still falls back instead of returning empty
  const onlyAbandoned = await plugin().p.forYou([library[2]], [], 30, 0);
  assert.ok(onlyAbandoned && onlyAbandoned.list.some((x) => x._id === 'tt301'));
});

test("Home's new order for every profile, once: an order arranged before it gives way, hidden and renamed rows stay; one arranged after it is kept", { skip }, () => {
  const data = new Map();
  const ctx = {
    store: { get: (k, d) => (data.has(k) ? data.get(k) : d), set: (k, v) => data.set(k, v) },
    viewers: { current: () => ({ id: 'a' }) }, filterRows() {}, document: { querySelectorAll: () => [] }, Map, JSON, Object, Array,
  };
  const a = source.indexOf('  const homeLayout = {'), b = source.indexOf('\n  };\n', a);
  const h = runWithApiKeys(source.slice(a, b + 5) + '\nhomeLayout', ctx);
  h.apply = () => {};
  data.set('homeLayout:a', { order: ['x/movie/top', 'y/series/new'], hidden: ['z/movie/old'], names: { 'x/movie/top': 'Mine' } });
  const first = h.data();
  assert.deepEqual([...first.order], []);
  assert.deepEqual([...first.hidden], ['z/movie/old']);
  assert.equal(first.names['x/movie/top'], 'Mine');
  assert.equal(data.get('homeLayout:a').vera42, true, 'saved, so it syncs and happens once');
  // (arranged again, as the phone's Customise Home saves: order, hidden and names only)
  h.save({ order: ['y/series/new'], hidden: [], names: {} });
  assert.deepEqual([...h.data().order], ['y/series/new'], 'kept');
  assert.deepEqual([...h.data().order], ['y/series/new'], 'still kept');
  // (never arranged: nothing to reset)
  data.delete('homeLayout:a');
  assert.deepEqual([...h.data().order], []);
  assert.equal(data.has('homeLayout:a'), false);
});

test("For you falls back to dx.bi's row using the same library snapshot", { skip }, async () => {
  const { row } = recommendationRow({ premium: true, recommend: async () => null });
  row.recommended = async () => [{ id: 'tt2' }, { id: 'tt202', name: 'New pick' }];
  const sig = 'a|tt1';
  row.loading = sig;
  await row.load(row.seed(), sig);
  assert.deepEqual(Array.from(row.saved(sig).list, item => item._id), ['tt202']);
});

// (RecommendationSpec.lean, dismissed_never_recommended) Home's cached list and dx.bi's fallback rows go through the real
// veraSearch.activeDismissedIds: a title dismissed after the list was made, or with no library row, never shows
function dismissalRow({ recommend = async () => null, extra = {} } = {}) {
  const real = plugin();
  const now = Date.now();
  real.storage.set('vera.forYouSignals', JSON.stringify({ v: 1, byViewer: { 'a:p1': {
    tt777: { type: 'movie', name: 'Dismissed, no library row', seen: 1, seenAt: now - DAY, opens: 0, dwellMs: 0, openAt: 0, dismissedAt: now - 60e3 },
    tt778: { type: 'movie', name: 'Dismissed fresh pick', seen: 1, seenAt: now - DAY, opens: 0, dwellMs: 0, openAt: 0, dismissedAt: now - 120e3 },
    tt779: { type: 'movie', name: 'Came back to it', seen: 1, seenAt: now - DAY, opens: 1, dwellMs: 7000, openAt: now - 60e3, qualifyingDwellAt: now - 60e3, dismissedAt: now - 3600e3 },
  } } }));
  const calls = [];
  const veraSearch = Object.assign(Object.create(real.p), {
    forYou: recommend, get: tmdbGet(calls), libraryState: () => 'ok', libraryOnItsWay: () => false,
  });
  return recommendationRow({ extra: { veraSearch, ...extra } });
}

test("For you's cached list leaves out titles dismissed since it was made, on every surface, and keeps the stored copy", { skip }, () => {
  const { row, phone, storage } = dismissalRow();
  const sig = row.sig('a', row.seed()._id);
  const stored = { sig, profile: 'p1', t: Date.now() - 3600e3, vera: 12, source: 'vera', keyless: false, name: 'Recent anime film',
    list: [{ _id: 'tt101', type: 'movie' }, { _id: 'tt777', type: 'movie' }, { _id: 'tt779', type: 'movie' }],
    fresh: [{ _id: 'tt778', type: 'movie' }, { _id: 'tt501', type: 'movie' }] };
  storage.set('dxbi.forYou', JSON.stringify(stored));
  const shown = row.saved(sig);
  assert.deepEqual(Array.from(shown.list, (x) => x._id), ['tt101', 'tt779'], 'dismissed tt777 gone; tt779 came back to');
  assert.deepEqual(Array.from(shown.fresh, (x) => x._id), ['tt501']);
  assert.equal(JSON.parse(storage.get('dxbi.forYou')).list.length, 3, 'the stored list is kept as made');
  assert.equal(row.savedRaw(sig).list.length, 3);
  const fresh = phone.veraNewForYou();
  assert.deepEqual(Array.from(fresh.items, (x) => x.id), ['tt501'], "the phone's New for you too");
});

test("dx.bi's fallback rows (TMDB recommendations and Cinemeta genre lists) skip titles dismissed with no library row", { skip }, async () => {
  {
    const { row } = dismissalRow();
    row.recommended = async () => [{ id: 'tt777', name: 'Dismissed' }, { id: 'tt202', name: 'New pick' }, { id: 'tt779', name: 'Came back' }];
    const sig = 'a|tt1';
    row.loading = sig;
    await row.load(row.seed(), sig);
    assert.deepEqual(Array.from(row.saved(sig).list, (item) => item._id), ['tt202', 'tt779']);
    assert.ok(!row.savedRaw(sig).list.some((x) => x._id === 'tt777'), 'never stored either');
  }
  {
    const fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes('/meta/')) return { ok: true, json: async () => ({ meta: { genres: ['Animation'] } }) };
      if (u.includes('/catalog/')) return { ok: true, json: async () => ({ metas: [{ id: 'tt777', name: 'Dismissed' }, { id: 'tt303', name: 'Cinemeta pick' }] }) };
      return { ok: false };
    };
    const { row } = dismissalRow({ extra: { fetch: fetchImpl, AbortSignal } });
    row.recommended = async () => null;
    const sig = 'a|tt1';
    row.loading = sig;
    await row.load(row.seed(), sig);
    assert.deepEqual(Array.from(row.savedRaw(sig).list, (item) => item._id), ['tt303']);
  }
});

test('For you optional OpenRouter reranker reorders For you and New for you, ignores hallucinated IDs, retries on 400/422, handles array content, and falls back cleanly', { skip }, async () => {
  // Without an OpenRouter key, fetch is never called
  let calls = 0;
  const noKey = plugin({ fetchImpl: async () => { calls++; throw new Error('should not fetch'); } });
  const base = await noKey.reco.recs.forYou(library, []);
  assert.equal(calls, 0);
  assert.equal(base.aiFailed, false);

  // Build library with one truly abandoned movie (5 days ago), one freshly-started movie (1 day ago), and the three
  // timestamp cases RecommendationSpec.lean tells apart (classifyLibraryItem, inWatchedHistory):
  //  (a) a confirmed Core save: not removed or temp, lastWatched stamped by AddToLibrary, no progress -> WATCHLIST
  //  (b) a zero-duration (external player) watch with recorded activity -> watched history, never DROPPED
  //  (c) a temp row with only the timestamp -> ignored: neither DROPPED nor WATCHLIST
  const richLibrary = [
    library[0],
    library[1],
    { _id: 'tt3', type: 'movie', name: 'Comedy abandoned days ago', state: { lastWatched: ago(5), timesWatched: 0, duration: 6000000, overallTimeWatched: 60000 } },
    { _id: 'tt9', type: 'movie', name: 'Just started today', state: { lastWatched: ago(0.5), timesWatched: 0, duration: 6000000, overallTimeWatched: 60000 } },
    { _id: 'tt10', type: 'movie', name: 'Saved via Core', state: { lastWatched: ago(5), timesWatched: 0, duration: 0, overallTimeWatched: 0, timeOffset: 0 } },
    { _id: 'tt11', type: 'movie', name: 'External player watch', state: { lastWatched: ago(5), timesWatched: 0, duration: 0, overallTimeWatched: 600000 } },
    { _id: 'tt12', type: 'movie', name: 'Temp peek', temp: true, state: { lastWatched: ago(5), timesWatched: 0, duration: 0, overallTimeWatched: 0, timeOffset: 0 } },
    library[3],
  ];

  // With a chat model key: routes to /api/v1/chat/completions after catalog check, retries on 422, handles array content
  const seen = [];
  const withKey = plugin({
    aiKey: 'sk-or-test-123',
    aiModel: 'openai/gpt-oss-20b',
    fetchImpl: async (url, init) => {
      if (String(url).includes('/api/v1/models?output_modalities=decisions')) {
        return { ok: true, status: 200, json: async () => ({ data: [{ id: 'typesafe/jev-1.14' }, { id: 'liquid/d1.2' }] }) };
      }
      if (!String(url).includes('openrouter.ai')) return { ok: false, status: 404 };
      seen.push({ url, headers: init.headers, body: JSON.parse(init.body), hasSignal: !!init.signal });
      // Simulate a model that rejects response_format/reasoning with HTTP 422 on the first try
      if (seen.length === 1) return { ok: false, status: 422 };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              // Array-part content format (OpenAI / OpenRouter multimodal text parts)
              content: [{ type: 'text', text: '```json\n{"movie":[201,999999,201,103],"fresh_movie":[503,501]}\n```' }],
            },
          }],
        }),
      };
    },
  });
  const origGet = withKey.p.get;
  withKey.p.get = async (path, params) => {
    if (path === 'discover/movie') {
      return {
        results: [
          { id: 501, title: 'New anime film', genre_ids: [16], release_date: recent, vote_average: 8, vote_count: 400, popularity: 50 },
          { id: 503, title: 'Second new anime film', genre_ids: [16], release_date: recent, vote_average: 7.5, vote_count: 200, popularity: 30 },
        ],
      };
    }
    return origGet(path, params);
  };
  const reranked = await withKey.reco.recs.forYou(richLibrary, [], 30, 20, ['Hidden Soap Opera']);
  assert.equal(reranked.aiFailed, false);
  assert.equal(seen.length, 2, 'retries once without response_format/reasoning on HTTP 422');
  assert.equal(seen[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(seen[0].headers.Authorization, 'Bearer sk-or-test-123');
  assert.equal(seen[0].body.model, 'openai/gpt-oss-20b');
  assert.equal(seen[0].body.max_tokens, 2048, 'high enough max_tokens for JSON + reasoning headroom');
  assert.ok(seen[0].hasSignal, 'uses AbortSignal timeout');
  assert.ok(seen[0].body.response_format && seen[0].body.reasoning, 'first try sends response_format and low reasoning effort');
  assert.equal(seen[1].body.response_format, undefined, 'retry drops response_format');
  assert.equal(seen[1].body.reasoning, undefined, 'retry drops reasoning');
  const promptText = seen[0].body.messages[0].content;
  assert.ok(promptText.includes('HIDDEN_NOT_INTERESTED') && promptText.includes('Hidden Soap Opera'), 'sends hidden titles as strong negative signal');
  assert.ok(promptText.includes('DROPPED_OR_SKIPPED') && promptText.includes('Comedy abandoned days ago'), 'sends truly abandoned watch (>=2 days old) as negative signal');
  assert.ok(!promptText.includes('Just started today'), 'does not treat freshly-started (<2 days) title as dropped');
  const droppedLine = promptText.split('\n').find((l) => l.startsWith('DROPPED_OR_SKIPPED')) || '';
  const watchlistLine = promptText.split('\n').find((l) => l.startsWith('WATCHLIST MOVIE')) || '';
  // (a) RecommendationSpec.lean, saved_with_core_lastWatched_still_watchlist: Core's AddToLibrary stamp is a save
  assert.ok(watchlistLine.includes('Saved via Core'), '(a) confirmed Core save: a watchlist seed even with lastWatched');
  assert.ok(!droppedLine.includes('Saved via Core'), '(a) confirmed Core save is never dropped');
  // (b) isDropped needs a duration: a zero-duration watch with activity is watched history, not dropped nor saved
  assert.ok(!droppedLine.includes('External player watch'), '(b) zero-duration watch with activity is not dropped');
  assert.ok(!watchlistLine.includes('External player watch'), '(b) a watch with activity is not a watchlist seed');
  // (c) temp_without_activity_not_watched_history: a temp timestamp-only row is ignored
  assert.ok(!droppedLine.includes('Temp peek'), '(c) temp timestamp-only row is not dropped');
  assert.ok(!watchlistLine.includes('Temp peek'), '(c) temp timestamp-only row is not a watchlist seed');
  const movieIds = reranked.list.filter((x) => x.type === 'movie').map((x) => x._id);
  assert.equal(movieIds[0], 'tt201', 'AI top pick comes first');
  assert.equal(movieIds[1], 'tt103', 'AI second pick comes second (hallucinated 999999 and duplicate 201 dropped)');
  assert.ok(!movieIds.includes('tt999999'), 'hallucinated id rejected');
  assert.ok(movieIds.includes('tt102') && movieIds.includes('tt101'), 'remaining TMDB candidates kept as tail');
  assert.deepEqual(Array.from(reranked.fresh, (x) => x._id), ['tt503', 'tt501'], 'New for you reranked in the same call');

  // Also reranks fresh_movie when main list has <= 1 candidate (using chat model)
  const freshOnlySeen = [];
  const freshOnly = plugin({
    aiKey: 'sk-or-test-123',
    aiModel: 'google/gemini-2.5-flash-lite',
    fetchImpl: async (url, init) => {
      if (String(url).includes('/api/v1/models')) return { ok: true, status: 200, json: async () => ({ data: [{ id: 'typesafe/jev-1.14' }] }) };
      if (!String(url).includes('openrouter.ai')) return { ok: false, status: 404 };
      freshOnlySeen.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"fresh_movie":[503,501]}' } }] }) };
    },
  });
  freshOnly.p.get = async (path) => {
    if (path === 'find/tt1') return { movie_results: [{ id: 1, genre_ids: [16], original_language: 'ja' }], tv_results: [] };
    if (path === 'movie/1/recommendations') return { results: [{ id: 102, title: 'Only one', genre_ids: [16], release_date: '2020-01-01', poster_path: '/p102.jpg' }] };
    if (path === 'discover/movie') return { results: [
      { id: 501, title: 'New 1', genre_ids: [16], release_date: recent, vote_average: 8, vote_count: 400, popularity: 50 },
      { id: 503, title: 'New 2', genre_ids: [16], release_date: recent, vote_average: 7.5, vote_count: 200, popularity: 30 },
    ] };
    const m = path.match(/^movie\/(\d+)\/external_ids$/);
    if (m) return { imdb_id: `tt${m[1]}` };
    return { results: [] };
  };
  const freshOnlyOut = await freshOnly.reco.recs.forYou([library[0]], []);
  assert.equal(freshOnlySeen.length, 1, 'calls reranker when fresh has >1 even if list has 1');
  assert.deepEqual(Array.from(freshOnlyOut.fresh, (x) => x._id), ['tt503', 'tt501']);

  // HTTP 500, network failure, and bad JSON all fall back silently to TMDB order, flag aiFailed, and log without leaking the key
  for (const fetchImpl of [
    async () => ({ ok: false, status: 500 }),
    async () => { throw new Error('offline'); },
    async () => ({ ok: true, status: 200, json: async () => ({ answers: null }) }),
  ]) {
    const fb = plugin({ aiKey: 'sk-or-test-123', fetchImpl });
    const out = await fb.reco.recs.forYou(library, []);
    assert.equal(out.aiFailed, true, 'marks transient AI failure for shorter retry TTL');
    assert.ok(fb.logs.length > 0 && !fb.logs.join(' ').includes('sk-or-test-123'), 'logs non-secret failure reason');
    assert.ok(fb.ai.statusLine().includes('failed'), 'records non-secret failure status for Settings');
    // Seed picks stay in their deterministic TMDB order (discover expansion appends at the end)
    const baseIds = Array.from(base.list, (x) => x._id);
    assert.deepEqual(Array.from(out.list, (x) => x._id).slice(0, baseIds.length), baseIds);
  }
});

test('OpenRouter Decisions API (Jev default & Perplexity Decider): routes to /api/alpha/decisions, sends hidden/dropped/overviews, blends with diversity, handles refusals and :free fallback', { skip }, async () => {
  // Default model (typesafe/jev-1.14) routes straight to /api/alpha/decisions with 0 catalog calls
  const calls = [];
  const jev = plugin({
    aiKey: 'sk-or-jev-key',
    fetchImpl: async (url, init) => {
      if (!String(url).includes('openrouter.ai')) return { ok: false, status: 404 };
      const body = JSON.parse(init.body);
      calls.push({ url, headers: init.headers, body });
      const answers = {};
      for (const k of Object.keys(body.questions)) {
        if (k === 'm_201') answers[k] = { type: 'score', score: 2.95, probabilities: { '0': 0.01, '1': 0.01, '2': 0.02, '3': 0.96 }, confidence: 0.95 };
        else if (k === 'm_103') answers[k] = { type: 'score', score: 2.8, probabilities: { '0': 0.02, '1': 0.05, '2': 0.1, '3': 0.83 }, confidence: 0.9 };
        else if (k === 'm_102') answers[k] = { type: 'refusal' };
        else if (k === 'm_503') answers[k] = { type: 'score', score: 2.9, probabilities: { '0': 0.01, '3': 0.9 }, confidence: 0.9 };
        else if (k === 'm_501') answers[k] = { type: 'score', score: 0.4, probabilities: { '0': 0.7, '1': 0.2, '2': 0.1, '3': 0 }, confidence: 0.85 };
        else answers[k] = { type: 'score', score: 1.0, probabilities: { '0': 0.2, '1': 0.6, '2': 0.2, '3': 0 }, confidence: 0.8 };
      }
      return { ok: true, status: 200, json: async () => ({ answers }) };
    },
  });
  const origGet = jev.p.get;
  jev.p.get = async (path, params) => {
    if (path === 'discover/movie') {
      return {
        results: [
          { id: 501, title: 'New anime film', overview: 'A slow daytime soap about accountants.', genre_ids: [16], release_date: recent, vote_average: 8, vote_count: 400, popularity: 50 },
          { id: 503, title: 'Second new anime film', overview: 'A tense cyberpunk heist inside a dream archive.', genre_ids: [16], release_date: recent, vote_average: 7.5, vote_count: 200, popularity: 30 },
        ],
      };
    }
    return origGet(path, params);
  };
  const jevOut = await jev.reco.recs.forYou([
    library[0],
    library[1],
    { _id: 'tt3', type: 'movie', name: 'Dropped Romcom', state: { lastWatched: ago(4), timesWatched: 0, duration: 6000000, overallTimeWatched: 60000 } },
    library[3],
  ], [], 30, 20, ['Hidden Reality Show']);
  assert.equal(jevOut.aiFailed, false);
  assert.ok(calls.length >= 1 && calls.every((c) => c.url === 'https://openrouter.ai/api/alpha/decisions'), 'uses Decisions API endpoint directly');
  assert.equal(calls[0].body.model, 'typesafe/jev-1.14', 'defaults to Jev 1.14');
  assert.ok(calls[0].body.state.includes('HIDDEN / NOT INTERESTED') && calls[0].body.state.includes('Hidden Reality Show'), 'includes hidden title names in state');
  assert.ok(calls[0].body.state.includes('ABANDONED EARLY') && calls[0].body.state.includes('Dropped Romcom'), 'includes abandoned title names in state');
  assert.ok(calls[0].body.state.includes('[A24 | slow burn, cyberpunk]') && calls[0].body.state.includes('[HBO | ensemble cast, philosophy]'), 'includes warmed TMDB keywords and network/studio tags for watched seeds');
  const movieBatch = calls.find((c) => c.body.questions.m_503);
  assert.ok(movieBatch, 'movie batch contains deduplicated list + fresh keys');
  assert.ok(movieBatch.body.questions.m_503.instructions.includes('cyberpunk heist'), 'recent New for you candidate includes truncated TMDB overview');
  assert.equal(jevOut.list.filter((x) => x.type === 'movie')[0]._id, 'tt201', 'highest Jev score lifts tt201 to #1');
  assert.deepEqual(Array.from(jevOut.fresh, (x) => x._id), ['tt503', 'tt501'], 'Jev lifts tt503 over low-scoring tt501 in New for you');
  assert.ok(jev.ai.statusLine().includes('typesafe/jev-1.14') && jev.ai.statusLine().includes('scored'), 'records last-run status for Settings');

  // Deep-pool candidate (e.g. rank #120 from TMDB discover) with a top Jev score beats mediocre rank #1
  const deepList = Array.from({ length: 130 }, (_, i) => [
    1000 + i,
    `Candidate ${i}`,
    '',
    [18],
    '2020-01-01',
    0,
    7.8,
    1000,
    25,
    'en',
  ]);
  const deepScores = new Map(deepList.map(([id], i) => [
    id,
    i === 120
      ? { score: 2.9, p0: 0.01, conf: 0.85 }
      : { score: 1.2, p0: 0.2, conf: 0.85 },
  ]));
  const deepOut = jev.ai.blendAndDiversifyForYou(deepList, deepScores, new Map(), 150, null, (r) => jev.reco.recs.forYouQuality(r));
  assert.equal(deepOut.list[0][0], 1120, 'strong Jev pick from rank #120 beats mediocre TMDB #1');

  // Franchise spacing: 3 sequels with identical high Jev scores don't pile up ahead of a different strong movie
  const seqList = [
    [1, 'John Wick', '', [28], '2014-01-01', 0, 8, 5000, 50, 'en'],
    [2, 'John Wick: Chapter 2', '', [28], '2017-01-01', 0, 8, 5000, 50, 'en'],
    [3, 'John Wick: Chapter 3', '', [28], '2019-01-01', 0, 8, 5000, 50, 'en'],
    [4, 'Sicario', '', [80, 53], '2015-01-01', 0, 8, 5000, 50, 'en'],
  ];
  const scoreMap = new Map([
    [1, { score: 2.9, p0: 0, conf: 0.9 }],
    [2, { score: 2.9, p0: 0, conf: 0.9 }],
    [3, { score: 2.9, p0: 0, conf: 0.9 }],
    [4, { score: 2.85, p0: 0, conf: 0.9 }],
  ]);
  const div = jev.ai.blendAndDiversifyForYou(seqList, scoreMap, new Map(), 10, null, (r) => jev.reco.recs.forYouQuality(r));
  assert.equal(div.list[0][1], 'John Wick');
  assert.equal(div.list[1][1], 'Sicario', 'franchise penalty spaces sequels apart');

  // :free Perplexity Decider auto-falls back to flash-v1.3:free on HTTP 429, and catalog discovery works for other decision models
  const freeModelsSeen = [];
  const freePlug = plugin({
    aiKey: 'sk-or-free',
    aiModel: 'perplexity/pplx-decider-v1.3:free',
    fetchImpl: async (url, init) => {
      if (!String(url).includes('openrouter.ai')) return { ok: false, status: 404 };
      const body = JSON.parse(init.body);
      freeModelsSeen.push(body.model);
      if (freeModelsSeen.length === 1) return { ok: false, status: 429 };
      const answers = Object.fromEntries(Object.keys(body.questions).map((k) => [k, { type: 'score', score: k === 'm_201' ? 3 : 1, probabilities: { '0': 0 }, confidence: 0.9 }]));
      return { ok: true, status: 200, json: async () => ({ answers }) };
    },
  });
  const freeOut = await freePlug.reco.recs.forYou(library, []);
  assert.equal(freeOut.aiFailed, false);
  assert.deepEqual(freeModelsSeen, ['perplexity/pplx-decider-v1.3:free', 'perplexity/pplx-decider-flash-v1.3:free']);

  // Multi-DB tag enrichment merges TMDB keywords/network, AniList community tags, installed TVDB/addon labels, and TVmaze
  const tagPlug = plugin({
    aiKey: 'sk-or-tags',
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('graphql.anilist.co')) {
        return { ok: true, status: 200, json: async () => ({ data: { Media: { tags: [{ name: 'Seinen', rank: 88, isMediaSpoiler: false }, { name: 'Spoiler Twist', rank: 90, isMediaSpoiler: true }], studios: { nodes: [{ name: 'Madhouse' }] } } } }) };
      }
      if (u.includes('aiometadata.example/meta/series/tt4.json')) {
        return { ok: true, status: 200, json: async () => ({ meta: { tags: ['TVDB Classic'], genres: ['Fantasy'], network: 'TV Tokyo' } }) };
      }
      if (u.includes('api.tvmaze.com/lookup/shows?imdb=tt4')) {
        return { ok: true, status: 200, json: async () => ({ type: 'Animation', genres: ['Adventure'], network: { name: 'Nippon TV' } }) };
      }
      return { ok: false, status: 404 };
    },
  });
  const enriched = await tagPlug.reco.tags.fetchTitleTags({
    type: 'series', tmdbId: 4, title: 'Frieren', imdbId: 'tt4', isAnime: true, full: true, addonBase: 'https://aiometadata.example',
  });
  assert.equal(enriched.net, 'HBO');
  assert.ok(enriched.tags.includes('ensemble cast'), 'keeps TMDB keywords');
  assert.ok(enriched.tags.includes('Seinen'), 'merges non-spoiler AniList tags');
  assert.ok(!enriched.tags.includes('Spoiler Twist'), 'skips spoiler AniList tags');
  assert.ok(enriched.tags.includes('TVDB Classic'), 'merges installed TVDB/metadata addon tags');
  assert.ok(enriched.tags.includes('Animation'), 'merges TVmaze show type');
  assert.equal(tagPlug.ai.DECISION_LIST_MAX, 300, 'scores up to 300 candidates per media type');

  // Catalog discovery detects non-regex decision models (e.g. liquid/d1.2) and caches compactly in localStorage
  let catalogHits = 0;
  const discPlug = plugin({
    aiKey: 'sk-or-disc',
    fetchImpl: async (url) => {
      if (String(url).includes('/api/v1/models?output_modalities=decisions')) {
        catalogHits++;
        return { ok: true, status: 200, json: async () => ({ data: [{ id: 'liquid/d1.2' }, { id: 'typesafe/jev-1.14' }] }) };
      }
      throw new Error('unexpected ' + url);
    },
  });
  assert.equal(await discPlug.ai.isDecisionModel('liquid/d1.2'), true);
  assert.equal(await discPlug.ai.isDecisionModel('liquid/d1.2'), true, 'reads cached decision model list');
  assert.equal(catalogHits, 1, 'fetches decision models catalog only once per 24h');
  assert.equal(await discPlug.ai.isDecisionModel('google/gemini-2.5-flash-lite'), false);
});

test('tags: TVDB adds its sub-genres and settings with its own share, so TMDB keywords cannot crowd them out (REV 114)', { skip }, async () => {
  let logins = 0;
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const tagPlug = plugin({
    tvdbKey: 'tvdb-k',
    fetchImpl: async (url) => {
      const u = String(url);
      if (u === 'https://api4.thetvdb.com/v4/login') { logins++; return ok({ data: { token: 'jwt' } }); }
      if (u.includes('/v4/search/remoteid/tt4')) return ok({ data: [{ series: { id: 77 } }] });
      if (u === 'https://api4.thetvdb.com/v4/series/77/extended?short=true') {
        return ok({ data: {
          genres: [{ name: 'Anime' }],
          tags: [
            { tagName: 'Geographic Location', name: 'North America' },
            { tagName: 'Relationship Types', name: 'Co-workers' },
            { tagName: 'Sub-Genre', name: 'Dark Comedy' },
          ],
          originalNetwork: { name: 'Nippon TV' },
        } });
      }
      return { ok: false, status: 404 };
    },
  });
  // (TMDB with a dozen keywords: before, its first 8 filled every slot)
  tagPlug.p.get = async () => ({ keywords: { results: Array.from({ length: 12 }, (_, i) => ({ name: `keyword ${i}` })) }, networks: [{ name: 'HBO' }] });
  const r = await tagPlug.reco.tags.fetchTitleTags({ type: 'series', tmdbId: 4, title: 'X', imdbId: 'tt4', full: true });
  assert.deepEqual(Array.from(r.tags.slice(0, 5)), ['keyword 0', 'keyword 1', 'keyword 2', 'keyword 3', 'keyword 4']);
  assert.deepEqual(Array.from(r.tags.slice(5, 8)), ['Dark Comedy', 'Co-workers', 'Anime'], 'TVDB: sub-genre first, then the rest, then its genres');
  assert.ok(!r.tags.includes('North America'), 'no broad places');
  assert.ok(r.tags.includes('keyword 5') && r.tags.length <= 14, 'the room left goes to the rest');
  assert.equal(r.net, 'HBO');
  assert.equal(r.tvdb, true);
  await tagPlug.reco.tags.fetchTitleTags({ type: 'series', tmdbId: 4, title: 'X', imdbId: 'tt4', full: true });
  assert.equal(logins, 1, 'one TVDB login for many titles');
  // Without a key TVDB isn't asked, and the entry says so (filled in when a key is added)
  const plain = plugin({ fetchImpl: async () => ({ ok: false, status: 404 }) });
  plain.p.get = tagPlug.p.get;
  const r2 = await plain.reco.tags.fetchTitleTags({ type: 'series', tmdbId: 4, title: 'X', imdbId: 'tt4', full: true });
  assert.equal(r2.tvdb, false);
  assert.equal(r2.tags.length, 8, 'TMDB keywords: its first 8, as before');
  // TVDB failing (here a refused token) doesn't count as asked: the title gets TVDB's tags on a later warm,
  // and the refused token is dropped so the next title logs in again
  let logins2 = 0;
  const down = plugin({
    tvdbKey: 'tvdb-k',
    fetchImpl: async (url) => {
      const u = String(url);
      if (u === 'https://api4.thetvdb.com/v4/login') { logins2++; return ok({ data: { token: 'jwt' } }); }
      if (u.includes('/v4/search/remoteid/')) return { ok: false, status: 401, json: async () => ({}) };
      return { ok: false, status: 404 };
    },
  });
  down.p.get = tagPlug.p.get;
  const r3 = await down.reco.tags.fetchTitleTags({ type: 'series', tmdbId: 4, title: 'X', imdbId: 'tt4', full: true });
  assert.equal(r3.tvdb, false, 'a failed TVDB answer leaves the title to be asked again');
  await down.reco.tags.fetchTitleTags({ type: 'series', tmdbId: 4, title: 'X', imdbId: 'tt4', full: true });
  assert.equal(logins2, 2, 'a refused token is dropped');
});

test('For you cache signature changes with OpenRouter key or model without storing the raw key, aligns blank with default, uses short TTL on AI failure, and New for you matches it', { skip }, async () => {
  let failAi = false;
  const { row, phone, settings } = recommendationRow({
    recommend: async () => ({
      name: 'My row',
      list: [{ _id: 'tt202', type: 'movie', name: 'My pick' }],
      fresh: [{ _id: 'tt501', type: 'movie', name: 'New pick' }],
      aiFailed: failAi,
    }),
  });
  assert.equal(row.sig('a', 'tt1'), 'a|tt1');
  settings.veraOpenRouterKey = 'sk-or-secret-value';
  settings.veraAiModel = '';
  const sigBlank = row.sig('a', 'tt1');
  settings.veraAiModel = 'typesafe/jev-1.14';
  const sigDefault = row.sig('a', 'tt1');
  assert.equal(sigBlank, sigDefault, 'blank model aligns with default model signature');
  assert.ok(sigDefault.startsWith('a|tt1|ai:'));
  assert.ok(!sigDefault.includes('sk-or-secret-value'), 'raw API key is never stored in sig');
  settings.veraAiModel = 'openai/gpt-oss-20b';
  const sigCustom = row.sig('a', 'tt1');
  assert.notEqual(sigCustom, sigDefault, 'changing AI model invalidates cached row');
  // phone.forYou() saves with the seed's sig, and phone.veraNewForYou() reads the same sig
  const seed = row.seed();
  const seedSig = row.sig('a', seed._id);
  await row.load(seed, seedSig);
  assert.equal((await phone.forYou()).items[0].id, 'tt202');
  assert.equal(phone.veraNewForYou().items[0].id, 'tt501');
  // Transient AI failure saves with ~10 min TTL instead of 6 hours
  failAi = true;
  await row.load(seed, seedSig);
  const saved = row.saved(seedSig);
  assert.ok(saved, 'fallback row is still saved');
  const remaining = row.KEEP - (Date.now() - saved.t);
  assert.ok(remaining > 9 * 60e3 && remaining <= 10 * 60e3 + 5000, `short retry TTL (~10m), got ${Math.round(remaining / 1000)}s`);
  // Clearing the key reverts sig cleanly to base
  settings.veraOpenRouterKey = '';
  assert.equal(row.sig('a', 'tt1'), 'a|tt1');
});

test('OpenRouter API key is scrubbed from Report a problem, masked in web Settings, and follows the account encrypted like the TMDB key (REV 117)', { skip }, () => {
  // one credential manifest (vera/core/credentials.js) holds it, and every secret list reads that manifest
  assert.ok(source.includes('const CREDENTIAL_KEYS = Object.freeze(["tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey"]);'), 'the credential manifest lists veraOpenRouterKey');
  assert.ok(source.includes('get SECRET() { return new Set(CREDENTIAL_KEYS); }'), 'webSettings.SECRET masks veraOpenRouterKey');
  assert.ok(source.includes('for (const k of [...CREDENTIAL_KEYS, ...LOCAL_SECRET_SETTINGS])'), 'report.collect scrubs veraOpenRouterKey');
  const sharedMatch = source.match(/const SHARED_SETTINGS = \[([^\]]+)\]/);
  assert.ok(sharedMatch, 'SHARED_SETTINGS present');
  for (const k of ['veraOpenRouterKey', 'veraAiModel', 'veraAiBillboard', 'veraAiPosterCheck']) {
    assert.ok(sharedMatch[1].includes(`"${k}"`), `${k} follows the account (REV 117)`);
    assert.ok(source.match(/newSettingFields: \[([^\]]+)\]/)[1].includes(`"${k}"`), `${k} is left out for an older sync service`);
  }
  // the key is one of the API keys a recovery key encrypts, on the page and in the sync service
  assert.ok(source.includes('  const fields = [...CREDENTIAL_KEYS];'), 'the vault encrypts veraOpenRouterKey');
  assert.ok(source.includes('      const fields = CREDENTIAL_KEYS;'), "and the vault's check does too");
  const worker = readFileSync(join(process.env.VERA_BUILD || _veraRepoRoot, 'tools/profile-sync/worker.js'), 'utf8');
  assert.ok(worker.includes('const API_KEYS = ["tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey"];'), 'the Worker keeps it encrypted once the account is');
  assert.ok(source.includes('const LOCAL_SECRET_SETTINGS = Object.freeze(["veraBorrowedKey"]);'), 'only borrowed keys are device-local');
});

test('Saved Library / Watchlist, poster impressions (shown & skipped), and title-page dwell signals shape For you per profile', { skip }, async () => {
  const seenStates = [];
  const plug = plugin({
    aiKey: 'sk-or-signals',
    fetchImpl: async (url, init) => {
      if (!String(url).includes('openrouter.ai')) return { ok: false, status: 404 };
      const body = JSON.parse(init.body);
      seenStates.push(body.state);
      // Give equal Jev scores to tt102 and tt103 so impression fatigue & dwell decide cleanly
      const answers = Object.fromEntries(Object.keys(body.questions).map((k) => [
        k,
        { type: 'score', score: 2.5, probabilities: { '0': 0.02, '3': 0.7 }, confidence: 0.9 },
      ]));
      return { ok: true, status: 200, json: async () => ({ answers }) };
    },
  });

  // 1. Signal recording enforces active viewer ID and 2-hour session bucket for impressions
  assert.equal(plug.reco.signals.noteForYouSignal('wrong-viewer', { kind: 'seen', items: [{ id: 'tt102', type: 'movie', name: 'Anime pick' }] }).ok, false);
  const s1 = plug.reco.signals.noteForYouSignal('a', { kind: 'seen', items: [{ id: 'tt102', type: 'movie', name: 'Anime pick' }] });
  assert.equal(s1.changed, true);
  const s2 = plug.reco.signals.noteForYouSignal('a', { kind: 'seen', items: [{ id: 'tt102', type: 'movie', name: 'Anime pick' }] });
  assert.equal(s2.changed, false, 'within 2h window does not double-count impression');
  // Record explored title page (>=5s dwell) on tt103, quick bounce (<2.5s) on tt101, and 5 untouched impressions on tt102
  plug.reco.signals.noteForYouSignal('a', { kind: 'dwell', id: 'tt103', type: 'movie', name: 'Second anime pick', ms: 12000 });
  plug.reco.signals.noteForYouSignal('a', { kind: 'dwell', id: 'tt101', type: 'movie', name: 'Off taste, ranked first', ms: 1200 });
  const rawSig = JSON.parse(plug.storage.get('vera.forYouSignals'));
  rawSig.byViewer.a.tt102.seen = 5;
  plug.storage.set('vera.forYouSignals', JSON.stringify(rawSig));
  // Seed mem.imdb so reverse lookup maps TMDB 102/103 -> tt102/tt103 (just as previously shown rows already have)
  plug.storage.set('vera.forYouTmdb', JSON.stringify({
    v: 4, ids: {}, recs: {}, disc: {},
    imdb: { 'movie/101': 'tt101', 'movie/102': 'tt102', 'movie/103': 'tt103', 'movie/201': 'tt201' },
  }));

  // Include a saved-but-unwatched movie (tt2) as Watchlist intent (no lastWatched)
  const libWithWatchlist = [
    library[0],
    { _id: 'tt2', type: 'movie', name: 'Saved Watchlist Anime', _ctime: ago(3), state: {} },
    library[3],
  ];
  const out = await plug.reco.recs.forYou(libWithWatchlist, []);
  const movieIds = out.list.filter((x) => x.type === 'movie').map((x) => x._id);
  assert.ok(!movieIds.includes('tt2'), 'saved watchlist title is never recommended back');
  assert.ok(movieIds.includes('tt201'), 'saved watchlist title acts as a TMDB recommendation seed');
  assert.ok(movieIds.indexOf('tt103') < movieIds.indexOf('tt102'), 'explored (>=5s dwell) tt103 beats repeatedly ignored (5 impressions) tt102');
  const st = seenStates[0] || '';
  assert.ok(st.includes('SAVED TO WATCHLIST') && st.includes('Saved Watchlist Anime'), 'sends saved Library titles to Jev');
  assert.ok(st.includes('EXPLORED TITLE PAGES') && st.includes('Second anime pick'), 'sends >=5s dwelled titles to Jev');
  assert.ok(st.includes('REPEATEDLY SHOWN & PASSED OVER') && st.includes('Anime pick') && st.includes('Off taste, ranked first'), 'sends 4+ ignored & quick-bounced titles to Jev');

  // Watchlist-only profile (zero watches yet) still produces recommendations from saved Library titles
  const watchlistOnly = await plugin().p.forYou([
    { _id: 'tt2', type: 'movie', name: 'Saved Watchlist Anime', _ctime: ago(2), state: {} },
  ], []);
  assert.ok(watchlistOnly && watchlistOnly.list.some((x) => x._id === 'tt201'), 'watchlist-only profile builds For you');

  // Watchlist-only profile also works end-to-end through forYou.seed() -> phone.forYou() -> phone.veraNewForYou()
  const wlRow = recommendationRow({
    premium: true,
    recommend: async () => ({
      name: 'Watchlist row',
      list: [{ _id: 'tt201', type: 'movie', name: 'From the older film' }],
      fresh: [{ _id: 'tt501', type: 'movie', name: 'New anime film' }],
    }),
  });
  wlRow.state.history = [
    { _id: 'tt1', type: 'movie', name: 'Older saved', _ctime: ago(10), state: {} },
    { _id: 'tt2', type: 'movie', name: 'Newer saved', _ctime: ago(2), state: {} },
  ];
  const wlSeed = wlRow.row.seed();
  assert.equal(wlSeed._id, 'tt2', 'forYou.seed() falls back to newest saved-but-unwatched title');
  const wlSig = wlRow.row.sig('a', wlSeed._id);
  await wlRow.row.load(wlSeed, wlSig);
  assert.equal((await wlRow.phone.forYou()).items[0].id, 'tt201');
  assert.equal(wlRow.phone.veraNewForYou().items[0].id, 'tt501');
});

test('Review Round 1 regressions: #21+ saved & skipIds excluded before AI, failed tag fetches uncached, no MDBList, null scores skipped, XSS-safe status, :free cap', { skip }, async () => {
  // 1. Saved #21+ and cached skipIds (hidden) are excluded from AI questions before calling OpenRouter
  const sentQuestionKeys = [];
  const skipPlug = plugin({
    aiKey: 'sk-or-reg',
    fetchImpl: async (url, init) => {
      if (!String(url).includes('openrouter.ai')) return { ok: false, status: 404 };
      const body = JSON.parse(init.body);
      sentQuestionKeys.push(...Object.keys(body.questions));
      const answers = Object.fromEntries(Object.keys(body.questions).map((k) => [
        k,
        k === 'm_102'
          ? { type: 'score', score: '   ', probabilities: { '0': null }, confidence: null }
          : { type: 'score', score: 2.5, probabilities: { '0': 0.05 }, confidence: 0.85 },
      ]));
      return { ok: true, status: 200, json: async () => ({ answers }) };
    },
  });
  // Pre-seed mem.ids with real tuple [tmdbId, genres, lang] for tt103 (saved #21+, NOT in mem.imdb so `have` must catch it)
  // and mem.imdb for tt101 (hidden skipId, so `skipImdb` must catch it independently)
  skipPlug.storage.set('vera.forYouTmdb', JSON.stringify({
    v: 4,
    ids: { tt103: [103, [16], 'ja'] },
    recs: {},
    disc: {},
    imdb: { 'movie/101': 'tt101', 'movie/102': 'tt102' },
  }));
  const extraSaved = Array.from({ length: 21 }, (_, idx) => ({
    _id: idx === 20 ? 'tt103' : `tt990${idx}`,
    type: 'movie',
    name: `Saved ${idx}`,
    _ctime: ago(idx + 1),
    state: {},
  }));
  const regOut = await skipPlug.reco.recs.forYou([library[0], ...extraSaved], ['tt101']);
  assert.ok(!sentQuestionKeys.includes('m_103'), 'saved title #21+ is excluded via mem.ids before OpenRouter scoring');
  assert.ok(!sentQuestionKeys.includes('m_101'), 'hidden skipId is excluded via mem.imdb before OpenRouter scoring');
  assert.ok(sentQuestionKeys.includes('m_102'), 'm_102 was sent to OpenRouter');
  assert.ok(regOut && regOut.list.some((x) => x._id === 'tt102'), 'whitespace/null score keeps item in fallback tail');
  const regStatus = JSON.parse(skipPlug.storage.get('vera.aiStatus'));
  assert.equal(regStatus.scored, sentQuestionKeys.length - 1, 'whitespace-only score for m_102 is skipped rather than counted as 0');

  // 2. fetchTitleTags returns null on failure (not cached for 30 days) and never calls MDBList
  let mdblistCalled = false;
  const failTagPlug = plugin({
    aiKey: 'sk-or-tags',
    fetchImpl: async (url) => {
      if (String(url).includes('mdblist.com')) mdblistCalled = true;
      return { ok: false, status: 500 };
    },
  });
  failTagPlug.p.get = async () => null;
  const failedTag = await failTagPlug.reco.tags.fetchTitleTags({ type: 'movie', tmdbId: 999, title: 'Missing', imdbId: 'tt999', full: true });
  assert.equal(failedTag, null, 'failed tag enrichment returns null instead of poisoning cache');
  assert.equal(mdblistCalled, false, 'background tag enrichment does not burn MDBList quota');

  // 3. aiStatusLine strips HTML characters for Electron legacy settings modal safety & :free caps are bounded
  skipPlug.ai.saveStatus({ model: '<img src=x onerror=alert(1)>', ok: false, reason: '<script>x</script>', ms: 100 }, 'forYou');
  const line = skipPlug.ai.statusLine();
  assert.ok(!/[<>&"']/.test(line), `aiStatusLine must strip HTML chars, got: ${line}`);
  assert.equal(skipPlug.ai.DECISION_FREE_LIST_MAX, 120, ':free decision list cap avoids 25s sequential timeout');
  assert.equal(skipPlug.ai.DECISION_FREE_FRESH_MAX, 30, ':free decision fresh cap');

  // 4. saveAiStatus refreshes plain-object SCHEMA copies on both desktop Electron and Android Phone/TV (IN_TV=true)
  const aiIdx = source.indexOf('  const veraWatch = {');
  const aIdx = aiIdx >= 0 ? aiIdx : source.indexOf('  const veraWatch = {'), bIdx = source.indexOf('\n  const api = {', aIdx);
  const runSaveStatusEnv = async ({ inTv, hasClear }) => {
    const storeMap = new Map();
    let clearedKey = null;
    let registered = null;
    const ctx = {
      URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal,
      IN_TV: inTv,
      PLUGIN_KEY: 'dxbi',
      API: { registerSettings: (items) => { registered = items; return Promise.resolve(); } },
      window: hasClear ? { StremioEnhancedAPI: { clearRegisteredSettings: (k) => { clearedKey = k; return Promise.resolve(); } } } : {},
      localStorage: { getItem: (k) => storeMap.get(k) ?? null, setItem: (k, v) => storeMap.set(k, String(v)) },
      store: { get: (k, d) => d, set() {} }, viewers: { key: (k) => 'a:' + k, current: () => ({ id: 'a' }) },
      settings: {}, log() {},
    };
    ctx.SCHEMA = [
      { key: 'tvOnlyOpt', tvOnly: true, description: 'tv' },
      { key: 'veraAiModel', get description() { return 'Base.' + ctx.veraAi.statusLine(); } },
    ];
    ctx.veraAi = runWithApiKeys(source.slice(aIdx, bIdx) + '\nveraAi', ctx);
    ctx.veraAi.saveStatus({ model: 'typesafe/jev-1.14', ok: true, scored: 120, pool: 120, tagged: 8, ms: 1500 }, 'forYou');
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    return { clearedKey, registered };
  };
  const desktopReg = await runSaveStatusEnv({ inTv: false, hasClear: true });
  assert.equal(desktopReg.clearedKey, 'dxbi', 'desktop clears registered settings before re-registering');
  assert.equal(desktopReg.registered.length, 1, 'desktop filters out tvOnly entries');
  assert.equal(Object.getOwnPropertyDescriptor(desktopReg.registered[0], 'description').get, undefined, 'desktop receives plain data object without getter');
  assert.ok(desktopReg.registered[0].description.includes('scored 120/120'), 'desktop description reflects updated Last run');
  const androidReg = await runSaveStatusEnv({ inTv: true, hasClear: false });
  assert.equal(androidReg.clearedKey, null, 'Android has no clearRegisteredSettings');
  assert.equal(androidReg.registered.length, 2, 'Android (IN_TV=true) keeps tvOnly entries');
  const androidModelOpt = androidReg.registered.find((x) => x.key === 'veraAiModel');
  assert.equal(Object.getOwnPropertyDescriptor(androidModelOpt, 'description').get, undefined, 'Android receives plain data object');
  assert.ok(androidModelOpt.description.includes('scored 120/120'), 'Android Phone/TV description updates live after AI run');

  // 5. veraAiModel description getter in SCHEMA is TDZ-safe
  assert.ok(source.includes('try { return base + (typeof veraAi !== "undefined" && typeof veraAi.statusLine === "function" ? veraAi.statusLine() : ""); } catch (_) { return base; }'), 'veraAiModel description getter guards veraAi TDZ');
});

test('For you gives Series for you its own full row count and backfills missing TV IMDb ids instead of losing slots to movies', { skip }, async () => {
  const { p } = plugin();
  const movieRecs = Array.from({ length: 18 }, (_, i) => ({
    id: 1000 + i, title: `Movie ${i} Story`, genre_ids: [18], release_date: '2021-01-01', poster_path: `/m${i}.jpg`, vote_average: 8, vote_count: 500, popularity: 40, original_language: 'en',
  }));
  const seriesRecs = Array.from({ length: 18 }, (_, i) => ({
    id: 2000 + i, name: `Series ${i} Story`, genre_ids: [18], first_air_date: '2021-01-01', poster_path: `/s${i}.jpg`, vote_average: 8, vote_count: 500, popularity: 40, original_language: 'en',
  }));
  p.get = async (path) => {
    let m;
    if ((m = path.match(/^find\/tt(\d+)$/))) {
      const n = Number(m[1]);
      return n < 50
        ? { movie_results: [{ id: n, genre_ids: [18], original_language: 'en' }], tv_results: [] }
        : { movie_results: [], tv_results: [{ id: n, genre_ids: [18], original_language: 'en' }] };
    }
    if (/^movie\/\d+\/recommendations$/.test(path)) return { results: movieRecs };
    if (/^tv\/\d+\/recommendations$/.test(path)) return { results: seriesRecs };
    if ((m = path.match(/^movie\/(\d+)\/external_ids$/))) return { imdb_id: `tt${m[1]}` };
    // Simulate first 4 TV candidates lacking IMDb IDs on TMDB: Series must backfill from subsequent TV candidates
    if ((m = path.match(/^tv\/(\d+)\/external_ids$/))) {
      const id = Number(m[1]);
      return { imdb_id: id < 2004 ? null : `tt${id}` };
    }
    if (/^discover\/(movie|tv)$/.test(path)) {
      const isMovie = path.endsWith('movie');
      return {
        results: isMovie
          ? Array.from({ length: 10 }, (_, i) => ({ id: 3000 + i, title: `Story ${i} Fresh Film`, genre_ids: [18], release_date: recent, vote_average: 8, vote_count: 200, popularity: 30 }))
          : [{ id: 4000, name: 'Only Fresh Show', genre_ids: [18], first_air_date: recent, vote_average: 8, vote_count: 200, popularity: 30 }],
      };
    }
    throw new Error('unexpected ' + path);
  };
  // Strongly movie-heavy history (10 recent movies vs 1 older series -> 75%/25% share)
  const heavyMovies = [
    ...Array.from({ length: 10 }, (_, i) => ({
      _id: `tt${i + 1}`, type: 'movie', name: `Watched Film ${i}`, state: { lastWatched: ago(i + 1), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 },
    })),
    { _id: 'tt50', type: 'series', name: 'Watched Series', state: { lastWatched: ago(120), timesWatched: 1, duration: 3000000, overallTimeWatched: 3000000 } },
  ];
  const out = await p.forYou(heavyMovies, [], 10, 6);
  const films = out.list.filter((x) => x.type === 'movie');
  const series = out.list.filter((x) => x.type === 'series');
  assert.equal(films.length, 10, 'Films for you gets its full per-type count (10)');
  assert.equal(series.length, 10, 'Series for you gets its full per-type count (10) even on movie-heavy history and with 4 missing TV IMDb ids');
  assert.ok(!series.some((x) => Number(x._id.slice(2)) < 2004), 'missing-IMDb TV candidates are skipped and backfilled');
  assert.equal(out.fresh.length, 6, 'New for you fills to freshMax (6) by backfilling from movies when only 1 fresh series exists');
  assert.equal(out.fresh.filter((x) => x.type === 'series').length, 1, 'New for you keeps the 1 fresh series');
});

test('Android Settings → AI & API keys lists OpenRouter key and model (Default when blank, key hidden), Stremio polls long enough, and Home/Detail wire impression & dwell signals', { skip: !phone }, () => {
  const settingsKt = readFileSync(androidKtPath('ui/settings/VeraSettings.kt'), 'utf8') + '\n' + readFileSync(androidKtPath('ui/settings/VeraSettingsCatalog.kt'), 'utf8');
  const keysSection = settingsKt.match(/Section\("AI & API keys",[\s\S]*?\)\)\),\n/);
  assert.ok(keysSection, 'AI & API keys section exists');
  assert.ok(keysSection[0].includes('Group("Keys", listOf("tmdbKey", "tvdbKey", "mdblistKey", "veraOpenRouterKey", "go.syncVault"))'), 'every key and the key sync are together');
  assert.ok(keysSection[0].includes('Group("AI", listOf("veraAiModel", "veraAiRerank", "veraAiBillboard", "veraAiPosterCheck", "veraAiStreamCheck", "look.searchAi"))'), 'the AI model and every AI switch are together');
  assert.ok(settingsKt.includes('"veraAiBillboard" to ("billboard" to "Turn on Billboard on Home to choose")'), 'veraAiBillboard depends on billboard toggle in NEEDS');
  assert.ok(settingsKt.includes('"veraAiBillboard" to "AI picks recent releases that fit your taste"'), 'veraAiBillboard has SHORT line');
  assert.ok(/val NEEDS_OPENROUTER = setOf\("veraAiRerank", "veraAiBillboard", "veraAiPosterCheck", "veraAiStreamCheck"\)/.test(settingsKt) && settingsKt.includes('key in NEEDS_OPENROUTER &&') && settingsKt.includes('key == "veraAiBillboard" && !hasKey("tmdbKey")'), 'veraAiBillboard blocked() checks both OpenRouter and TMDB keys');
  const summaryIdx = settingsKt.search(/(?:private|internal) fun summary\(/);
  const summaryFn = settingsKt.slice(summaryIdx, summaryIdx + 700);
  assert.ok(summaryFn.includes('s.key == "veraAiModel" -> typed.ifEmpty { "Default" }'), 'model id shown under its name with Default fallback when blank');
  assert.ok(/s\.key in SECRET -> when \{\s+typed\.isNotEmpty\(\) -> "Added"/.test(summaryFn) && !/s\.key in SECRET[\s\S]{0,250}\$typed/.test(summaryFn) && /(?:private|internal) val SECRET = setOf\([^)]*"veraOpenRouterKey"/.test(settingsKt), 'API key stays hidden: Added / Not added');
  const stremioKt = readFileSync(androidKtPath('Stremio.kt'), 'utf8');
  assert.ok(stremioKt.includes('for (pass in 0 until 36) {\n            val said = asking.ask { veraCallForViewer(who, "phone.forYou") }'), 'Android phone polls long enough for TMDB + OpenRouter rebuild');
  assert.ok(stremioKt.includes('fun veraNoteSeen(') && stremioKt.includes('fun veraNoteDwell('), 'Stremio exposes impression and dwell bridge helpers');
  assert.ok(stremioKt.includes('veraSeenPending') && stremioKt.includes('optBoolean("ok") == true'), 'veraNoteSeen commits 2h debounce only after bridge confirmation');
  const compKt = readFileSync(androidKtPath('ui/Components.kt'), 'utf8');
  assert.ok(compKt.includes('internal val LocalVeraOnSeen = androidx.compose.runtime.compositionLocalOf') && compKt.includes('rememberUpdatedState(onSeen)') && compKt.includes('LaunchedEffect(rowState, items)') && compKt.includes('shown * 2 >= item.size') && compKt.includes('kotlinx.coroutines.delay(1000)'), 'PosterRow tracks settled 1s >=50%-visible impressions via compositionLocalOf + rememberUpdatedState');
  const homeKt = readFileSync(androidKtPath('ui/HomeScreen.kt'), 'utf8');
  assert.ok(homeKt.includes('val veraOnSeen = androidx.compose.runtime.remember(stremio, who)') && (homeKt.match(/LocalVeraOnSeen provides veraOnSeen/g) || []).length >= 4, 'Home wires memoized impressions callback on Films for you, Series for you, New for you, and Mood rows');
  const detailKt = readFileSync(androidKtPath('ui/DetailScreen.kt'), 'utf8');
  assert.ok(detailKt.includes('LifecycleEventObserver') && detailKt.includes('ON_RESUME') && detailKt.includes('ON_PAUSE') && detailKt.includes('if (play ||') && detailKt.includes('stremio.veraNoteDwell(viewerId, type, id, veraDwellName, foregroundMs)'), 'DetailScreen records foreground-only title-page dwell time and skips direct Play');
});

test('REV 117: two apps on one profile show one For you list: the second shows the list the first made instead of making its own, and the newest made wins in both', { skip }, async () => {
  const shared = new Map();
  let made = 0;
  const maker = (pick) => async () => { made++; return { name: 'Row', list: [{ _id: pick, type: 'movie', name: pick, year: '2021' }], fresh: [{ _id: 'tt9' + pick.slice(2), type: 'movie', name: 'Fresh' }] }; };
  const app = recommendationRow({ shared, recommend: maker('tt201') });
  const beta = recommendationRow({ shared, recommend: maker('tt202') });
  const seed = app.row.seed();
  await app.row.load(seed, app.row.sig('a', seed._id));
  assert.equal(made, 1);
  assert.ok(shared.has('forYou:a'), "the list is kept for the profile's other apps (forYou:<viewer>)");
  const got = await beta.phone.forYou();
  assert.equal(made, 1, 'the other app made no list of its own');
  assert.equal(got.items[0].id, 'tt201', 'it shows the one the first app made');
  assert.equal(got.items[0].year, '2021');
  assert.equal(beta.phone.veraNewForYou().items[0].id, 'tt9201', 'and its New for you');
  // a newer list made by the other app (another seed, or after 6 hours) is the one both show
  const later = { ...shared.get('forYou:a'), t: Date.now() + 1, list: [{ _id: 'tt303', type: 'movie', name: 'Newer' }] };
  shared.set('forYou:a', later);
  assert.equal((await app.phone.forYou()).items[0].id, 'tt303', 'the first app follows the newest');
  // a list another app made while this one was making its own stays (the one made here isn't saved over it)
  const third = recommendationRow({ shared, recommend: async () => {
    shared.set('forYou:a', { ...shared.get('forYou:a'), t: Date.now() + 5, list: [{ _id: 'tt404', type: 'movie', name: 'Made elsewhere meanwhile' }] });
    return { name: 'Row', list: [{ _id: 'tt405', type: 'movie', name: 'Made here' }], fresh: [] };
  } });
  shared.set('forYou:a', { ...shared.get('forYou:a'), t: Date.now() - 7 * 3600e3 });
  await third.row.load(seed, third.row.sig('a', seed._id));
  assert.equal(shared.get('forYou:a').list[0]._id, 'tt404', 'the other app\'s list is kept');
  assert.equal((await third.phone.forYou()).items[0].id, 'tt404');
  // another profile's list is never taken
  shared.set('forYou:a', { ...shared.get('forYou:a'), profile: 'someone-else' });
  assert.equal((await app.phone.forYou()).items[0].id, 'tt303', 'a list for another Stremio profile is left (this app keeps its own copy)');
});

test("REV 167: Home's pull-to-refresh makes For you again, even with a copy the profile's devices share; a list from before the franchise cap (vera 10) is made again", { skip }, async () => {
  const shared = new Map();
  let made = 0;
  const app = recommendationRow({ shared, recommend: async () => { made++; return { name: 'Row', list: [{ _id: 'tt20' + made, type: 'movie', name: 'Made ' + made }], fresh: [] }; } });
  const seed = app.row.seed();
  const sig = app.row.sig('a', seed._id);
  await app.row.load(seed, sig);
  assert.equal(made, 1);
  assert.equal((await app.phone.forYou()).items[0].id, 'tt201');
  // the pull: the local copy and the shared one are both dropped, so the next ask makes the list again
  app.phone.veraSoftRefresh();
  assert.equal(app.row.saved(sig), null, 'the shared copy does not come back');
  assert.equal(await app.phone.forYou(), null, 'being made again');
  for (const until = Date.now() + 5000; Date.now() < until && !app.row.saved(sig);) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(made, 2);
  assert.equal((await app.phone.forYou()).items[0].id, 'tt202', 'the new list is shown');
  assert.equal(shared.get('forYou:a').list[0]._id, 'tt202', "and is the one the profile's other devices get");
  // a list saved by an older Vera (vera 10, before REV 166's cap) is never shown: it's made again
  const old = { ...shared.get('forYou:a'), vera: 10, t: Date.now() + 1 };
  shared.set('forYou:a', old);
  app.storage.set('dxbi.forYou', JSON.stringify(old));
  assert.equal(app.row.saved(sig), null);
  // an older Vera on another device writes vera 10 to the shared copy: this device keeps its own vera 11 list
  const mine = { ...old, vera: 12, t: Date.now() + 2, list: [{ _id: 'tt299', type: 'movie', name: 'Mine' }] };
  app.storage.set('dxbi.forYou', JSON.stringify(mine));
  assert.equal(app.row.saved(sig).list[0]._id, 'tt299', 'an older shared copy never hides the local one');
  // (RecommendationSpec.lean section 13) a rebuild in the same millisecond as the pull still shows (rebuilt_shown), a list
  // another device made in that millisecond doesn't (pull_hides_older), and a pull on another profile changes nothing
  // here (pull_other_viewer)
  const clock = Date.now();
  class FixedDate extends Date { static now() { return clock; } }
  const fixed = recommendationRow({ recommend: async () => ({ name: 'Row', list: [{ _id: 'tt300', type: 'movie', name: 'Again' }], fresh: [] }), extra: { Date: FixedDate } });
  const fixedSig = fixed.row.sig('a', fixed.row.seed()._id);
  fixed.row.pull('a');
  await fixed.row.load(fixed.row.seed(), fixedSig);
  const rebuilt = JSON.parse(fixed.storage.get('dxbi.forYou'));
  assert.equal(rebuilt.t, clock);
  assert.equal(rebuilt.made, clock + 1);
  assert.equal(fixed.row.saved(fixedSig).list[0]._id, 'tt300');
  fixed.storage.set('dxbi.forYou', JSON.stringify({ ...rebuilt, made: clock, list: [{ _id: 'tt301', type: 'movie', name: 'Same ms' }] }));
  assert.equal(fixed.row.saved(fixedSig), null, 'made at the pull: hidden');
  fixed.storage.set('dxbi.forYou', JSON.stringify(rebuilt));
  fixed.row.pull('b');
  assert.equal(fixed.row.saved(fixedSig).list[0]._id, 'tt300', "another profile's pull hides nothing here");
  // a pull older than a list is kept (6 h) is forgotten: every list from before it is gone anyway
  const aged = recommendationRow({ recommend: async () => null });
  aged.row.pulledAt.set('a', Date.now() - aged.row.KEEP);
  assert.equal(aged.row.afterPull('a', { t: 0 }), true);
  assert.equal(aged.row.pulledAt.has('a'), false);
  // an account switch forgets every pull (account_switch_forgets)
  const hookAt = source.indexOf('accountSession.onAccountSwitch("forYou", () => {');
  assert.ok(hookAt > 0 && source.slice(hookAt, source.indexOf('\n  });', hookAt)).includes('forYou.pulledAt.clear();'));
});

test("REV 167: a sync that lands after the pull never brings back another device's list from before it", { skip }, async () => {
  const shared = new Map();
  let made = 0, late = null;
  const cloudSync = { on: () => true, due: () => true, run: () => { if (late) shared.set('forYou:a', late); } };
  const app = recommendationRow({ shared, extra: { cloudSync }, recommend: async () => { made++; return { name: 'Row', list: [{ _id: 'tt40' + made, type: 'movie', name: 'Made ' + made }], fresh: [] }; } });
  const seed = app.row.seed();
  const sig = app.row.sig('a', seed._id);
  await app.row.load(seed, sig);
  assert.equal(made, 1);
  // the TV made its list before the pull, but the phone hadn't synced it yet
  const before = shared.get('forYou:a').t - 5;
  late = { ...shared.get('forYou:a'), t: before, made: before, list: [{ _id: 'tt499', type: 'movie', name: 'TV, before the pull' }] };
  app.phone.veraSoftRefresh();
  shared.set('forYou:a', late);
  assert.equal(app.row.saved(sig), null, 'a synced list from before the pull is not shown while the new one is made');
  assert.equal(await app.phone.forYou(), null, 'being made again');
  for (const until = Date.now() + 5000; Date.now() < until && !app.row.saved(sig);) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(made, 2, 'the list is made again, not taken from the late sync');
  assert.equal(app.row.saved(sig).list[0]._id, 'tt402');
  assert.equal(shared.get('forYou:a').list[0]._id, 'tt402', "the profile's other devices get the new one");
  // a late sync after the rebuild still can't bring it back; an older Vera's list (no `made`) goes by its time
  shared.set('forYou:a', late);
  assert.equal(app.row.saved(sig).list[0]._id, 'tt402');
  const { made: _made, ...older } = late;
  app.storage.delete('dxbi.forYou');
  shared.set('forYou:a', older);
  assert.equal(app.row.saved(sig), null, 'no made: its time is before the pull');
  // a list another device made after the pull is the profile's list, here too
  const after = { ...older, t: Date.now() + 10, made: Date.now() + 10, list: [{ _id: 'tt498', type: 'movie', name: 'TV, after the pull' }] };
  shared.set('forYou:a', after);
  assert.equal(app.row.saved(sig).list[0]._id, 'tt498');
});

test("REV 167: dx.bi's fallback row keeps REV 166's franchise cap (one of a franchise the profile watches)", { skip }, async () => {
  const veraTaste = runInNewContext(moduleScript(['vera/reco/taste.js']) + '\ncreateTaste({ watch: {} })', { Set, Map, Math, Date, JSON, Number, String, Array, Object, RegExp });
  const { row, state } = recommendationRow({ recommend: async () => null, extra: { veraTaste } });
  state.history = [{ _id: 'tt9', type: 'series', name: 'One Piece', state: { lastWatched: new Date().toISOString(), timesWatched: 1 } }];
  row.recommended = async () => [{ id: 'tt501', name: 'One Piece Film Red' }, { id: 'tt502', name: 'One Piece: Stampede' }, { id: 'tt503', name: 'Velvet Orbit' },
    { id: 'tt504', name: 'One Piece Film Gold' }, { id: 'tt505', name: 'Iron Bastion' }];
  const sig = row.sig('a', row.seed()._id);
  await row.load(row.seed(), sig);
  assert.deepEqual(Array.from(row.saved(sig).list, (m) => m._id), ['tt501', 'tt503', 'tt505']);
});

test("REV 117: a For you list or moods from another device reach the phone's Home: the plugin names the synced keys, the engine sends VeraSynced, and the app asks for that profile's rows again", { skip }, () => {
  const root = process.env.VERA_BUILD || _veraRepoRoot;
  const engine = readFileSync(join(root, 'tv/app/src/main/assets/dxbi-engine.js'), 'utf8');
  const kt = readFileSync(join(root, 'tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt'), 'utf8');
  assert.match(source, /const homeKeys = \[\.\.\.changed\]\.filter\(\(k\) => \/\^\(forYou\|veraMoods\):\/\.test\(k\)\);/);
  assert.ok(source.includes('window.__dxbiEngine.veraSynced(homeKeys)'), 'the sync names the changed Home keys');
  assert.ok(engine.includes('send({ type: "event", event: "VeraSynced", args: { keys: list } })'), 'the engine passes them on as an event');
  assert.ok(engine.includes('/^(forYou|veraMoods):[\\w-]{1,40}$/.test(k)'), 'key names only, nothing else');
  assert.ok(kt.includes('engine.events.filter { it.first == "VeraSynced" }'), 'the app listens');
  assert.ok(kt.includes('val list = "forYou:$who" in keys') && kt.includes('val moods = "veraMoods:$who" in keys'), 'for the profile on screen only');
  assert.ok(kt.includes('if (wantList) veraForYouAndAfter(who) else refreshMoodRows()'));
  assert.ok(kt.includes('val wantList = list || (veraSyncedJob?.isActive == true && veraSyncedList)'), 'moods right after a list keep the list asked for');
});

// ---- REV 127: which list is Vera's, fallbacks that never travel or stay, and the row's TMDB client ----
const rowRecord = (over = {}) => ({ sig: 'a|tt1', profile: 'p1', t: Date.now(), vera: 12, name: 'Row', list: [{ _id: 'tt777', type: 'movie', name: 'Kept' }], ...over });

test('REV 127: a fallback made for want of a TMDB key (and a pre-REV 127 one without fresh) is made again once a key arrives', { skip }, () => {
  const { row, settings, storage } = recommendationRow();
  const keep = (record) => { storage.set('dxbi.forYou', JSON.stringify(record)); return row.saved('a|tt1'); };
  settings.tmdbKey = '';
  assert.ok(keep(rowRecord({ source: 'fallback', keyless: true })), 'keyless fallback kept without a key');
  assert.ok(keep(rowRecord()), 'legacy (REV <=126) fallback kept without a key');
  settings.tmdbKey = 'k';
  assert.equal(keep(rowRecord({ source: 'fallback', keyless: true })), null, 'keyless fallback dropped once there is a key');
  assert.equal(keep(rowRecord()), null, 'legacy fallback dropped once there is a key');
  assert.equal(keep(rowRecord({ vera: 9, source: 'vera', fresh: [] })), null, 'pre-REV 137 (vera: 9) cache dropped so old accounts rebuild immediately');
  assert.ok(keep(rowRecord({ fresh: [] })), "a legacy record with fresh is Vera's own: kept");
  assert.ok(keep(rowRecord({ source: 'vera', keyless: false, fresh: [] })), "Vera's list kept");
  assert.equal(row.isVera(null), false);
  assert.equal(row.isVera({ source: 'fallback', fresh: [] }), false, 'an explicit fallback is never Vera');
});

test('REV 127: a fallback made because TMDB failed with a key stays on this device only, for its 10 minutes', { skip }, async () => {
  const shared = new Map();
  const { row, storage } = recommendationRow({ shared, tmdbKey: 'k', recommend: async () => null });
  row.recommended = async () => [{ id: 'tt202', name: 'Cinemeta pick' }];
  const sig = 'a|tt1';
  row.loading = sig;
  await row.load(row.seed(), sig);
  assert.equal(row.loading, null);
  assert.equal(shared.has('forYou:a'), false, 'never written to the sync service');
  const local = JSON.parse(storage.get('dxbi.forYou'));
  assert.equal(local.source, 'fallback');
  assert.equal(local.keyless, false);
  const left = local.t + row.KEEP - Date.now();
  assert.ok(left > 9 * 60e3 && left <= 10 * 60e3, 'kept for 10 minutes');
  assert.deepEqual(Array.from(row.saved(sig).list, (i) => i._id), ['tt202'], 'shown meanwhile, key or not');
  storage.set('dxbi.forYou', JSON.stringify({ ...local, t: local.t - 11 * 60e3 }));
  assert.equal(row.saved(sig), null, 'made again after the 10 minutes');
  // (and a keyless fallback does go to the profile's other devices)
  const shared2 = new Map();
  const keyless = recommendationRow({ shared: shared2, recommend: async () => null });
  keyless.row.recommended = async () => [{ id: 'tt202', name: 'Cinemeta pick' }];
  await keyless.row.load(keyless.row.seed(), sig);
  assert.equal(shared2.get('forYou:a').keyless, true);
  assert.equal(shared2.get('forYou:a').source, 'fallback');
});

test("REV 127: a fallback never replaces Vera's list (even one older than the build); Vera's list replaces a newer fallback", { skip }, async () => {
  const sig = 'a|tt1';
  // remote Vera list saved before this build started, the build here falls back: the remote list stays
  const shared = new Map();
  const a = recommendationRow({ shared, recommend: async () => null });
  a.row.recommended = async () => {
    shared.set('forYou:a', rowRecord({ t: Date.now() - 60e3, source: 'vera', keyless: false, fresh: [], list: [{ _id: 'tt888', type: 'movie', name: 'Vera elsewhere' }] }));
    return [{ id: 'tt202', name: 'Cinemeta pick' }];
  };
  await a.row.load(a.row.seed(), sig);
  assert.equal(shared.get('forYou:a').source, 'vera');
  assert.equal(a.row.saved(sig).list[0]._id, 'tt888', "the other device's Vera list is shown");
  assert.equal(JSON.parse(a.storage.get('dxbi.forYou')).list[0]._id, 'tt888', 'and kept here instead of the fallback');
  // a newer remote fallback arrives while Vera's list is made here: Vera's list is saved over it
  const shared2 = new Map();
  const b = recommendationRow({ shared: shared2, recommend: async () => {
    shared2.set('forYou:a', rowRecord({ t: Date.now() + 5, source: 'fallback', keyless: true }));
    return { name: 'Vera row', list: [{ _id: 'tt999', type: 'movie', name: 'Vera here' }], fresh: [] };
  } });
  await b.row.load(b.row.seed(), sig);
  assert.equal(shared2.get('forYou:a').source, 'vera');
  assert.equal(shared2.get('forYou:a').list[0]._id, 'tt999');
  // a valid local Vera list is never downgraded to a remote fallback
  shared2.set('forYou:a', rowRecord({ t: Date.now() + 60e3, source: 'fallback', keyless: true }));
  assert.equal(b.row.saved(sig).list[0]._id, 'tt999');
  assert.equal(JSON.parse(b.storage.get('dxbi.forYou')).source, 'vera', 'not copied over the local list');
});

test("REV 134: a newer Vera build replaces an expired or keyless local fallback cleanly without touching window", { skip }, async () => {
  const { row, storage } = recommendationRow({ tmdbKey: 'k', recommend: async () => ({ name: 'Vera row', list: [{ _id: 'tt999', type: 'movie', name: 'Vera here' }], fresh: [] }) });
  storage.set('dxbi.forYou', JSON.stringify(rowRecord({ t: Date.now() - row.KEEP + 5 * 60e3, source: 'fallback', keyless: true })));
  assert.equal(row.saved('a|tt1'), null, 'keyless fallback rejected once TMDB key is set');
  await row.load(row.seed(), 'a|tt1');
  assert.equal(row.saved('a|tt1').source, 'vera');
  assert.equal(row.saved('a|tt1').list[0]._id, 'tt999');
});

test('REV 127: a build given up part way (profile switched) stops in Search, saves nothing and never falls back to Cinemeta', { skip }, async () => {
  let passed;
  const { row, state, storage } = recommendationRow({ premium: true, recommend: async (...args) => {
    passed = args[5];
    assert.equal(typeof passed, 'function', 'active() is the 6th argument');
    assert.equal(passed(), true);
    state.viewer = { id: 'b', stremioId: 'p2' };
    assert.equal(passed(), false);
    return null;
  } });
  let fellBack = false;
  row.recommended = async () => { fellBack = true; return []; };
  row.loading = 'a|tt1';
  await row.load(row.seed(), 'a|tt1');
  assert.ok(passed);
  assert.equal(fellBack, false, 'no Cinemeta fallback');
  assert.equal(row.loading, null, 'loading cleared');
  assert.equal(storage.has('dxbi.forYou'), false, 'nothing saved');
});

test("REV 127: dx.bi's TMDB recommendations go through Search's TMDB client with paths it can build (no leading /)", { skip }, async () => {
  const { row, state, settings } = recommendationRow({ tmdbKey: 'k' });
  const got = await row.recommended({ _id: 'tt1', type: 'movie' });
  assert.deepEqual(Array.from(got, (m) => m.id), ['tt101', 'tt102', 'tt103']);
  assert.equal(got[0].poster, 'https://image.tmdb.org/t/p/w342/p101.jpg');
  const paths = state.tmdbCalls.map((c) => c.path);
  assert.deepEqual(paths.slice(0, 2), ['find/tt1', 'movie/1/recommendations']);
  assert.ok(paths.includes('movie/102/external_ids'));
  for (const p of paths) assert.ok(!p.startsWith('/'), p);
  assert.deepEqual({ ...state.tmdbCalls[0].params }, { external_source: 'imdb_id' });
  // (the path Search's client makes of it keeps TMDB's /3/)
  assert.equal(new URL('https://api.themoviedb.org/3/' + paths[0]).pathname, '/3/find/tt1');
  // no key: TMDB isn't asked; TMDB failing: nothing, not an error
  settings.tmdbKey = '';
  state.tmdbCalls.length = 0;
  assert.equal(await row.recommended({ _id: 'tt1', type: 'movie' }), null);
  assert.equal(state.tmdbCalls.length, 0);
  const failing = recommendationRow({ tmdbKey: 'k', veraGet: async () => { throw new Error('TMDB request failed (500)'); } });
  assert.equal(await failing.row.recommended({ _id: 'tt1', type: 'movie' }), null);
});

test('REV 127: the For you and New for you rows carry data-vera-for-you', { skip }, () => {
  const el = () => ({ dataset: {}, classes: [], classList: { add(c) { this.owner.classes.push(c); } }, querySelector: () => null, remove() {}, nextElementSibling: null, after(x) { this.nextElementSibling = x; } });
  const made = [];
  const content = { querySelector: () => null, firstElementChild: null, prepend(x) { this.firstElementChild = x; } };
  const { row, storage } = recommendationRow({ extra: {
    document: { querySelector: () => content },
    lite: { on: false },
    currentRoute: () => 'board',
    myList: { els: [], looks: () => ({}), row: () => { const e = el(); e.classList.owner = e; made.push(e); return e; } },
  } });
  const seed = row.seed();
  const sig = row.sig('a', seed._id);
  storage.set('dxbi.forYou', JSON.stringify(rowRecord({ sig, source: 'vera', keyless: false, fresh: [{ _id: 'tt501', type: 'movie', name: 'New' }] })));
  row.ensure();
  assert.equal(made.length, 2);
  assert.equal(row.el.dataset.veraForYou, 'list');
  assert.equal(row.freshEl.dataset.veraForYou, 'fresh');
  assert.ok(row.el.classes.includes('dxe-foryou') && row.freshEl.classes.includes('dxe-foryou'), 'classes kept');
});

test('desktop: with the main row\'s last title dismissed, New for you still renders; both rows go only when both are empty (RecommendationSpec.lean, dismissed_never_recommended)', { skip }, () => {
  const el = () => ({ dataset: {}, classes: [], classList: { add(c) { this.owner.classes.push(c); } }, querySelector: () => null, remove() { this.removed = true; }, nextElementSibling: null, after(x) { this.nextElementSibling = x; } });
  const made = [];
  const content = { querySelector: () => null, firstElementChild: null, prepend(x) { this.firstElementChild = x; } };
  let gone = new Set(['tt777']);
  // (Search's real rule as forYou.saved reads it: the stored copy without what was dismissed since)
  const withoutDismissed = (data) => {
    const list = data.list.filter((x) => !gone.has(x._id));
    const fresh = (data.fresh || []).filter((x) => !gone.has(x._id));
    return list.length === data.list.length && fresh.length === (data.fresh || []).length ? data : { ...data, list, fresh, veraHidden: [...gone].sort().join(',') };
  };
  const { row, storage } = recommendationRow({ extra: {
    document: { querySelector: () => content },
    lite: { on: false },
    currentRoute: () => 'board',
    myList: { els: [], looks: () => ({}), row: ([title]) => { const e = el(); e.classList.owner = e; e.title = title; made.push(e); return e; } },
    veraSearch: { withoutDismissed, libraryState: () => 'ok', libraryOnItsWay: () => false, forYou: async () => null },
  } });
  const seed = row.seed();
  const sig = row.sig('a', seed._id);
  storage.set('dxbi.forYou', JSON.stringify(rowRecord({ sig, source: 'vera', keyless: false, list: [{ _id: 'tt777', type: 'movie', name: 'Dismissed' }], fresh: [{ _id: 'tt501', type: 'movie', name: 'New' }] })));
  row.ensure();
  assert.equal(made.length, 1, 'only New for you');
  assert.equal(row.el, null, 'no empty main row');
  assert.equal(row.freshEl.dataset.veraForYou, 'fresh');
  assert.equal(row.freshEl.title, 'New for you');
  assert.equal(content.firstElementChild, row.freshEl, 'placed where the main row would be');
  // a second pass changes nothing
  row.ensure();
  assert.equal(made.length, 1);
  // its last title dismissed too: both gone
  gone = new Set(['tt777', 'tt501']);
  row.ensure();
  assert.equal(row.el, null);
  assert.equal(row.freshEl, null);
  assert.ok(made[0].removed, 'New for you removed');
  // control: nothing dismissed, both rows, main first
  gone = new Set();
  row.ensure();
  assert.equal(row.el.dataset.veraForYou, 'list');
  assert.equal(row.el.nextElementSibling, row.freshEl);
});

test("REV 127: new episodes ask an addon's own meta URL with its configured query (?token=) kept", { skip }, async () => {
  const slice = (from) => { const a = source.indexOf(from); const b = source.indexOf('\n  };\n', a); assert.ok(a >= 0 && b > a, from); return source.slice(a, b + 5); };
  const addons = [
    { transportUrl: 'https://addon.example/manifest.json?token=secret', manifest: { resources: [{ name: 'meta', types: ['series'], idPrefixes: ['tt'] }] } },
    { transportUrl: 'stremio://local/manifest.json', manifest: { resources: ['meta'], types: ['series'], idPrefixes: ['kitsu:'] } },
  ];
  const ctx = { URL, veraAdultTitleMarked, core: () => ({ getState: async () => ({ profile: { addons } }) }) };
  for (const withSource of [true, false]) {
    const code = (withSource ? slice('  const metadataSource = {') : '') + slice('  const episodes = {') + '\nepisodes';
    const episodes = runInNewContext(code, { ...ctx });
    const bases = await episodes.metaBases();
    assert.equal(bases.length, 1, 'only http(s) addons');
    assert.equal(bases[0].addon, addons[0]);
    assert.equal(episodes.metaUrl('tt123', bases), 'https://addon.example/meta/series/tt123.json?token=secret', withSource ? 'through metadataSource.url' : 'fallback');
    assert.equal(episodes.metaUrl('kitsu:1', bases), 'https://anime-kitsu.strem.fun/meta/series/kitsu:1.json');
  }
});

test("REV 134: a profile picture's shows read only the active Stremio profile's library; other or unlinked viewers get none", { skip }, () => {
  const a = source.indexOf('  const veraCharacters = {'), b = source.indexOf('\n  };\n', a);
  assert.ok(a >= 0 && b > a);
  // Stremio only keeps the active profile's library in localStorage, keyed by its uid.
  const activeUid = 'p1';
  const activeLib = [{ _id: 'tt11', type: 'series', name: 'P1 show', state: { lastWatched: ago(1) } }];
  const accountLib = [{ _id: 'tt33', type: 'series', name: 'Account show', state: { lastWatched: ago(1) } }];
  const asked = [];
  const make = (on) => runInNewContext(source.slice(a, b + 5) + '\nveraCharacters', {
    veraStremio: { on: () => on },
    viewers: { list: () => ({ list: [{ id: 'a', stremioId: 'p1' }, { id: 'b', stremioId: 'p2' }, { id: 'c' }], current: 'a' }) },
    viewerLibrary: {
      raw: (uid) => {
        asked.push(uid);
        if (uid === undefined) return new Map(accountLib.map((i) => [i._id, i]));
        return new Map((uid === activeUid ? activeLib : []).map((i) => [i._id, i]));
      },
      on: () => false,
      ownersOf: () => [],
    },
  });
  const premium = make(true);
  assert.deepEqual(Array.from(premium.shows('a'), (s) => s.key), ['tt11'], 'active profile reads its own shows');
  assert.deepEqual(Array.from(premium.shows('b')), [], 'other Stremio profile fails closed instead of leaking active profile');
  asked.length = 0;
  assert.deepEqual(Array.from(premium.shows('c')), [], 'viewer with no Stremio profile: nothing');
  assert.deepEqual(Array.from(premium.shows('nobody')), [], 'unknown viewer: nothing');
  assert.deepEqual(asked, [], 'the library is not even read');
  const plain = make(false);
  assert.deepEqual(Array.from(plain.shows('a'), (s) => s.key), ['tt33']);
  assert.equal(asked.at(-1), undefined);
});

test('REV 137: viewerLibrary.patch records RewindLibraryItem as dismiss (Premium & shared), skips kids & DismissNotificationItem, and never blocks dispatch', { skip }, () => {
  const start = source.indexOf('    // Wrap Stremio\'s core (the same object its UI reads through) once\n    patch(live) {');
  const end = source.indexOf('\n    intercept(a) {', start);
  assert.ok(start >= 0 && end > start, 'viewerLibrary.patch slice found');
  const notes = [];
  const dispatched = [];
  let premium = false;
  let viewer = { id: 'v1', stremioId: 'p1', kids: false };
  const rawCalls = [];
  const rawItems = new Map([
    ['tt701', { _id: 'tt701', type: 'movie', name: 'Dropped Film' }],
    ['tt702', { _id: 'tt702', type: 'series', name: 'Dropped Show' }],
  ]);
  const vl = runInNewContext(`({\n${source.slice(start, end)}\n  on() { return false; },\n  intercept() { return true; },\n  refresh() {},\n  raw(uid) { rawCalls.push(uid); return rawItems; },\n})`, {
    log() {},
    setTimeout() {},
    rawCalls,
    rawItems,
    viewerProgress: { observe() {} },
    veraWatch: { observe() {}, owner: () => ({ key: 'k' }), learnState() {}, fix() {} },
    veraPictures: { fix() {} },
    viewers: { current: () => viewer },
    veraStremio: { on: () => premium },
    veraSearch: { noteForYouSignal: (vid, payload) => notes.push({ vid, payload: JSON.parse(JSON.stringify(payload)) }) },
  });
  const live = { getState: async () => ({}), dispatch: (a) => (dispatched.push(a), 'ok') };
  vl.patch(live);

  // Non-Premium RewindLibraryItem records dismiss and lets dispatch proceed
  assert.equal(live.dispatch({ action: 'Ctx', args: { action: 'RewindLibraryItem', args: 'tt701' } }), 'ok');
  assert.equal(dispatched.length, 1);
  assert.deepEqual(notes.at(-1), { vid: 'v1', payload: { kind: 'dismiss', id: 'tt701', type: 'movie', name: 'Dropped Film' } });
  assert.equal(rawCalls.at(-1), undefined, 'non-Premium calls raw() with no uid');

  // Premium RewindLibraryItem passes stremioId to raw()
  premium = true;
  live.dispatch({ action: 'Ctx', args: { action: 'RewindLibraryItem', args: 'tt702' } });
  assert.deepEqual(notes.at(-1), { vid: 'v1', payload: { kind: 'dismiss', id: 'tt702', type: 'series', name: 'Dropped Show' } });
  assert.equal(rawCalls.at(-1), 'p1', 'Premium calls raw(stremioId)');

  // Missing library entry still records dismiss with empty type/name
  live.dispatch({ action: 'Ctx', args: { action: 'RewindLibraryItem', args: 'tt999' } });
  assert.deepEqual(notes.at(-1), { vid: 'v1', payload: { kind: 'dismiss', id: 'tt999', type: '', name: '' } });

  // DismissNotificationItem is never hooked
  const before = notes.length;
  live.dispatch({ action: 'Ctx', args: { action: 'DismissNotificationItem', args: 'tt701' } });
  assert.equal(notes.length, before, 'DismissNotificationItem must not record dismiss');

  // Kids profile never records dismiss
  viewer = { id: 'kid1', stremioId: 'p2', kids: true };
  live.dispatch({ action: 'Ctx', args: { action: 'RewindLibraryItem', args: 'tt701' } });
  assert.equal(notes.length, before, 'kids profile must not record dismiss');
});

test('REV 137: forYouSignals passive seen capture enforces input window, 1s settle, visibility/route/picker/kids/viewer guards, 250ms batching & disconnect-only cleanup', { skip }, () => {
  const start = source.indexOf('  const forYouSignals = typeof __VERA_TARGET__');
  const end = source.indexOf('  // Customise Home:', start);
  assert.ok(start >= 0 && end > start, 'forYouSignals slice found');

  let now = 100000;
  let nextTimerId = 1;
  const timers = new Map();
  const advance = (ms) => {
    const target = now + ms;
    while (true) {
      let next = null;
      for (const [id, t] of timers) {
        if (t.at <= target && (!next || t.at < next.at)) next = { id, ...t };
      }
      if (!next) break;
      now = next.at;
      timers.delete(next.id);
      next.fn();
    }
    now = target;
  };
  const winListeners = new Map();
  const fireWin = (type) => { for (const fn of winListeners.get(type) || []) fn(); };
  let ioCb = null;
  let ioDisconnects = 0;
  let ioObserved = [];
  class FakeIO {
    constructor(cb) { ioCb = cb; }
    observe(el) { ioObserved.push(el); }
    disconnect() { ioDisconnects++; ioCb = null; }
  }
  let route = 'board';
  let pickerOpen = false;
  let welcomeOpen = false;
  let viewer = { id: 'v1', stremioId: 'p1', kids: false };
  const notes = [];
  const doc = {
    hidden: false,
    querySelector: (sel) => ((pickerOpen && sel.includes('.dxe-who')) || (welcomeOpen && sel.includes('.vera-tv2-welcome')) ? {} : null),
  };
  const FakeDate = Object.assign(function (...a) { return new Date(...a); }, { now: () => now });
  const forYouRef = { el: null, freshEl: null };
  const ctrl = runInNewContext(source.slice(start, end) + '\nforYouSignals', withAccountGlobals({
    Date: FakeDate,
    Math, Number, String, Array, Map, WeakSet,
    setTimeout: (fn, ms) => { const id = nextTimerId++; timers.set(id, { at: now + (Number(ms) || 0), fn }); return id; },
    clearTimeout: (id) => timers.delete(id),
    window: {
      addEventListener: (t, fn) => { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
      removeEventListener: (t, fn) => { winListeners.get(t)?.delete(fn); },
    },
    document: doc,
    location: { hash: '#/' },
    IntersectionObserver: FakeIO,
    currentRoute: () => route,
    viewers: { current: () => viewer },
    forYou: forYouRef,
    veraSearch: { noteForYouSignal: (vid, payload) => notes.push({ vid, payload: JSON.parse(JSON.stringify(payload)) }) },
    log() {},
  }));

  const makeCard = (href, title, connected = true) => ({
    href,
    title,
    isConnected: connected,
    getAttribute: (k) => (k === 'href' ? href : k === 'title' ? title : null),
    querySelector: () => null,
  });
  const card1 = makeCard('#/detail/movie/tt101', 'First Pick');
  const card2 = makeCard('#/detail/series/tt102', 'Second Pick');
  const row = { querySelectorAll: () => [card1, card2] };
  forYouRef.el = row;

  ctrl.start();
  for (const ev of ['keydown', 'pointerdown', 'wheel', 'popstate', 'pagehide']) {
    assert.equal(winListeners.get(ev)?.size, 1, `registers ${ev} listener`);
  }

  // No real input yet: observeRows defers (never locks cards into observed before first input)
  ctrl.observeRows([row]);
  assert.equal(ioObserved.length, 0, 'defers observation until real input');

  // First real input transitions idle -> active and immediately observes visible Home rows
  fireWin('keydown');
  assert.equal(ioObserved.length, 2, 'first real input observes visible Home cards');

  // Dropping below 0.5 before 1s cancels settle
  ioCb([{ target: card1, isIntersecting: true, intersectionRatio: 0.6 }]);
  advance(500);
  ioCb([{ target: card1, isIntersecting: true, intersectionRatio: 0.4 }]);
  advance(1000);
  assert.equal(notes.length, 0, 'ratio < 0.5 cancels settle');

  // Two cards settling within 250ms batch into one seen call
  ioCb([
    { target: card1, isIntersecting: true, intersectionRatio: 0.8 },
    { target: card2, isIntersecting: true, intersectionRatio: 0.6 },
  ]);
  advance(1000);
  assert.equal(notes.length, 0, 'waits 250ms batch window');
  advance(250);
  assert.equal(notes.length, 1, 'emits one batched seen signal');
  assert.deepEqual(notes[0], {
    vid: 'v1',
    payload: {
      kind: 'seen',
      items: [
        { id: 'tt101', type: 'movie', name: 'First Pick' },
        { id: 'tt102', type: 'series', name: 'Second Pick' },
      ],
    },
  });

  // Profile picker open blocks settle and disconnects IO so cards re-observe once closed
  pickerOpen = true;
  const discBeforePicker = ioDisconnects;
  ioCb([{ target: card1, isIntersecting: true, intersectionRatio: 0.8 }]);
  advance(1500);
  assert.equal(notes.length, 1, 'picker overlay blocks seen');
  assert.equal(ioDisconnects, discBeforePicker + 1, 'picker bail disconnects IO so cards are not stuck');
  // Input while picker is still mounted keeps io null; closing picker then next input while already active re-attaches io
  fireWin('keydown');
  assert.equal(ctrl.io, null, 'input while picker open leaves io null');
  pickerOpen = false;
  ioObserved = [];
  fireWin('keydown');
  assert.equal(ioObserved.length, 2, 'input after picker closes re-attaches io even when wasActive is already true');

  // TV2 fullscreen welcome overlay blocks observation and settle until cleared
  welcomeOpen = true;
  ioCb([{ target: card1, isIntersecting: true, intersectionRatio: 0.8 }]);
  advance(1500);
  assert.equal(notes.length, 1, 'TV2 welcome overlay blocks seen');
  assert.equal(ctrl.io, null, 'welcome overlay bail disconnects io');
  welcomeOpen = false;
  ioObserved = [];
  ctrl.observeRows([row]);
  assert.equal(ioObserved.length, 2, 'cards re-observe once welcome overlay clears');

  // Stale input (> 60s) blocks settle, disconnects IO, and next input re-observes visible cards
  advance(61000);
  ioCb([{ target: card1, isIntersecting: true, intersectionRatio: 0.8 }]);
  advance(1500);
  assert.equal(notes.length, 1, 'stale input > 60s blocks seen');
  ioObserved = [];
  fireWin('pointerdown');
  assert.equal(ioObserved.length, 2, 'input after idle re-observes visible Home cards');

  // Viewer switch mid-settle drops pending impression
  ioCb([{ target: card1, isIntersecting: true, intersectionRatio: 0.8 }]);
  advance(500);
  viewer = { id: 'v2', stremioId: 'p2', kids: false };
  advance(1000);
  assert.equal(notes.length, 1, 'viewer switch drops stale settle');

  // cancelPendingSeen disconnects IO & resets WeakSet so returning to Home re-observes cards
  const disconnectsBefore = ioDisconnects;
  ioObserved = [];
  ctrl.cancelPendingSeen();
  assert.equal(ioDisconnects, disconnectsBefore + 1, 'uses disconnect() only');
  ctrl.observeRows([row]);
  assert.equal(ioObserved.length, 2, 're-observes cards after cancelPendingSeen');

  // Kids profile observes nothing
  viewer = { id: 'kid', stremioId: 'p3', kids: true };
  ctrl.resetSeen();
  ioObserved = [];
  ctrl.observeRows([row]);
  assert.equal(ioObserved.length, 0, 'kids profile skips observeRows');

  // destroy() removes all 5 window listeners and resets lastInputAt
  ctrl.destroy();
  for (const ev of ['keydown', 'pointerdown', 'wheel', 'popstate', 'pagehide']) {
    assert.equal(winListeners.get(ev)?.size, 0, `removes ${ev} listener on destroy`);
  }
  assert.equal(ctrl.lastInputAt, 0);
});

test('REV 137: forYouSignals passive dwell tracks foreground-only time, keeps episode continuity, suppresses quickPlay & <2.5s player bounces, isolates viewer switches, and never leaks next-route DOM title', { skip }, () => {
  const start = source.indexOf('  const forYouSignals = typeof __VERA_TARGET__');
  const end = source.indexOf('  // Customise Home:', start);
  assert.ok(start >= 0 && end > start, 'forYouSignals slice found');

  let now = 200000;
  let route = 'board';
  let hash = '#/';
  let viewer = { id: 'v1', stremioId: 'p1', kids: false };
  let domTitle = '';
  let imgAlt = '';
  const metaMap = new Map([['movie:tt100', { name: 'Slow Burn' }]]);
  const quickPlay = { intent: null };
  const notes = [];
  const doc = {
    hidden: false,
    querySelector: (sel) => {
      if (sel === '.vt-name' && domTitle) return { textContent: domTitle };
      if (sel.includes('img[class*="logo"]') && imgAlt) return { alt: imgAlt, getAttribute: (k) => (k === 'alt' ? imgAlt : null) };
      return null;
    },
  };
  const FakeDate = Object.assign(function (...a) { return new Date(...a); }, { now: () => now });
  const ctrl = runInNewContext(source.slice(start, end) + '\nforYouSignals', withAccountGlobals({
    Date: FakeDate,
    Math, Number, String, Array, Map, WeakSet,
    setTimeout() { return 1; },
    clearTimeout() {},
    document: doc,
    location: { get hash() { return hash; } },
    currentRoute: () => route,
    viewers: { current: () => viewer },
    coreMeta: { get: (type, id) => metaMap.get(`${type}:${id}`) || null },
    quickPlay,
    veraSearch: { noteForYouSignal: (vid, payload) => notes.push({ vid, payload: JSON.parse(JSON.stringify(payload)) }) },
    log() {},
  }));

  // Foreground-only dwell: 2000ms visible + 5000ms hidden + 1500ms visible = 3500ms
  route = 'detail';
  hash = '#/detail/movie/tt100';
  ctrl.syncDetail();
  now += 2000;
  doc.hidden = true;
  ctrl.syncDetail();
  now += 5000;
  doc.hidden = false;
  ctrl.syncDetail();
  now += 1500;
  route = 'board';
  hash = '#/';
  ctrl.syncDetail();
  assert.equal(notes.length, 1);
  assert.deepEqual(notes[0], { vid: 'v1', payload: { kind: 'dwell', id: 'tt100', type: 'movie', name: 'Slow Burn', ms: 3500 } });

  // Sub-400ms dwell is dropped
  route = 'detail';
  hash = '#/detail/movie/tt100';
  ctrl.syncDetail();
  now += 350;
  route = 'board';
  hash = '#/';
  ctrl.syncDetail();
  assert.equal(notes.length, 1, 'drops < 400ms dwell');

  // Episode continuity on same series + no DOM title bleed when navigating to next title
  route = 'detail';
  hash = '#/detail/series/tt200/tt200:1:1';
  domTitle = '';
  ctrl.syncDetail();
  now += 1200;
  hash = '#/detail/series/tt200/tt200:1:2';
  ctrl.syncDetail();
  assert.equal(notes.length, 1, 'episode change keeps single session');
  now += 1300;
  domTitle = 'Next Title Already Painted';
  hash = '#/detail/movie/tt300';
  ctrl.syncDetail();
  assert.equal(notes.length, 2);
  assert.deepEqual(notes[1], { vid: 'v1', payload: { kind: 'dwell', id: 'tt200', type: 'series', name: '', ms: 2500 } }, 'flushes series with total dwell and does not read next-route DOM title');

  // Clear tt300 session — opening tt300 while DOM still holds previous title must NOT inherit stale .vt-name even on
  // a popstate + hashchange double-call (syncDetail(false)) or a 16ms syncDetail() tick; once .vt-name updates, syncDetail() picks it up cleanly.
  assert.equal(ctrl.detail.name, '', 'new session ignores stale DOM .vt-name at route transition');
  ctrl.syncDetail(false);
  assert.equal(ctrl.detail.name, '', 'hashchange double-call (allowDom=false) ignores stale DOM .vt-name');
  now += 16;
  ctrl.syncDetail();
  assert.equal(ctrl.detail.name, '', 'early syncDetail still ignores unchanged stale DOM .vt-name from previous detail');
  domTitle = 'Actual Third Title';
  now += 600;
  ctrl.syncDetail();
  assert.equal(ctrl.detail.name, 'Actual Third Title', 'later syncDetail fills name from .vt-name');
  now += 500;
  route = 'board';
  hash = '#/';
  ctrl.syncDetail();
  assert.equal(notes.length, 3);
  assert.deepEqual(notes[2], { vid: 'v1', payload: { kind: 'dwell', id: 'tt300', type: 'movie', name: 'Actual Third Title', ms: 1116 } });

  // Desktop image-logo fallback populates title name when .vt-name & coreMeta are absent
  domTitle = '';
  imgAlt = 'Image Logo Film';
  route = 'detail';
  hash = '#/detail/movie/tt305';
  ctrl.syncDetail();
  now += 800;
  ctrl.syncDetail();
  assert.equal(ctrl.detail.name, 'Image Logo Film');
  route = 'board';
  hash = '#/';
  ctrl.syncDetail();
  assert.equal(notes.length, 4);
  assert.equal(notes[3].payload.name, 'Image Logo Film');
  imgAlt = '';

  // quickPlay.intent suppresses matching title (or empty hash), but NOT an unrelated title or prefix-longer id
  quickPlay.intent = { at: now - 500, hash: '#/detail/movie/tt1009' };
  route = 'detail';
  hash = '#/detail/movie/tt100';
  ctrl.syncDetail();
  now += 1000;
  route = 'board';
  hash = '#/';
  ctrl.syncDetail();
  assert.equal(notes.length, 5, 'prefix-longer quickPlay.intent.hash (tt1009) must NOT suppress dwell on tt100');

  quickPlay.intent = { at: now - 500, hash: '#/detail/movie/tt100' };
  route = 'detail';
  hash = '#/detail/movie/tt100';
  ctrl.syncDetail();
  now += 5000;
  route = 'board';
  hash = '#/';
  ctrl.syncDetail();
  assert.equal(notes.length, 5, 'matching quickPlay.intent suppresses dwell');
  quickPlay.intent = null;

  // Player bounce < 2500ms suppressed; >= 2500ms recorded
  route = 'detail';
  hash = '#/detail/movie/tt100';
  ctrl.syncDetail();
  now += 1800;
  route = 'player';
  hash = '#/player/xyz';
  ctrl.syncDetail();
  assert.equal(notes.length, 5, '< 2500ms bounce into player is suppressed');

  route = 'detail';
  hash = '#/detail/movie/tt100';
  ctrl.syncDetail();
  now += 3000;
  route = 'player';
  hash = '#/player/xyz';
  ctrl.syncDetail();
  assert.equal(notes.length, 6, '>= 2500ms before player is recorded');
  assert.equal(notes[5].payload.ms, 3000);

  // discard() drops open detail WITHOUT flushing and suppresses that URL until navigation away
  route = 'detail';
  hash = '#/detail/movie/tt100';
  ctrl.syncDetail();
  now += 2000;
  ctrl.discard();
  assert.equal(ctrl.detail, null);
  ctrl.syncDetail();
  assert.equal(ctrl.detail, null, 'discard() suppresses still-open detail URL for next account');
  ctrl.flushDetail('leave');
  assert.equal(notes.length, 6, 'discard() emits nothing');
  route = 'board';
  hash = '#/';
  ctrl.syncDetail();

  // onViewerSwitch flushes outgoing viewer and suppresses still-open detail URL for incoming non-kids viewer until they navigate away
  route = 'detail';
  hash = '#/detail/movie/tt100';
  ctrl.syncDetail();
  now += 1600;
  ctrl.onViewerSwitch();
  viewer = { id: 'v2', stremioId: 'p2', kids: false };
  assert.equal(notes.length, 7);
  assert.equal(notes[6].vid, 'v1');
  assert.equal(notes[6].payload.ms, 1600);
  // Same detail URL still open after switch: must NOT start a session under v2
  domTitle = 'Outgoing Title Still Rendered';
  ctrl.syncDetail();
  now += 5000;
  // Direct navigation from suppressed tt100 -> tt350 must still guard stale DOM title from tt100
  hash = '#/detail/movie/tt350';
  ctrl.syncDetail(false);
  now += 16;
  ctrl.syncDetail();
  assert.equal(ctrl.detail.name, '', 'direct navigation from suppressed title guards stale DOM name');
  domTitle = 'Incoming Real Title';
  now += 600;
  ctrl.syncDetail();
  assert.equal(ctrl.detail.name, 'Incoming Real Title');
  route = 'board';
  hash = '#/';
  ctrl.syncDetail();
  assert.equal(notes.length, 8, 'outgoing tt100 suppressed while incoming direct tt350 records cleanly');
  assert.equal(notes[7].vid, 'v2');
  assert.equal(notes[7].payload.id, 'tt350');
  assert.equal(notes[7].payload.name, 'Incoming Real Title');
  domTitle = '';

  // Kids profile records nothing
  viewer = { id: 'kid1', stremioId: 'p3', kids: true };
  route = 'detail';
  hash = '#/detail/movie/tt100';
  ctrl.syncDetail();
  now += 4000;
  ctrl.flushDetail('leave');
  assert.equal(notes.length, 8, 'kids profile records no dwell');
});

test('REV 139: forYou.seed skips dismissed titles so Home fallback cannot seed from a dismissed film', { skip }, () => {
  const { row, state } = recommendationRow({
    premium: true,
    extra: {
      veraSearch: {
        forYou: async () => null,
        forYouSignalsFor: () => ({ tt2: { dismissedAt: Date.now() } }),
        tasteIsDismissed: (item, sig) => !!(sig && sig.dismissedAt && item._id === 'tt2'),
      },
    },
  });
  state.history = [{ _id: 'tt2', type: 'movie', name: 'Dismissed Film', state: { lastWatched: ago(2), duration: 7200, overallTimeWatched: 2160, timesWatched: 0 } }];
  assert.equal(row.seed(), null, 'sole dismissed film is excluded from forYou.seed()');
});

test('tags: every kept TMDB keyword keeps its ID, so a retrieval keyword past the sixth stays weak in Mood (REV 173)', { skip }, async () => {
  const plain = plugin({ fetchImpl: async () => ({ ok: false, status: 404 }) });
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'nature', 'g', 'h'];
  plain.p.get = async () => ({ keywords: { results: names.map((name, i) => ({ id: name === 'nature' ? 18330 : 100 + i, name })) } });
  const r = await plain.reco.tags.fetchTitleTags({ type: 'movie', tmdbId: 5, title: 'X', imdbId: 'tt5', full: true });
  assert.ok(Array.from(r.tags).includes('nature'));
  assert.deepEqual(Array.from(r.kwIds), [100, 101, 102, 103, 104, 105, 18330, 107], 'one ID per kept name, the 7th included');
});
