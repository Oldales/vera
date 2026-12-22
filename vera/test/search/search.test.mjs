import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { preview as enginePreview } from '../../bridge/views.js';
import { runWithApiKeys, androidKtPath, repoRoot as _veraRepoRoot } from "../repo.mjs";

const source = (process.env.VERA_BUILD || _veraRepoRoot) ? readFileSync(join((process.env.VERA_BUILD || _veraRepoRoot), 'dxbi.plugin.js'), 'utf8') : '';
function plugin({ perViewer = false, ownProgress = () => true, watched = null, keep = null, verdict = () => true, key = 'test-only', results = [], library = [], addons = [], libraryPages = [library], mine = () => true, catalogItems = [{ id: 'tt1', type: 'movie', name: 'Fallback' }], resolverWait = () => new Promise(r => setTimeout(r, 3)), people = [{id: 12, name: "Christopher Nolan", known_for_department: "Directing", popularity: 30, profile_path: "/nolan.jpg"}], extra = {} } = {}) {
  const calls = [], saved = new Map(); let viewer = 'a', active = 0, peak = 0, libraryPage = 0; let dispatchOverride = null;
  const ctx = {
    URL, AbortSignal, Date, setTimeout, clearTimeout, settings: { tmdbKey: key, watchStats: watched !== 'off' },
    stats: { data: { genres: watched && watched !== 'off' ? watched : {} }, load() {} },
    store: { get: (k, d) => saved.get(k) ?? d, set: (k,v) => saved.set(k,v) },
    viewers: { key: k => viewer + ':' + k, current: () => ({ id: viewer }) },
    viewerLibrary: { raw: () => new Map(libraryPages.flat().map(i => [i._id, i])), mine, on: () => perViewer },
    viewerProgress: { apply: (item) => ownProgress(item) },
    api: { phone: { veraKeep: keep || (async a => a.filter(t => t.id !== 'tt999')), veraVerdict: (type, id) => verdict(type, id) } },
    core: () => ({ getState: async field => { assert.equal(field,'ctx','Search must never read the Library model'); return { profile: { addons } }; }, dispatch: async a => { if (dispatchOverride) return dispatchOverride(a); calls.push(a); if (a.args?.action === 'LibraryItemMarkAsWatched') { const i = library.find(i => i._id === a.args.args.id); if (i) i.watched = a.args.args.is_watched; } if (a.action === 'Load') libraryPage = 0; if (a.args?.action === 'LoadNextPage') libraryPage++; } }),
    fetch: async url => {
      const u = new URL(url); calls.push(u);
      let value;
      if (u.pathname.includes('/external_ids')) { active++; peak = Math.max(peak, active); await resolverWait(); active--; value = { imdb_id: u.pathname.includes('/404/') ? null : 'tt' + u.pathname.split('/')[3] }; }
      else if (u.pathname.includes('/discover/')) value = { results, total_pages: 3, total_results: 60 };
      else if (u.pathname.includes('/genre/')) value = { genres: [{ id: 16, name: 'Animation' }, { id: 35, name: 'Comedy' }] };
      else if (u.pathname.includes('/search/person')) value = { results: people };
      else if (u.pathname.includes('/catalog/')) value = { metas: typeof catalogItems === 'function' ? catalogItems(u) : catalogItems };
      else throw new Error('Unexpected network request');
      return { ok: true, json: async () => value };
    },
  };
  Object.assign(ctx, extra);
  const a = source.indexOf('  const veraWatch = {'), b = source.indexOf('\n  const api = {', a);
  assert.ok(a >= 0 && b > a);
  const { p, reco } = runWithApiKeys(source.slice(a,b) + '\n({ p: veraSearch, reco: { taste: veraTaste, signals: veraSignals, recs: veraRecs, tags: veraTags, billboard: veraBillboardPool, moreLike: veraMoreLike, moods: veraMood, catalog: veraCatalog } })', ctx);
  return { p, reco, calls, saved, setDispatch: fn => { dispatchOverride = fn; }, peak: () => peak, viewer: v => { viewer = v; }, setKey: key => { ctx.settings.tmdbKey = key; }, setFetch: fn => { ctx.fetch = fn; } };
}
const skip = !(process.env.VERA_BUILD || _veraRepoRoot);
test('Library opens matching saved rows while the other storage bucket still belongs to the old profile', { skip }, async () => {
  const { p } = plugin({
    library: [{ _id: 'tt2', type: 'series', name: 'New show', state: {} }],
    extra: {
      viewers: { current: () => ({ id: 'b', stremioId: 'new' }) },
      veraStremio: { on: () => true },
      localStorage: { getItem: key => JSON.stringify(key === 'library'
        ? { uid: 'old', items: { tt1: {} } }
        : { uid: 'new', items: { tt2: {} } }) },
    },
  });
  assert.deepEqual(Array.from((await p.library('', true)).items, item => item.id), ['tt2']);
});

test('Typed-search marks drop a snapshot if the viewer changes before the reply', { skip }, async () => {
  const { p, viewer } = plugin({ library: [{ _id: 'tt1', state: { timesWatched: 1 } }] });
  const pending = p.marks(['tt1']);
  viewer('b');
  assert.deepEqual(plain((await pending).marks), {});
  assert.deepEqual(plain((await p.marks(['tt1'])).marks), { tt1: { watched: true, inList: true } });
});

test('More Like This discards a late reply when the viewer changes while TMDB is answering', { skip }, async () => {
  let current = 'kid';
  const { p, reco } = plugin({ keep: async items => current === 'adult' ? items : [],
    extra: { viewers: { current: () => ({ id: current }) } } });
  let release;
  reco.moreLike.moreOf = () => new Promise(resolve => { release = resolve; });
  const pending = p.more('movie', 'tt1');
  current = 'adult';
  const adult = p.more('movie', 'tt1');
  release({ tmdb: true, like: [{ id: 'tt2' }], videos: [], complete: true });
  assert.deepEqual(plain((await pending).like), []);
  assert.deepEqual(plain((await adult).like), [{ id: 'tt2' }]);
});

test('Browse uses watched flags only from the current Stremio profile', { skip }, async () => {
  const a = source.indexOf('  const viewerLibrary = {');
  const start = source.indexOf('    raw(', a);
  const end = source.indexOf('\n    },', start);
  assert.ok(a >= 0 && start > a && end > start);
  const buckets = {
    library: { uid: 'old-profile', items: { tt1: { _id: 'tt1', state: { timesWatched: 1 } } } },
    library_recent: { uid: 'new-profile', items: { tt2: { _id: 'tt2', state: { timesWatched: 1 } } } },
  };
  const localStorage = { getItem: key => JSON.stringify(buckets[key]) };
  const { raw } = runWithApiKeys('({' + source.slice(start, end) + '\n    }})', { localStorage });
  const { p } = plugin({
    results: [{ id: 1, title: 'Old profile watched it' }, { id: 2, title: 'New profile watched it' }],
    extra: {
      viewers: { key: k => 'a:' + k, current: () => ({ id: 'a', stremioId: 'new-profile' }) },
      veraStremio: { on: () => true },
      viewerLibrary: { raw, mine: () => true, on: () => false },
    },
  });
  const result = await p.browse({ hideWatched: true });
  assert.deepEqual(Array.from(result.items, item => item.id), ['tt1']);
  assert.equal(result.hidden, 1);
});

test("My List shows the active profile's bucket while the other bucket is stale", { skip }, async () => {
  const item = { _id: 'tt2', type: 'movie', name: 'This profile' };
  const buckets = { library: { uid: 'old', items: { tt1: { _id: 'tt1' } } }, library_recent: { uid: 'new', items: { tt2: item } } };
  const { p } = plugin({
    library: [item],
    extra: {
      localStorage: { getItem: key => JSON.stringify(buckets[key]) },
      viewers: { current: () => ({ id: 'b', stremioId: 'new' }) },
      veraStremio: { on: () => true },
    },
  });
  const result = await p.library('', true);
  assert.deepEqual(Array.from(result.items, title => title.id), ['tt2']);
});

test('A Home row on Search: its addon list for each tab, All mixing its films and series, and the tabs it has', { skip }, async () => {
  const extra = [{ name: 'skip' }];
  const main = { transportUrl: 'https://main.example/manifest.json', manifest: { catalogs: [
    { id: 'top', type: 'movie', extra },
    { id: 'top', type: 'series', extra },
    { id: 'films-only', type: 'movie' },
  ] } };
  const other = { transportUrl: 'https://other.example/manifest.json', manifest: { catalogs: [
    { id: 'films-only', type: 'series' },
    { id: 'top', type: 'series' },
  ] } };
  const { p, calls } = plugin({ addons: [main, other], catalogItems: url => {
    const type = url.pathname.split('/')[2];
    const page = url.pathname.includes('skip=1') ? 2 : 1;
    return [{ id: type + page, type }];
  } });
  const row = 'https://main.example/manifest.json|movie|top';
  const first = await p.browse({ type: 'all', catalog: row }, 1);
  const second = await p.browse({ type: 'all', catalog: row }, 2);
  assert.equal(Array.from(first.items, t => t.id).join(','), 'movie1,series1');
  assert.equal(Array.from(second.items, t => t.id).join(','), 'movie2,series2');
  assert.equal(Array.from(first.types).join(','), 'all,movie,series');
  assert.ok(calls.filter(u => u.pathname.includes('/catalog/')).every(u => u.host === 'main.example'));
  // (one tab: that type's list only)
  const series = await p.browse({ type: 'series', catalog: row }, 1);
  assert.equal(Array.from(series.items, t => t.id).join(','), 'series1');
  // (a list only one type has: its tab alone; another addon's list of the same id isn't it)
  const films = await p.browse({ type: 'movie', catalog: 'https://main.example/manifest.json|movie|films-only' }, 1);
  assert.equal(Array.from(films.types).join(','), 'movie');
  assert.equal(Array.from(films.items, t => t.id).join(','), 'movie1');
  assert.ok(!calls.some(u => u.host === 'other.example'));
});
test('A Home row on Search: an anime list is its series side, and Search lists it under Series', { skip }, async () => {
  const anime = { transportUrl: 'https://anime.example/manifest.json', manifest: { name: 'Anime', catalogs: [{ id: 'season', type: 'anime' }] } };
  const { p } = plugin({ addons: [anime], catalogItems: () => [{ id: 'kitsu:1', type: 'anime', name: 'Frieren' }] });
  const r = await p.browse({ type: 'series', catalog: 'https://anime.example/manifest.json|anime|season' }, 1);
  assert.equal(Array.from(r.types).join(','), 'series');
  assert.equal(Array.from(r.items, t => t.id).join(','), 'kitsu:1');
  assert.ok((await p.config('series', false)).catalogs.some(c => c.key.endsWith('|anime|season')));
  assert.ok(!(await p.config('movie', false)).catalogs.some(c => c.key.endsWith('|anime|season')));
});
test('A Home row on Search: with a genre, All asks only the side whose list takes it', { skip }, async () => {
  const main = { transportUrl: 'https://main.example/manifest.json', manifest: { catalogs: [
    { id: 'top', type: 'movie', extra: [{ name: 'genre', options: ['Action', 'Drama'] }] },
    { id: 'top', type: 'series' },
  ] } };
  const { p, calls } = plugin({ addons: [main], catalogItems: url => [{ id: url.pathname.split('/')[2] + '1', type: url.pathname.split('/')[2] }] });
  const r = await p.browse({ type: 'all', catalog: 'https://main.example/manifest.json|movie|top', genres: { Action: 1 } }, 1);
  assert.equal(Array.from(r.items, t => t.id).join(','), 'movie1');
  assert.ok(calls.some(u => u.pathname.includes('/movie/top/genre=Action')));
  assert.ok(!calls.some(u => u.pathname.includes('/series/')), 'the series list takes no genre: not asked');
  // (a genre neither side takes: nothing, and the tabs are still said)
  const none = await p.browse({ type: 'series', catalog: 'https://main.example/manifest.json|movie|top', genres: { Action: 1 } }, 1);
  assert.equal(none.items.length, 0);
  assert.equal(Array.from(none.types).join(','), 'all,movie,series');
});
test('A Home row on Search: an anime row keeps its own list though a series list has the same id', { skip }, async () => {
  const both = { transportUrl: 'https://both.example/manifest.json', manifest: { catalogs: [{ id: 'top', type: 'series' }, { id: 'top', type: 'anime' }] } };
  const { p, calls } = plugin({ addons: [both], catalogItems: url => [{ id: url.pathname.split('/')[2] + '1', type: 'series' }] });
  const r = await p.browse({ type: 'series', catalog: 'https://both.example/manifest.json|anime|top' }, 1);
  assert.equal(Array.from(r.items, t => t.id).join(','), 'anime1');
  assert.ok(!calls.some(u => u.pathname.includes('/catalog/series/')));
  // (REV 48: the row's link names the addon without "/manifest.json", or with a slash at the end)
  for (const base of ['https://both.example', 'https://both.example/']) {
    calls.length = 0;
    const s = await p.browse({ type: 'series', catalog: base + '|anime|top' }, 1);
    assert.equal(Array.from(s.items, t => t.id).join(','), 'anime1', base);
    assert.ok(!calls.some(u => u.pathname.includes('/catalog/series/')), base);
  }
});
test('A Home row on Search: a side that ran out is not asked again, and All goes on with the other', { skip }, async () => {
  const extra = [{ name: 'skip' }];
  const main = { transportUrl: 'https://main.example/manifest.json', manifest: { catalogs: [
    { id: 'top', type: 'movie', extra },
    { id: 'top', type: 'series', extra },
  ] } };
  const { p, calls } = plugin({ addons: [main], catalogItems: url => {
    const type = url.pathname.split('/')[2];
    const m = url.pathname.match(/skip=(\d+)/);
    const page = m ? Number(m[1]) + 1 : 1;
    // (the series catalog has one page only)
    return type === 'series' && page > 1 ? [] : [{ id: type + page, type }];
  } });
  const row = { type: 'all', catalog: 'https://main.example/manifest.json|movie|top' };
  await p.browse(row, 1);
  const second = await p.browse(row, 2);
  assert.equal(Array.from(second.items, t => t.id).join(','), 'movie2');
  assert.equal(second.more, true);
  const before = calls.filter(u => u.pathname.includes('/series/')).length;
  const third = await p.browse(row, 3);
  assert.equal(Array.from(third.items, t => t.id).join(','), 'movie3');
  assert.equal(calls.filter(u => u.pathname.includes('/series/')).length, before, 'the series catalog that ran out is not asked again');
});
test('Genre configuration: concurrent requests share one successful lookup, and a new key gets a fresh lookup', { skip }, async () => {
  const { p, calls, setKey } = plugin();
  const results = await Promise.all(Array.from({ length: 6 }, () => p.config('movie')));
  assert.equal(calls.filter(u => u.pathname.includes('/genre/')).length, 1);
  results[0].genres[0].name = 'changed by caller';
  assert.notEqual((await p.config('movie')).genres[0].name, 'changed by caller');
  assert.equal(calls.filter(u => u.pathname.includes('/genre/')).length, 1);
  setKey('different-test-key'); await p.config('movie');
  assert.equal(calls.filter(u => u.pathname.includes('/genre/')).length, 2);
});
test('Genre configuration: failures are retried rather than cached', { skip }, async () => {
  const { p, setFetch } = plugin(); let attempts = 0;
  setFetch(async () => { attempts++; if (attempts === 1) throw new Error('offline'); return { ok: true, json: async () => ({ genres: [{ id: 1, name: 'Drama' }] }) }; });
  await assert.rejects(p.get('genre/movie/list'), /could not be reached/);
  assert.equal((await p.get('genre/movie/list')).genres[0].name, 'Drama'); assert.equal(attempts, 2);
});
// (the Android apps' files as vera/mobile.mjs makes them: checked in the Android job, not the Windows build's)
const noAndroid = !(process.env.VERA_ANDROID_BUILD || _veraRepoRoot) && !((process.env.VERA_BUILD || _veraRepoRoot) && existsSync(join((process.env.VERA_BUILD || _veraRepoRoot), 'tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/search/VeraSearch.kt')));

const tick = () => new Promise(resolve => setImmediate(resolve));
function resolverGate() {
  const waiting = [];
  return { wait: () => new Promise(resolve => waiting.push(resolve)), release: () => waiting.splice(0).forEach(resolve => resolve()) };
}

test('Catalog paging: skip by what came (pages of 20), a page asked again shows its titles again', { skip }, async () => {
  // an addon that pages by 20: skip=N gives titles N..N+19, and nothing after 60
  const catalogItems = (u) => { const m = /skip=(\d+)/.exec(u.pathname); const from = m ? Number(m[1]) : 0; return from >= 60 ? [] : Array.from({ length: 20 }, (_, i) => ({ id: 'tt' + (from + i), type: 'movie' })); };
  const { p, calls } = plugin({ key: '', catalogItems, addons: [{ transportUrl: 'https://example.org/manifest.json', manifest: { id: 'com.linvo.cinemeta', catalogs: [{ id: 'top', type: 'movie', extra: [{ name: 'skip' }] }] } }] });
  const first = await p.browse(p.defaults());
  assert.equal(first.items.length, 20); assert.equal(first.more, true);
  const second = await p.browse(p.defaults(), 2);
  assert.deepEqual([second.items[0].id, second.items.length, second.more], ['tt20', 20, true]);
  // (page 2's answer lost on the way: asked again, the same titles come back, and paging goes on)
  const again = await p.browse(p.defaults(), 2);
  assert.deepEqual([again.items[0].id, again.items.length, again.more], ['tt20', 20, true]);
  const third = await p.browse(p.defaults(), 3);
  assert.equal(third.items[0].id, 'tt40');
  const skips = calls.filter(c => c instanceof URL).map(u => (/skip=(\d+)/.exec(u.pathname) || [])[1]);
  assert.deepEqual(skips, ['0', '20', '20', '40']);
});

test('Catalog paging requires declared skip and stops on repeated ids', { skip }, async () => {
  const catalogItems = Array.from({length:100}, (_,i) => ({id:'tt'+i,type:'movie'}));
  for (const paging of [false,true]) {
    const {p,calls} = plugin({key:'',catalogItems,addons:[{transportUrl:'https://example.org/manifest.json',manifest:{id:'com.linvo.cinemeta',catalogs:[{id:'top',type:'movie',extra:paging ? [{name:'skip'}] : []}]}}]});
    const first = await p.browse(p.defaults());
    assert.equal(first.items.length,100); assert.equal(first.more,paging);
    const second = await p.browse(p.defaults(),2);
    assert.equal(second.items.length,0); assert.equal(second.more,false);
    const urls = calls.filter(c => c instanceof URL);
    assert.equal(urls.length,paging ? 2 : 1);
    assert.equal(urls[0].pathname.includes('skip='),paging);
    if (paging) assert.ok(urls[1].pathname.includes('skip=100'));
  }
});

test('Resolver queue has a shared limit and deduplicates in-flight TMDB identities', { skip }, async () => {
  const gate = resolverGate();
  const {p,calls,peak} = plugin({resolverWait:gate.wait});
  const ids = [1,2,3,4,5,6,7,8,9,10,1,2,4];
  const requests = ids.map(id => p.imdb('movie',id));
  assert.equal(calls.length,8);
  gate.release(); await tick();
  assert.equal(calls.length,10); assert.equal(peak(),8);
  gate.release();
  assert.deepEqual(Array.from(await Promise.all(requests)),ids.map(id => 'tt'+id));
  assert.equal(calls.filter(u => u.pathname.includes('/1/')).length,1);
});

test('Browse publishes visible prefix before cold page finishes and cancels remaining work', { skip }, async () => {
  const gate = resolverGate();
  const {p,calls,peak} = plugin({resolverWait:gate.wait,results:Array.from({length:20}, (_,i)=>({id:i+1,title:'Title'}))});
  const first = await p.browse(p.defaults(),1,'first');
  assert.equal(first.pending,true); assert.equal(first.items.length,0);
  gate.release(); await tick();
  const partial = await p.browse(p.defaults(),1,'first');
  assert.equal(partial.pending,true); assert.deepEqual(Array.from(partial.items,t=>t.id),['tt1','tt2','tt3']);
  p.cancel('first'); gate.release(); await tick();
  assert.equal(calls.filter(u=>u.pathname?.includes('/external_ids')).length,6);
  await assert.rejects(p.browse(p.defaults(),1,'first'),/superseded/);
  assert.ok(peak()<=3);
});

test('Overlapping filter browses reuse in-flight lookups and abandon superseded rows', { skip }, async () => {
  const gate = resolverGate();
  const {p,calls,peak} = plugin({resolverWait:gate.wait,results:Array.from({length:20}, (_,i)=>({id:i+1,title:'Title'}))});
  await p.browse(p.defaults(),1,'old');
  await p.browse({...p.defaults(),rating:7},1,'new');
  assert.equal(calls.filter(u=>u.pathname?.includes('/external_ids')).length,3);
  gate.release(); await tick();
  assert.equal(calls.filter(u=>u.pathname?.includes('/1/external_ids')).length,1);
  assert.equal((await p.browse(p.defaults(),1,'new')).items.length,3);
  p.cancel('old'); // late cancellation must not cancel the current request
  assert.equal((await p.browse(p.defaults(),1,'new')).pending,true);
  p.cancel('new'); gate.release(); await tick();
  assert.ok(peak()<=3);
  assert.equal(calls.filter(u=>u.pathname?.includes('/external_ids')).length,6);
});

test('Phone viewer change resets pagination, transient state and scroll; browse polls snapshots', { skip }, () => {
  const kotlin = readFileSync(androidKtPath("VeraSearch.kt"),'utf8');
  const engineKt = readFileSync(androidKtPath("SearchSessionEngine.kt"),'utf8');
  const reducerKt = readFileSync(androidKtPath("SearchSessionReducer.kt"),'utf8');
  // (keyed by the viewer's id, read once as viewerId; pagination/transient browse state lives in viewer-keyed SearchSessionEngine)
  assert.ok(kotlin.includes('val viewerId = viewer?.id'));
  assert.ok(kotlin.includes('val engine = remember(viewerId)'));
  for (const name of ['page','more','loading','error','hidden','reload','total'])
    assert.match(reducerKt, new RegExp('val '+name+':'));
  assert.match(kotlin, /var people by remember\(viewerId, query\)/);
  // (the grid's place: per viewer, and kept for the visit, so Back from a title finds it)
  assert.ok(kotlin.includes('rememberSaveable(viewerId, saver = LazyGridState.Saver) { LazyGridState() }'));
  assert.ok(kotlin.includes('call("veraSearchBrowse", effective, page, requestId)') && engineKt.includes('port.callBrowse(effective, reqPage, requestId)'));
  assert.ok(kotlin.includes('call("veraSearchCancel", requestId)') && engineKt.includes('port.callCancel(requestId)'));
});
test('Hidden gems: well rated by 50 to maxVotes people; without maxVotes no upper limit', { skip }, () => {
  const {p}=plugin();
  const q=p.params({...p.defaults(),rating:7,maxVotes:1500},1); assert.equal(q['vote_count.lte'],1500); assert.equal(q['vote_count.gte'],50); assert.equal(q['vote_average.gte'],7);
  assert.equal(p.params({...p.defaults(),maxVotes:1500},1)['vote_count.gte'],50);
  assert.equal(p.params(p.defaults(),1)['vote_count.lte'],undefined);
});
test('Search preferences persist independently for each viewer', { skip }, () => {
  const {p,viewer}=plugin(); p.prefs({ sort:'rated', hideWatched:false }); viewer('b'); assert.equal(p.prefs().sort,'popular'); viewer('a'); assert.equal(p.prefs().sort,'rated'); assert.equal(p.prefs().hideWatched,false);
});
test('Search builds AND genres, excluded genres, date, rating, runtime and person constraints', { skip }, () => {
  const {p}=plugin(); const f={...p.defaults(),genres:{35:1,18:1,27:-1},sort:'rated',rating:7,length:'medium',decades:[1990,2020],person:{id:5}};
  const q=p.params(f,2); assert.equal(q.with_genres,'18,35'); assert.equal(q.without_genres,'27'); assert.equal(q['vote_count.gte'],500); assert.equal(q['with_runtime.gte'],90); assert.equal(q['with_runtime.lte'],150); assert.equal(q.with_people,5); assert.equal(q.page,2); assert.ok(q['primary_release_date.lte'] <= new Date().toISOString().slice(0,10));
});
test('Search moods and Spotlight lists: any of several genres, and out in the last days', { skip }, () => {
  const {p}=plugin();
  // Adrenaline: Action or Thriller (an OR, only when no genre is required)
  assert.equal(p.params({...p.defaults(),anyGenres:[28,53],rating:6.5},1).with_genres,'28|53');
  assert.equal(p.params({...p.defaults(),genres:{35:1},anyGenres:[28,53]},1).with_genres,'35');
  // New releases: from 60 days ago to today
  const q=p.params({...p.defaults(),recentDays:60},1);
  const from=new Date(Date.now()-60*86400000).toISOString().slice(0,10);
  assert.equal(q['primary_release_date.gte'],from);
  assert.ok(q['primary_release_date.lte'] >= from);
  assert.equal(p.params({...p.defaults(),type:'series',recentDays:60},1)['first_air_date.gte'],from);
});
test('REV 175 lists: New releases are new to streaming or new episodes; Browse is most watched', { skip }, () => {
  const {p}=plugin();
  const from=new Date(Date.now()-60*86400000).toISOString().slice(0,10), today=new Date().toISOString().slice(0,10);
  // Films: a digital or disc release in the window, whatever the cinema date; newest first with a vote floor
  const m=p.params({...p.defaults(),recentDays:60,fresh:true,sort:'newest'},1);
  assert.equal(m.with_release_type,'4|5'); assert.equal(m['release_date.gte'],from); assert.equal(m['release_date.lte'],today);
  assert.equal(m['primary_release_date.gte'],undefined); assert.equal(m.sort_by,'primary_release_date.desc'); assert.equal(m['vote_count.gte'],20);
  // Series: an episode aired in the window (a returning show counts), not only new shows
  const s=p.params({...p.defaults(),type:'series',recentDays:60,fresh:true,sort:'newest'},1);
  assert.equal(s['air_date.gte'],from); assert.equal(s['air_date.lte'],today); assert.equal(s['first_air_date.gte'],undefined);
  assert.equal(s.with_release_type,undefined); assert.equal(s['vote_count.gte'],10);
  // Most watched: all-time vote count, both ways; Popular now stays TMDB's popularity
  assert.equal(p.params({...p.defaults(),sort:'votes'},1).sort_by,'vote_count.desc');
  assert.equal(p.params({...p.defaults(),sort:'votes',reverse:true},1).sort_by,'vote_count.asc');
  assert.equal(p.params(p.defaults(),1).sort_by,'popularity.desc');
  // All merges both sides by vote count under Most watched
  assert.equal(p.allFirst({vote_count:900,popularity:1},{vote_count:10,popularity:99},{sort:'votes'}),true);
  // New releases' own order (popular first) and Most watched keep the fresh list's vote floor
  assert.equal(p.params({...p.defaults(),recentDays:60,fresh:true,sort:'popular'},1)['vote_count.gte'],20);
  assert.equal(p.params({...p.defaults(),type:'series',recentDays:60,fresh:true,sort:'votes'},1)['vote_count.gte'],10);
  // (a mood's plain window on Popular: no floor added, as before)
  assert.equal(p.params({...p.defaults(),recentDays:60,sort:'popular'},1)['vote_count.gte'],undefined);
});
test('REV 175: New releases on Highest rated stays on TMDB (the catalog has no streaming or episode dates)', { skip }, async () => {
  let asked = 0;
  const { p, reco, calls } = plugin({ results: [{ id: 5, title: 'Fresh', popularity: 3, vote_count: 40, release_date: '2026-11-30' }] });
  Object.assign(reco.catalog, { enabled: () => true, browsePage: async () => { asked++; return { rows: [{ media: 'movie', t: { id: 7, title: 'Catalog', vote_count: 900, release_date: '2001-01-01', _imdbId: 'tt7' } }], more: false, total: null, fromCatalog: true }; } });
  await p.browse({ ...p.defaults(), recentDays: 60, fresh: true, sort: 'rated' }, 1);
  assert.equal(asked, 0);
  assert.ok(calls.some(u => u instanceof URL && u.pathname.includes('/discover/movie') && u.searchParams.get('with_release_type') === '4|5'));
  // (without fresh, Highest rated still asks the catalog: the harness reaches it)
  await p.browse({ ...p.defaults(), sort: 'rated' }, 1);
  assert.equal(asked, 1);
});
test('Search rejects decade gaps and combines Other with selected languages', { skip }, () => {
  const {p}=plugin(); const f={...p.defaults(),decades:[1990,2020],languages:['en','other']}; assert.equal(p.accepts({release_date:'2012-01-01',original_language:'en'},f),false); assert.equal(p.accepts({release_date:'2024-01-01',original_language:'fr'},f),true); assert.equal(p.accepts({release_date:'2024-01-01',original_language:'ja'},f),false);
});
test('Anime uses Japanese animation and omits Animation from genre picker', { skip }, async () => {
  const {p}=plugin(); const q=p.params({...p.defaults(),type:'anime'},1); assert.equal(q.with_genres,'16'); assert.equal(q.with_original_language,'ja'); assert.equal((await p.config('anime')).genres.length,1);
});
test('Decades: the slider\'s Older end is everything through 1929; a range is every decade between its ends', { skip }, () => {
  const {p}=plugin();
  const older={...p.defaults(),decades:[1900]}; const q=p.params(older,1);
  assert.equal(q['primary_release_date.lte'],'1929-12-31'); assert.equal(q['primary_release_date.gte'],undefined);
  assert.equal(p.accepts({release_date:'1925-01-01'},older),true); assert.equal(p.accepts({release_date:'1935-01-01'},older),false);
  const range={...p.defaults(),decades:[1990,2000,2010]}; const r=p.params(range,1);
  assert.equal(r['primary_release_date.gte'],'1990-01-01'); assert.equal(r['primary_release_date.lte'],'2019-12-31');
  assert.equal(p.accepts({release_date:'2005-06-01'},range),true); assert.equal(p.accepts({release_date:'2021-06-01'},range),false);
});
test('Sort turned around: the other direction for each order, films and series', { skip }, () => {
  const {p}=plugin();
  const by=(sort,type='movie')=>p.params({...p.defaults(),sort,type,reverse:true},1).sort_by;
  assert.equal(by('popular'),'popularity.asc'); assert.equal(by('newest'),'primary_release_date.asc');
  assert.equal(by('rated'),'vote_average.asc'); assert.equal(by('az'),'title.desc'); assert.equal(by('az','series'),'name.desc');
  assert.equal(p.params({...p.defaults(),sort:'newest'},1).sort_by,'primary_release_date.desc');
});
test('All: films and series asked together, each its own type, totals added, in the chosen order', { skip }, async () => {
  const {p,calls}=plugin({results:[{id:2,title:'Two',name:'Two',popularity:9,release_date:'2021-01-01',first_air_date:'2021-01-01'},{id:1,title:'One',name:'One',popularity:5,release_date:'2020-01-01',first_air_date:'2020-01-01'}]});
  const r=await p.browse({...p.defaults(),type:'all'});
  const paths=new Set(calls.filter(u=>u instanceof URL&&u.pathname.includes('/discover/')).map(u=>u.pathname.split('/').pop()));
  assert.deepEqual(paths,new Set(['movie','tv']));
  assert.deepEqual(new Set(r.items.map(t=>t.type)),new Set(['movie','series']));
  // (most popular first, films before series when level; the fixture's every page is the same two titles, so
  // films' next page, Two at 9, comes before series' One at 5)
  assert.deepEqual(Array.from(r.items.slice(0,4),t=>t.id+':'+t.type),['tt2:movie','tt2:series','tt1:movie','tt2:movie']);
  assert.equal(r.total,120);
  assert.equal((await p.count({...p.defaults(),type:'all'})).total,120);
  // genres: the series side has the series genre holding each (Action in Action & Adventure); Horror only: no series
  const [films,series]=p.sides({...p.defaults(),type:'all',genres:{28:1,27:-1},length:'long'});
  assert.equal(films.type,'movie'); assert.deepEqual({...series.genres},{10759:1}); assert.equal(series.length,'any');
  assert.equal(p.sides({...p.defaults(),type:'all',genres:{27:1}})[1],null);
  // (Adventure required, Action ruled out: both are Action & Adventure for series; the required one wins, either order)
  assert.deepEqual({...p.sides({...p.defaults(),type:'all',genres:{12:1,28:-1}})[1].genres},{10759:1});
  assert.deepEqual({...p.sides({...p.defaults(),type:'all',genres:{28:-1,12:1}})[1].genres},{10759:1});
  assert.equal(p.allFirst({name:'A'},{title:'b'},{sort:'az'}),true);
  assert.equal(p.allFirst({release_date:'1990-01-01'},{first_air_date:'2001-01-01'},{sort:'newest',reverse:true}),true);
});
test('All keeps the order across TMDB pages: a side that ran out is asked again before anything else is taken', { skip }, async () => {
  const {p,setFetch}=plugin();
  // films: 100, 90 then 80, 70; series: 10, 9 then 8, 7 (two pages each)
  const pages={movie:[[101,100],[102,90]],tv:[[201,10],[202,9]]};
  const second={movie:[[103,80],[104,70]],tv:[[203,8],[204,7]]};
  setFetch(async (url)=>{
    const u=new URL(url); let value;
    if (u.pathname.includes('/external_ids')) value={imdb_id:'tt'+u.pathname.split('/')[3]};
    else if (u.pathname.includes('/genre/')) value={genres:[]};
    else if (u.pathname.includes('/discover/')) {
      const media=u.pathname.split('/').pop(), page=Number(u.searchParams.get('page'));
      const rows=(page===1?pages:second)[media].map(([id,popularity])=>({id,title:'T'+id,name:'T'+id,popularity,release_date:'2020-01-01',first_air_date:'2020-01-01'}));
      value={results:rows,total_pages:2,total_results:4};
    } else throw new Error('Unexpected network request '+u);
    return {ok:true,json:async()=>value};
  });
  const r=await p.browse({...p.defaults(),type:'all'});
  assert.deepEqual(Array.from(r.items,t=>t.id),['tt101','tt102','tt103','tt104','tt201','tt202','tt203','tt204']);
  assert.equal(r.more,false); assert.equal(r.total,8);
});
// (a TMDB stand-in for All: per type, per page, [id, popularity, language]; [fail] fails one answer once)
function allFetch(setFetch, data, calls = [], fail = null) {
  setFetch(async (url)=>{
    const u=new URL(url); let value; calls.push(u);
    if (u.pathname.includes('/external_ids')) value={imdb_id:'tt'+u.pathname.split('/')[3]};
    else if (u.pathname.includes('/genre/')) value={genres:[]};
    else if (u.pathname.includes('/discover/')) {
      const media=u.pathname.split('/').pop(), page=Number(u.searchParams.get('page'));
      if (fail && fail.media===media && fail.page===page && !fail.done) { fail.done=true; throw new Error('offline'); }
      const pages=data[media]||[];
      value={results:(pages[page-1]||[]).map(([id,popularity,lang='en'])=>({id,title:'T'+id,name:'T'+id,popularity,original_language:lang,release_date:'2020-01-01',first_air_date:'2020-01-01'})),total_pages:pages.length,total_results:pages.flat().length};
    } else throw new Error('Unexpected network request '+u);
    return {ok:true,json:async()=>value};
  });
}
test('All with a genre series lack (Horror only) asks films only, as films', { skip }, async () => {
  const {p,setFetch}=plugin(); const calls=[];
  allFetch(setFetch,{movie:[[[101,50]]],tv:[[[201,40]]]},calls);
  const r=await p.browse({...p.defaults(),type:'all',genres:{27:1}});
  assert.deepEqual(Array.from(calls.filter(u=>u.pathname.includes('/discover/')),u=>u.pathname.split('/').pop()),['movie']);
  assert.deepEqual(Array.from(r.items,t=>t.id+':'+t.type),['tt101:movie']);
});
test('All: a page that keeps nothing (filtered out) is followed by the next before the other side goes ahead', { skip }, async () => {
  const {p,setFetch}=plugin();
  // films: page 1 English only (Other languages rules it out), page 2 French at 90; series: French at 10
  allFetch(setFetch,{movie:[[[101,95,'en']],[[102,90,'fr']]],tv:[[[201,10,'fr']]]});
  const r=await p.browse({...p.defaults(),type:'all',languages:['other']});
  assert.deepEqual(Array.from(r.items,t=>t.id),['tt102','tt201']);
});
test('All: a TMDB answer failing midway loses nothing; the page asked again is the same', { skip }, async () => {
  const data={movie:[[[101,100],[102,90]],[[103,80]]],tv:[[[201,85]]]};
  const {p:clean,setFetch:setClean}=plugin(); allFetch(setClean,data);
  const want=Array.from((await clean.browse({...clean.defaults(),type:'all'})).items,t=>t.id);
  assert.deepEqual(want,['tt101','tt102','tt201','tt103']);
  // (the grid asks for page 2 while page 1 is being made; films' page 2 fails once, then answers)
  const {p,setFetch}=plugin(); allFetch(setFetch,data,[],{media:'movie',page:2});
  const f={...p.defaults(),type:'all'}, sides=p.sides(f);
  await assert.rejects(p.allPage(f,sides,2,'a'),/could not be reached|offline/);
  await p.allPage(f,sides,2,'a');
  const made=p.allPaging.get('a:'+p.audienceTag()+':'+JSON.stringify(f)).made;
  assert.deepEqual(Array.from(made[0],x=>x.t.id),[101,102,201,103]);
});
test('All without TMDB: Cinemeta\'s films and series lists in turn', { skip }, async () => {
  const cat=(id,type)=>({id,type,extra:[{name:'skip'}]});
  const {p,calls}=plugin({key:'',addons:[{transportUrl:'https://example.org/manifest.json',manifest:{id:'com.linvo.cinemeta',name:'Cinemeta',catalogs:[cat('top','movie'),cat('top','series')]}}],
    catalogItems:u=>u.pathname.includes('/series/')?[{id:'tt8',type:'series',name:'S'}]:[{id:'tt7',type:'movie',name:'F'}]});
  const r=await p.browse({...p.defaults(),type:'all'});
  assert.deepEqual(Array.from(r.items,t=>t.id),['tt7','tt8']);
  assert.equal(calls.filter(u=>u instanceof URL&&u.pathname.includes('/catalog/')).length,2);
});

test('All: a superseded page request cannot append the same page twice', { skip }, async () => {
  const {p,setFetch}=plugin();
  const films = (from) => Array.from({ length: 20 }, (_, i) => [from + i, 1000 - from - i]);
  allFetch(setFetch, { movie: [films(100), films(120), films(140)], tv: [] });
  const f = { ...p.defaults(), type: 'all' }, sides = p.sides(f);
  await p.allPage(f, sides, 1, 'a');
  const requests = await Promise.all([p.allPage(f, sides, 2, 'a'), p.allPage(f, sides, 2, 'a')]);
  for (const r of requests) assert.equal(r.rows[0].t.id, 120);
  const third = await p.allPage(f, sides, 3, 'a');
  assert.deepEqual(Array.from(third.rows, x => x.t.id), films(140).map(([id]) => id));
  assert.equal(third.more, false);
});

test('an empty catalog request stays finished if the phone polls again', { skip }, async () => {
  const {p}=plugin({ key: '', addons: [] });
  const first = await p.browse(p.defaults(), 1, 'empty');
  assert.equal(first.total, 0);
  assert.equal(first.more, false);
  const again = await p.browse(p.defaults(), 1, 'empty');
  assert.equal(again.pending, false);
  assert.deepEqual(again, first);
});
test('IMDb resolution is bounded, ordered and persistent; unresolved and hidden titles drop', { skip }, async () => {
  const {p,calls,peak}=plugin({results:[1,2,3,4,404,999].map(id=>({id,title:'Title '+id,release_date:'2024-01-01'}))});
  const r=await p.browse(p.defaults()); assert.deepEqual(Array.from(r.items,t=>t.id),['tt1','tt2','tt3','tt4']); assert.ok(peak()<=3); assert.equal(r.more,true);
  const count=calls.filter(u=>u.pathname?.includes('external_ids')).length; await p.browse(p.defaults()); assert.equal(calls.filter(u=>u.pathname?.includes('external_ids')).length,count+1,'Only unresolved id is retried');
});
test('Watched filter uses core watched marks and retains badge when Show is chosen', { skip }, async () => {
  const {p}=plugin({results:[{id:1,title:'One'}],library:[{_id:'tt1',watched:true}]}); assert.equal((await p.browse(p.defaults())).hidden,1); const r=await p.browse({...p.defaults(),hideWatched:false}); assert.equal(r.items[0].watched,true);
});
test('No key uses installed Cinemeta catalog without TMDB requests', { skip }, async () => {
  const {p,calls}=plugin({key:'',addons:[{transportUrl:'https://example.org/manifest.json?config=x',manifest:{id:'com.linvo.cinemeta',name:'Cinemeta',catalogs:[{id:'top',type:'movie',extra:[{name:'genre',options:['Comedy']}]}]}}]});
  const c=await p.config(); assert.equal(c.tmdb,false); assert.equal(c.genres[0].name,'Comedy'); const r=await p.browse({...p.defaults(),genres:{Comedy:1}}); assert.equal(r.items[0].id,'tt1'); assert.ok(calls.filter(u=>u instanceof URL).every(u=>u.hostname==='example.org')); assert.equal(calls[0].searchParams.get('config'),'x'); assert.ok(decodeURIComponent(calls[0].pathname).includes('genre=Comedy'));
});
test('Watched lookup reads beyond the first Library page', { skip }, async () => {
  const {p}=plugin({results:[{id:1,title:'One'}],libraryPages:[[{_id:'tt7',watched:true}],[{_id:'tt1',watched:true}]]}); const r=await p.browse(p.defaults()); assert.equal(r.hidden,1); assert.equal(r.items.length,0);
});
test('My List dispatch addresses the held title without using meta_details', { skip }, async () => {
  const {p,calls}=plugin(); await p.list({id:'tt42',type:'movie',name:'Held'},true); assert.equal(calls[0].args.args.id,'tt42'); await p.list({id:'tt42',type:'movie'},false); assert.equal(calls[1].args.action,'RemoveFromLibrary'); assert.equal(calls[1].args.args,'tt42');
});

test('Search flag collection never reads or dispatches the Library model; raw watched state and ownership work', { skip }, async () => {
  const {p,calls}=plugin({results:[{id:1,title:'One'},{id:2,title:'Two'}],library:[{_id:'tt1',state:{flaggedWatched:true,timesWatched:1}},{_id:'tt2',state:{timesWatched:1}}],mine:id=>id==='tt1'});
  const r=await p.browse(p.defaults()); assert.equal(r.hidden,1); assert.equal(r.items[0].inLibrary,false);
  assert.equal(calls.filter(c=>!(c instanceof URL)).length,0,'No model dispatch at all');
});
test('Live count uses total_results without resolving posters or loading Library', { skip }, async () => {
  const {p,calls}=plugin({results:[{id:1,title:'One'}]}); assert.equal((await p.count(p.defaults())).total,60); assert.equal(calls.length,1); assert.equal((await p.browse(p.defaults())).total,60);
});
test('Held shared title opens details: viewer A cannot change viewer B watched state', { skip }, async () => {
  const library = [{_id:'tt42',type:'movie',watched:false,state:{timesWatched:0}}];
  const {p,calls,viewer}=plugin({library});
  viewer('b');
  const b = JSON.stringify(Array.from((await p.libraryFlags()).entries()));
  viewer('a'); assert.equal((await p.watched({id:'tt42'},true,'a')).direct,false);
  assert.equal((await p.watched({id:'tt42'},false,'a')).direct,false);
  viewer('b'); assert.equal(JSON.stringify(Array.from((await p.libraryFlags()).entries())), b);
  assert.equal(library[0].watched,false); assert.equal(calls.length,0);
  const gridUiKt = readFileSync(androidKtPath("SearchGridUi.kt"), 'utf8');
  assert.ok(gridUiKt.includes('if (!r.optBoolean("direct")) onOpen(t)'));
});
test('Person shortcut keeps TMDB identity and role for a nolan query; genre shortcut config exposes Comedy', { skip }, async () => {
  const {p,calls}=plugin(); const r=await p.shortcuts('nolan'); assert.equal(r.people[0].id,12); assert.equal(r.people[0].name,'Christopher Nolan'); assert.equal(r.people[0].role,'Directing'); assert.equal(calls[0].searchParams.get('query'),'nolan'); assert.ok((await p.config()).genres.some(g=>g.name==='Comedy'));
});

// (a hold menu's watched marks: Stremio's core gets them, ctx actions as its ActionCtx names them)
function marking({ library = [], meta = { id: 'tt77', type: 'movie', name: 'Seventy-seven', videos: [] }, perViewer = false, wait = setTimeout } = {}) {
  const store = new Map();
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  const cinemeta = { transportUrl: 'https://meta.example/manifest.json', manifest: { resources: ['catalog', { name: 'meta', types: ['movie', 'series'], idPrefixes: ['tt'] }], types: ['movie', 'series'] } };
  const asked = [];
  let onMeta = null;
  const fetch = async (url) => { asked.push(String(url)); if (onMeta) await onMeta(); return { ok: true, json: async () => ({ meta }) }; };
  const h = plugin({ library, addons: [cinemeta], perViewer, extra: { veraStremio: { on: () => true }, fetch, localStorage, setTimeout: wait, log: () => {} } });
  const ctx = () => h.calls.filter((c) => !(c instanceof URL) && c.action === 'Ctx').map((c) => plain(c.args));
  return { ...h, ctx, asked, store, waitMeta: (fn) => { onMeta = fn; } };
}

test('A hold menu marks watched where the title is (REV 49): in the library, not in it, and never for dx.bi viewers', { skip }, async () => {
  const library = [{ _id: 'tt42', type: 'movie', state: { timesWatched: 0, timeWatched: 3600000 } }, { _id: 'tt5', type: 'movie', removed: true, temp: true, state: {} }];
  const m = marking({ library });
  // (in the library: Stremio's own hold menu action, both ways)
  assert.deepEqual(plain(await m.p.watched({ id: 'tt42', type: 'movie' }, true, 'a')), { direct: true });
  assert.deepEqual(plain(await m.p.watched({ id: 'tt42', type: 'movie' }, false, 'a')), { direct: true });
  assert.deepEqual(m.ctx().slice(0, 2), [
    { action: 'LibraryItemMarkAsWatched', args: { id: 'tt42', is_watched: true } },
    { action: 'LibraryItemMarkAsWatched', args: { id: 'tt42', is_watched: false } },
  ]);
  // (not in the library: its details from the addon that has them, as the title page marks it)
  assert.deepEqual(plain(await m.p.watched({ id: 'tt77', type: 'movie' }, true, 'a')), { direct: true });
  assert.equal(m.asked[0], 'https://meta.example/meta/movie/tt77.json');
  assert.equal(m.ctx()[2].action, 'MetaItemMarkAsWatched');
  assert.equal(m.ctx()[2].args.meta_item.id, 'tt77');
  assert.equal(m.ctx()[2].args.is_watched, true);
  // (an entry Stremio keeps hidden, as one marked from outside the library is: its own action, so Undo reaches it)
  assert.deepEqual(plain(await m.p.watched({ id: 'tt5', type: 'movie' }, false, 'a', true)), { direct: true });
  assert.deepEqual(m.ctx()[3], { action: 'LibraryItemMarkAsWatched', args: { id: 'tt5', is_watched: false } });
  // (not in the library and marked not watched: nothing to do, and nothing sent)
  assert.deepEqual(plain(await m.p.watched({ id: 'tt88', type: 'movie' }, false, 'a')), { direct: true });
  assert.equal(m.ctx().length, 4);
  // (dx.bi's own viewers share one Stremio library: the title's page, as before)
  const shared = marking({ library, perViewer: true });
  assert.deepEqual(plain(await shared.p.watched({ id: 'tt42', type: 'movie' }, true, 'a')), { direct: false });
  assert.equal(shared.ctx().length, 0);
});

test("A hold menu's mark: never another profile's, nor another title the addon answered with (REV 49 review)", { skip }, async () => {
  // (switched to another profile while the addon was asked: nothing sent)
  const m = marking();
  m.waitMeta(async () => { m.viewer('b'); });
  assert.deepEqual(plain(await m.p.watched({ id: 'tt77', type: 'movie' }, true, 'a')), { direct: false });
  assert.equal(m.ctx().length, 0);
  // (the addon answered with another title, or the same id as a series: nothing sent, the title's page)
  for (const meta of [{ id: 'tt99', type: 'movie', name: 'Other' }, { id: 'tt77', type: 'series', name: 'Seventy-seven' }]) {
    const w = marking({ meta });
    assert.deepEqual(plain(await w.p.watched({ id: 'tt77', type: 'movie' }, true, 'a')), { direct: false });
    assert.equal(w.ctx().length, 0);
  }
  // (no addon has its details: the title's page)
  const none = plugin({ library: [], addons: [], extra: { veraStremio: { on: () => true }, log: () => {} } });
  assert.deepEqual(plain(await none.p.watched({ id: 'tt99', type: 'movie' }, true, 'a')), { direct: false });
});

test("Slow metadata addons share the mark's deadline and a late answer sends nothing", { skip }, async () => {
  const addons = ['first', 'second', 'third'].map((name) => ({
    transportUrl: `https://${name}.example/manifest.json`,
    manifest: { resources: ['meta'], types: ['movie'] },
  }));
  for (const lateAnswer of [false, true]) {
    let now = 0;
    const timeouts = [], asked = [];
    const { p, calls } = plugin({ addons, extra: {
      veraStremio: { on: () => true },
      Date: { now: () => now },
      AbortSignal: { timeout: (ms) => { timeouts.push(ms); return ms; } },
      fetch: async (url, { signal }) => {
        asked.push(new URL(url).hostname);
        now += signal;
        if (asked.length === 1 || !lateAnswer) throw new Error('addon timed out');
        // (an answer delivered at the deadline still can't mark the title)
        return { ok: true, json: async () => ({ meta: { id: 'tt77', type: 'movie' } }) };
      },
    } });
    assert.deepEqual(plain(await p.watched({ id: 'tt77', type: 'movie' }, true, 'a')), { direct: false });
    assert.deepEqual(asked, ['first.example', 'second.example']);
    assert.deepEqual(timeouts, [8000, 4000]);
    assert.deepEqual(calls, []);
  }
});

test("mark watched tries the next addon when the first answers for another title", { skip }, async () => {
  const addons = ['first', 'second'].map((name) => ({
    transportUrl: `https://${name}.example/manifest.json`,
    manifest: { resources: ['meta'], types: ['movie'] },
  }));
  const asked = [];
  const { p, calls } = plugin({ addons, extra: {
    veraStremio: { on: () => true },
    fetch: async (url) => {
      asked.push(new URL(url).hostname);
      return { ok: true, json: async () => ({ meta: { id: asked.length === 1 ? 'tt99' : 'tt77', type: 'movie' } }) };
    },
  } });
  assert.deepEqual(plain(await p.watched({ id: 'tt77', type: 'movie' }, true, 'a')), { direct: true });
  assert.deepEqual(asked, ['first.example', 'second.example']);
  assert.equal(calls[0].args.args.meta_item.id, 'tt77');
});

test("An Undo that arrives after switching viewers sends nothing (REV 49 review 3)", { skip }, async () => {
  const item = { id: 'tt42', type: 'movie' };
  const m = marking({ library: [{ _id: item.id, type: item.type, state: {} }] });
  assert.deepEqual(plain(await m.p.watched(item, true, 'a')), { direct: true });
  m.viewer('b');
  assert.deepEqual(plain(await m.p.watched(item, false, 'a', true)), { direct: false });
  assert.deepEqual(plain(await m.p.watched(item, false)), { direct: false });
  assert.deepEqual(m.ctx(), [{ action: 'LibraryItemMarkAsWatched', args: { id: item.id, is_watched: true } }]);
});

test("A hold menu's mark that Stremio's core refuses isn't said to be done (REV 49 review)", { skip }, async () => {
  const m = marking({ library: [{ _id: 'tt42', type: 'movie', state: {} }] });
  m.setDispatch(async () => { throw new Error('refused'); });
  assert.deepEqual(plain(await m.p.watched({ id: 'tt42', type: 'movie' }, true, 'a')), { direct: false });
});

test("watched is Stremio's count: the player's flag left after a \"not watched\" isn't watched (REV 49)", { skip }, async () => {
  const m = marking({ library: [
    { _id: 'tt1', type: 'movie', state: { flaggedWatched: 1, timesWatched: 1 } },
    { _id: 'tt2', type: 'movie', state: { flaggedWatched: 1, timesWatched: 0, duration: 6000000, timeWatched: 9000000 } },
  ] });
  const flags = await m.p.libraryFlags();
  assert.equal(flags.get('tt1').watched, true);
  // (as in Stremio's own apps: a rewatch doesn't count it again; no device-side count, which another device's "not
  // watched" couldn't undo: the review's finding)
  assert.equal(flags.get('tt2').watched, false);
  assert.equal(m.store.size, 0, 'nothing kept on the device');
});

test("A hold menu's mark: never on the profile Stremio has switched to, nor on another type's entry (REV 49 review 2)", { skip }, async () => {
  // (Stremio's own selected profile, read just before sending: switched to B while A's details were asked)
  let selected = 'p1', viewer = 'a', onRead = () => {};
  const dispatched = [];
  const core = () => ({
    getState: async () => {
      onRead();
      return { profile: { addons: [{ transportUrl: 'https://meta.example/manifest.json', manifest: { resources: [{ name: 'meta', types: ['movie'], idPrefixes: ['tt'] }], types: ['movie'] } }] }, userProfiles: [{ _id: 'p1', selected: selected === 'p1' }, { _id: 'p2', selected: selected === 'p2' }] };
    },
    dispatch: async (a) => { dispatched.push(a); },
  });
  const fetch = async () => { selected = 'p2'; return { ok: true, json: async () => ({ meta: { id: 'tt77', type: 'movie', name: 'Seventy-seven' } }) }; };
  const viewers = { key: (k) => viewer + ':' + k, current: () => ({ id: viewer, stremioId: 'p1' }) };
  const h = plugin({ library: [], extra: { veraStremio: { on: () => true }, core, fetch, viewers, log: () => {} } });
  assert.deepEqual(plain(await h.p.watched({ id: 'tt77', type: 'movie' }, true, 'a')), { direct: false });
  assert.equal(dispatched.length, 0, "nothing sent to B's library");
  // (still on A: sent)
  selected = 'p1';
  const ok = plugin({ library: [{ _id: 'tt42', type: 'movie', state: {} }], extra: { veraStremio: { on: () => true }, core, viewers, log: () => {} } });
  assert.deepEqual(plain(await ok.p.watched({ id: 'tt42', type: 'movie' }, true, 'a')), { direct: true });
  assert.equal(dispatched.length, 1);
  // (Vera's viewer changes while Stremio's selection is being read)
  onRead = () => { viewer = 'b'; };
  assert.deepEqual(plain(await ok.p.watched({ id: 'tt42', type: 'movie' }, false, 'a', true)), { direct: false });
  assert.equal(dispatched.length, 1);
  // (an entry of another type under the same id: not this title's, the title's page)
  const other = marking({ library: [{ _id: 'tt42', type: 'series', state: {} }] });
  assert.deepEqual(plain(await other.p.watched({ id: 'tt42', type: 'movie' }, true, 'a')), { direct: false });
  assert.equal(other.ctx().length, 0);
});

test("A hold menu's Undo right after marking a title from outside the library waits for its entry (REV 49 review 2)", { skip }, async () => {
  const library = [];
  const m = marking({ library });
  // (the entry Stremio adds is saved a moment after the mark)
  setTimeout(() => library.push({ _id: 'tt77', type: 'movie', removed: true, temp: true, state: { timesWatched: 1 } }), 600);
  assert.deepEqual(plain(await m.p.watched({ id: 'tt77', type: 'movie' }, false, 'a', true)), { direct: true });
  assert.deepEqual(m.ctx(), [{ action: 'LibraryItemMarkAsWatched', args: { id: 'tt77', is_watched: false } }]);
});

test("Undo reports failure when the entry arrives after the 2 s wait (REV 49 review 3)", { skip }, async () => {
  const library = [];
  const item = { id: 'tt77', type: 'movie' };
  let waited = 0;
  const m = marking({ library, wait: (resume, ms) => { waited += ms; resume(); } });
  assert.deepEqual(plain(await m.p.watched(item, true, 'a')), { direct: true });
  assert.deepEqual(plain(await m.p.watched(item, false, 'a', true)), { direct: false });
  assert.equal(waited, 2000);
  assert.deepEqual(m.ctx().map((c) => c.action), ['MetaItemMarkAsWatched']);
  library.push({ _id: item.id, type: item.type, removed: true, state: { timesWatched: 1 } });
  assert.deepEqual(plain(await m.p.watched(item, false, 'a', true)), { direct: true });
  assert.deepEqual(m.ctx()[1], { action: 'LibraryItemMarkAsWatched', args: { id: item.id, is_watched: false } });
});

test('Missing, removed, temporary and other-viewer library items cannot be directly marked', { skip }, async () => {
  const {p,calls}=plugin({library:[{_id:'tt1',removed:true},{_id:'tt2',temp:true},{_id:'tt3'}],mine:id=>id!=='tt3'});
  for (const id of ['tt1','tt2','tt3','tt4']) assert.equal((await p.watched({id},true,'a')).direct,false);
  assert.equal(calls.length,0);
});

test("Library's own list: after Stremio's ProfileSwitched an empty library is loading until Stremio has pulled it (a minute at most)", { skip }, async () => {
  const saved = { library_recent: JSON.stringify({ uid: 'new', items: {} }) };
  const synced = [];
  const veraStremio = { on: () => true, dispatch: (action, args) => { synced.push(args.action); return true; } };
  let now = 1_000_000;
  const FakeDate = class extends Date { static now() { return now; } };
  const extra = { localStorage: { getItem: (k) => saved[k] ?? null }, viewers: { key: (k) => 'a:' + k, current: () => ({ id: 'a', stremioId: 'new' }) }, veraStremio, Date: FakeDate };
  const { p } = plugin({ library: [], extra });
  p.libraryHeard({ event: 'ProfileSwitched', args: { uid: 'new' } });
  // (on its way: loading, and Stremio isn't asked for a sync of its own over the one under way)
  now += 25_000;
  assert.equal(plain(await p.library('', true)).loading, true);
  assert.deepEqual(synced, []);
  // (another profile's word changes nothing for this one)
  p.libraryHeard({ event: 'LibrarySyncWithAPIPlanned', args: { uid: 'other', plan: [[], []] } });
  assert.equal(p.libraryOnItsWay(), true);
  // (Stremio planned a sync with nothing to pull: the library is really empty, and it has just been synced, so
  // Stremio isn't asked for another one)
  p.libraryHeard({ event: 'LibrarySyncWithAPIPlanned', args: { uid: 'new', plan: [[], []] } });
  assert.equal(p.libraryOnItsWay(), false);
  assert.equal(plain(await p.library('', true)).loading, undefined);
  assert.deepEqual(synced, []);
  // (titles saved for this profile end the wait; a pull names no profile, so it alone doesn't)
  p.libraryHeard({ event: 'ProfileSwitched', args: { uid: 'new' } });
  p.libraryHeard({ event: 'LibraryItemsPulledFromAPI', args: { ids: ['tt1'] } });
  assert.equal(p.libraryOnItsWay(), true);
  p.libraryHeard({ event: 'LibraryItemsPushedToStorage', args: { ids: [] } });
  assert.equal(p.libraryOnItsWay(), true, 'the empty library saved at the switch is not its titles');
  saved.library_recent = JSON.stringify({ uid: 'old', items: { tt9: {} } });
  p.libraryHeard({ event: 'LibraryItemsPushedToStorage', args: { ids: ['tt9'] } });
  assert.equal(p.libraryOnItsWay(), true, "the last profile's late titles don't end this one's wait");
  // (REV 48: nor do they when this profile's empty library is the one saved: it doesn't hold them)
  saved.library_recent = JSON.stringify({ uid: 'new', items: {} });
  p.libraryHeard({ event: 'LibraryItemsPushedToStorage', args: { ids: ['tt9'] } });
  assert.equal(p.libraryOnItsWay(), true, "this profile's empty library doesn't hold the last one's late titles");
  saved.library_recent = JSON.stringify({ uid: 'new', items: { tt1: {} } });
  p.libraryHeard({ event: 'LibraryItemsPushedToStorage', args: { ids: ['tt1'] } });
  assert.equal(p.libraryOnItsWay(), false);
  // (a failed sync for this profile ends it; one for another profile doesn't)
  saved.library_recent = JSON.stringify({ uid: 'new', items: {} });
  p.libraryHeard({ event: 'ProfileSwitched', args: { uid: 'new' } });
  p.libraryHeard({ event: 'Error', args: { error: { message: 'offline' }, source: { event: 'LibrarySyncWithAPIPlanned', args: { uid: 'other' } } } });
  assert.equal(p.libraryOnItsWay(), true);
  p.libraryHeard({ event: 'Error', args: { error: { message: 'offline' }, source: { event: 'LibrarySyncWithAPIPlanned', args: { uid: 'new' } } } });
  assert.equal(p.libraryOnItsWay(), false);
  // (and a minute is the most it waits)
  p.libraryHeard({ event: 'ProfileSwitched', args: { uid: 'new' } });
  now += 61_000;
  assert.equal(p.libraryOnItsWay(), false);
});

test('People shortcuts require whole words, popularity, unique names and a two-person limit', { skip }, async () => {
  const {p} = plugin({people:[
    {id:1,name:'Dark',popularity:0.1},
    {id:2,name:'Darko Jones',popularity:50},
    {id:3,name:'Dark Smith',popularity:3,profile_path:'/smith.jpg'},
    {id:4,name:'DARK Smith',popularity:10},
    {id:5,name:'Jane Dark',popularity:9},
    {id:6,name:'Another Dark',popularity:8},
  ]});
  const r = await p.shortcuts('dark');
  assert.deepEqual(Array.from(r.people, p => p.id), [3,5]);
  assert.equal(r.people[0].photo, 'https://image.tmdb.org/t/p/w185/smith.jpg');
  assert.equal(r.people[1].photo, null);
  assert.equal((await p.shortcuts('ark')).people.length,0);
  assert.equal((await p.shortcuts('!!!')).people.length,0);
});

test('Phone engine preserves Cinemeta IMDb ratings through the actual title preview mapper', { skip: skip || (noAndroid && 'no Android patch in this build: checked in the Android job') }, () => {
  const cinemeta = enginePreview({ id: 'tt1', type: 'movie', name: 'Dark', imdbRating: '8.7' });
  assert.equal(cinemeta.imdb, '8.7');
  assert.equal(enginePreview({ links: [{ category: 'imdb', name: '7.2' }] }).imdb, '7.2');
  assert.equal(enginePreview({}).imdb, null);
});

const plain = v => JSON.parse(JSON.stringify(v));
function posterPlugin({ key = 'test-only', find = () => ({ tv_results: [] }), meta = () => null, addons, wait = null, keep = async (list) => list }) {
  const calls = [];
  const ctx = {
    URL, AbortSignal, setTimeout, clearTimeout, settings: { tmdbKey: key }, log: () => {},
    store: { get: (k, d) => d, set: () => {} }, viewers: { key: k => k, current: () => ({ id: 'a' }) }, api: { phone: { veraKeep: (list, type) => keep(list, type) } },
    metadataSource: { url: (a, res, type, id) => a.transportUrl.replace('manifest.json', `${res}/${type}/${id}.json`) },
    core: () => ({ getState: async () => ({ profile: { addons } }) }),
    fetch: async url => {
      const u = new URL(url); calls.push(u.hostname + u.pathname);
      if (wait) await wait(u);
      if (u.hostname === 'api.themoviedb.org') { const v = find(u); if (v instanceof Error) return { ok: false, status: 500 }; return { ok: true, json: async () => v }; }
      const v = meta(u); if (v instanceof Error) throw v;
      return { ok: true, json: async () => v };
    },
  };
  const a = source.indexOf('  const veraWatch = {'), b = source.indexOf('\n  const api = {', a);
  const { p, reco } = runWithApiKeys(source.slice(a, b) + '\n({ p: veraSearch, reco: { recs: veraRecs, moreLike: veraMoreLike, tags: veraTags } })', ctx);
  return { p, reco, calls };
}
const aio = { transportUrl: 'https://aio.example/manifest.json', manifest: { id: 'aio', types: ['movie', 'series'], idPrefixes: ['tt'], resources: ['meta'] } };
const cinemeta = { transportUrl: 'https://cinemeta.example/manifest.json', manifest: { id: 'com.linvo.cinemeta', types: ['series'], resources: ['meta'] } };

test('A search result missing its metahub poster gets TMDB\'s, one lookup per title for films and series alike', { skip }, async () => {
  const { p, calls } = posterPlugin({ addons: [aio], find: () => ({ movie_results: [{ poster_path: '/m.jpg' }], tv_results: [{ poster_path: '/tv.jpg' }] }) });
  assert.deepEqual(plain(await p.poster('series', 'tt30769035')), { poster: 'https://image.tmdb.org/t/p/w342/tv.jpg' });
  assert.deepEqual(plain(await p.poster('series', 'tt30769035')), { poster: 'https://image.tmdb.org/t/p/w342/tv.jpg' });
  assert.deepEqual(plain(await p.poster('movie', 'tt30769035')), { poster: 'https://image.tmdb.org/t/p/w342/m.jpg' });
  assert.equal(calls.filter(c => c.includes('/find/tt30769035')).length, 1);
  assert.equal(calls.some(c => c.startsWith('aio.example')), false);
  assert.deepEqual(plain(await p.poster('series', 'kitsu:1')), { poster: null });
});

test('Without TMDB the poster comes from another addon, never Cinemeta, metahub or a placeholder; failures are asked again', { skip }, async () => {
  let down = true;
  const { p, calls } = posterPlugin({
    key: '', addons: [cinemeta, aio],
    meta: u => down ? new Error('offline') : u.pathname.includes('tt2') ? { meta: { poster: 'https://images.metahub.space/poster/small/tt2/img' } } : u.pathname.includes('tt3') ? { meta: { poster: 'https://aiometadata.example/missing_poster.png' } } : { meta: { poster: 'https://aio.example/p.jpg' } },
  });
  assert.deepEqual(plain(await p.poster('series', 'tt1')), { poster: null, retry: true });
  down = false;
  assert.deepEqual(plain(await p.poster('series', 'tt1')), { poster: 'https://aio.example/p.jpg' });
  assert.deepEqual(plain(await p.poster('series', 'tt2')), { poster: null });
  assert.deepEqual(plain(await p.poster('series', 'tt3')), { poster: null }); // an addon's placeholder picture
  assert.equal(calls.some(c => c.startsWith('cinemeta.example')), false);
  assert.equal(calls.filter(c => c === 'aio.example/meta/series/tt1.json').length, 2);
});

test('A TMDB failure falls through to the addons', { skip }, async () => {
  const { p } = posterPlugin({ addons: [aio], find: () => new Error('down'), meta: () => ({ meta: { poster: 'https://aio.example/x.jpg' } }) });
  assert.deepEqual(plain(await p.poster('movie', 'tt5')), { poster: 'https://aio.example/x.jpg' });
});

const tmdbAnswers = u => {
  if (u.pathname.endsWith('/genre/movie/list')) return { genres: [{ id: 28, name: 'Action' }, { id: 16, name: 'Animation' }, { id: 18, name: 'Drama' }] };
  if (u.pathname.endsWith('/genre/tv/list')) return { genres: [{ id: 10759, name: 'Action & Adventure' }, { id: 16, name: 'Animation' }] };
  const id = u.pathname.split('/').pop();
  if (id === 'tt1') return { movie_results: [{ genre_ids: [28, 18], vote_average: 7.46, vote_count: 900, popularity: 42.5, original_language: 'en' }] };
  if (id === 'tt2') return { tv_results: [{ genre_ids: [10759, 16], vote_average: 8.7, vote_count: 3000, original_language: 'ja' }] };
  if (id === 'tt3') return { movie_results: [{ genre_ids: [18], vote_average: 9.9, vote_count: 3, original_language: 'en' }] };
  if (id === 'tt5') return new Error('down');
  return { movie_results: [], tv_results: [] };
};

test('Typed-search details: genres (series\' combined ones split), rating from enough votes, anime, null when not on TMDB', { skip }, async () => {
  const { p } = posterPlugin({ addons: [], find: tmdbAnswers });
  const r = plain(await p.enrich([{ type: 'movie', id: 'tt1' }, { type: 'series', id: 'tt2' }, { type: 'movie', id: 'tt3' }, { type: 'movie', id: 'tt4' }, { type: 'movie', id: 'tt5' }, { type: 'series', id: 'kitsu:9' }], 'a'));
  assert.equal(r.tmdb, true);
  assert.deepEqual(r.details.tt1, { genres: ['Action', 'Drama'], rating: 7.5, anime: false, votes: 900, popularity: 42.5 });
  assert.deepEqual(r.details.tt2, { genres: ['Action', 'Adventure', 'Animation'], rating: 8.7, anime: true, votes: 3000, popularity: 0 });
  assert.equal(r.details.tt3.rating, null);
  assert.equal(r.details.tt4, null);
  assert.equal('tt5' in r.details, false);
  assert.equal('kitsu:9' in r.details, false);
  assert.equal(r.failed, 1);
});

test('Typed-search details: none without a TMDB key; a cancelled request stops asking', { skip }, async () => {
  const off = posterPlugin({ key: '', addons: [], find: tmdbAnswers });
  assert.deepEqual(plain(await off.p.enrich([{ type: 'movie', id: 'tt1' }], 'a')), { tmdb: false, details: {}, failed: 0, late: 0 });
  assert.equal(off.calls.length, 0);
  const { p, calls } = posterPlugin({ addons: [], find: tmdbAnswers });
  const many = Array.from({ length: 30 }, (_, i) => ({ type: 'movie', id: 'tt' + (100 + i) }));
  const run = p.enrich(many, 'b');
  p.cancel('b'); // (the search was replaced before any lookup started)
  const r = plain(await run);
  assert.equal(r.superseded, true);
  assert.equal(calls.filter(c => c.includes('/find/')).length, 0);
  // a newer request takes over from an older one
  const older = p.enrich(many, 'c'), newer = p.enrich([{ type: 'movie', id: 'tt1' }], 'd');
  assert.equal(plain(await older).superseded, true);
  assert.equal(plain(await newer).details.tt1.rating, 7.5);
});

test('Typed-search marks are this viewer\'s watched and My List flags', { skip }, async () => {
  const { p } = plugin({ library: [{ _id: 'tt1', watched: true }, { _id: 'tt2', removed: true }] });
  const r = plain(await p.marks(['tt1', 'tt2', 'tt3']));
  assert.deepEqual(r.marks, { tt1: { watched: true, inList: true }, tt2: { watched: false, inList: false }, tt3: { watched: false, inList: false } });
});

test('A poster that fails to load is passed over: the next source answers (TMDB, then each addon), then nothing', { skip }, async () => {
  const other = { transportUrl: 'https://other.example/manifest.json', manifest: { id: 'other', types: ['series'], idPrefixes: ['tt'], resources: ['meta'] } };
  const { p, calls } = posterPlugin({
    addons: [aio, other],
    find: () => ({ tv_results: [{ poster_path: '/tv.jpg' }] }),
    meta: u => ({ meta: { poster: u.hostname === 'aio.example' ? 'https://aio.example/p.jpg' : 'https://other.example/p.jpg' } }),
  });
  const tmdb = 'https://image.tmdb.org/t/p/w342/tv.jpg';
  assert.deepEqual(plain(await p.poster('series', 'tt7')), { poster: tmdb });
  assert.equal(calls.some(c => c.startsWith('aio.example')), false); // (only asked when TMDB's fails)
  assert.deepEqual(plain(await p.poster('series', 'tt7', [tmdb])), { poster: 'https://aio.example/p.jpg' });
  assert.deepEqual(plain(await p.poster('series', 'tt7', [tmdb, 'https://aio.example/p.jpg'])), { poster: 'https://other.example/p.jpg' });
  assert.deepEqual(plain(await p.poster('series', 'tt7', [tmdb, 'https://aio.example/p.jpg', 'https://other.example/p.jpg'])), { poster: null });
  // each source was asked once, and the grid's and the Top result's asks at once share them
  const [x, y] = await Promise.all([p.poster('series', 'tt8', []), p.poster('series', 'tt8', [])]);
  assert.deepEqual([plain(x), plain(y)], [{ poster: tmdb }, { poster: tmdb }]);
  assert.equal(calls.filter(c => c === 'aio.example/meta/series/tt7.json').length, 1);
  assert.equal(calls.filter(c => c.includes('/find/tt8')).length, 1);
});

test('Typed-search details answer by the deadline with what is in; the rest counts as late', { skip }, async () => {
  const slow = new Set(['tt3', 'tt4']);
  const { p } = posterPlugin({ addons: [], find: tmdbAnswers, wait: u => slow.has(u.pathname.split('/').pop()) ? new Promise(r => setTimeout(r, 300)) : null });
  p.ENRICH_DEADLINE = 100;
  const started = Date.now();
  const r = plain(await p.enrich([{ type: 'movie', id: 'tt1' }, { type: 'movie', id: 'tt3' }, { type: 'movie', id: 'tt4' }, { type: 'series', id: 'tt2' }], 'e'));
  assert.ok(Date.now() - started < 250, 'answered at the deadline, not after the slow lookups');
  assert.equal(r.details.tt1.rating, 7.5);
  assert.equal(r.details.tt2.anime, true);
  assert.equal('tt3' in r.details || 'tt4' in r.details, false);
  assert.equal(r.late, 2);
  assert.equal(r.failed, 0);
});

test('Posters: one call stays inside the bridge (more: ask again), and a source that was down is asked again even after a picture failed', { skip }, async () => {
  const third = { transportUrl: 'https://third.example/manifest.json', manifest: { id: 'third', types: ['series'], idPrefixes: ['tt'], resources: ['meta'] } };
  let down = true;
  const { p, calls } = posterPlugin({
    addons: [aio, third],
    find: () => ({ tv_results: [{ poster_path: '/tv.jpg' }] }),
    wait: u => u.hostname === 'aio.example' ? new Promise(r => setTimeout(r, 60)) : null,
    meta: u => u.hostname === 'aio.example' ? (down ? new Error('down') : { meta: { poster: 'https://aio.example/p.jpg' } }) : { meta: { poster: 'https://third.example/p.jpg' } },
  });
  p.POSTER_BUDGET = 30;
  const tmdb = 'https://image.tmdb.org/t/p/w342/tv.jpg';
  assert.deepEqual(plain(await p.poster('series', 'tt9')), { poster: tmdb });
  // TMDB's picture didn't load; aio is slow and down: past the budget the call answers "more"
  assert.deepEqual(plain(await p.poster('series', 'tt9', [tmdb])), { poster: null, more: true });
  assert.deepEqual(plain(await p.poster('series', 'tt9', [tmdb])), { poster: 'https://third.example/p.jpg' });
  // third's picture fails too; aio was down: nothing now, but not final
  assert.deepEqual(plain(await p.poster('series', 'tt9', [tmdb, 'https://third.example/p.jpg'])), { poster: null, retry: true });
  down = false;
  p.POSTER_BUDGET = 6000;
  assert.deepEqual(plain(await p.poster('series', 'tt9', [tmdb, 'https://third.example/p.jpg'])), { poster: 'https://aio.example/p.jpg' });
  assert.equal(calls.filter(c => c === 'aio.example/meta/series/tt9.json').length, 2);
});

test('Typed-search details: an ask after a deadline waits for the late lookups (three at once in all)', { skip }, async () => {
  let active = 0, peak = 0;
  const { p } = posterPlugin({ addons: [], find: tmdbAnswers, wait: async u => {
    if (!u.pathname.includes('/find/')) return;
    active++; peak = Math.max(peak, active);
    await new Promise(r => setTimeout(r, 40));
    active--;
  } });
  p.ENRICH_DEADLINE = 10;
  const first = plain(await p.enrich(Array.from({ length: 6 }, (_, i) => ({ type: 'movie', id: 'tt' + (200 + i) })), 'f'));
  assert.ok(first.late > 0);
  p.ENRICH_DEADLINE = 2000;
  const second = plain(await p.enrich(Array.from({ length: 6 }, (_, i) => ({ type: 'movie', id: 'tt' + (300 + i) })), 'f'));
  assert.equal(second.late, 0);
  assert.ok(peak <= 3, 'peak ' + peak);
});

// The title page's More Like This and Trailers & More (veraSearch.more): TMDB answers by path
const moreAnswers = ({ recommendations = [], similar = [], details = {}, collection = null, credits = null, words = {}, external = (n) => ({ imdb_id: 'tt' + (900 + n) }), videos = [] } = {}) => (u) => {
  const p = u.pathname;
  if (p === '/3/find/tt1') return { movie_results: [{ id: 10 }], tv_results: [{ id: 20 }] };
  if (p === '/3/find/tt2') return { movie_results: [], tv_results: [] };
  if (/^\/3\/(movie|tv)\/(10|20)$/.test(p)) return { genres: [{ id: 878 }], keywords: { keywords: [], results: [] }, credits: { crew: [] }, recommendations: { results: recommendations }, similar: { results: similar }, ...details };
  if (p === '/3/collection/5') return collection || new Error('no collection');
  if (/^\/3\/person\/7\/(movie|tv)_credits$/.test(p)) return credits || { crew: [] };
  if (p.startsWith('/3/discover/')) { const k = u.searchParams.get('with_keywords') || (u.searchParams.get('with_companies') && 'c:' + u.searchParams.get('with_companies')) || (u.searchParams.get('with_networks') && 'n:' + u.searchParams.get('with_networks')); return words[k] || { results: [], total_results: 0 }; }
  const m = p.match(/^\/3\/(movie|tv)\/(\d+)\/external_ids$/);
  if (m) return external(Number(m[2]) - 100);
  if (/\/videos$/.test(p)) return { results: videos };
  return new Error('unexpected ' + p);
};
const film = (i, o = {}) => ({ id: 100 + i, title: 'Film ' + i, release_date: '2010-01-01', poster_path: '/p' + i + '.jpg', vote_count: 1000, vote_average: 7, genre_ids: [878], ...o });
const recs = (n) => Array.from({ length: n }, (_, i) => film(i));
const ids = async (p, type = 'movie', id = 'tt1') => plain(await p.more(type, id)).like.map((x) => x.id);

test('More Like This: up to 20; posterless, adult, unreleased, IMDb-less, off-genre and little-known titles left out; kept', { skip }, async () => {
  const list = [film(0), film(1, { poster_path: null }), film(2, { adult: true }), film(3, { release_date: '2999-01-01' }), film(4, { genre_ids: [18] }), film(5, { vote_count: 10 }), ...Array.from({ length: 25 }, (_, i) => film(6 + i))];
  const { p, calls } = posterPlugin({ addons: [], find: moreAnswers({ recommendations: list, external: (n) => ({ imdb_id: n === 6 ? null : 'tt' + (900 + n) }) }) });
  const shown = await ids(p);
  assert.equal(shown.length, 20);
  for (const out of ['tt901', 'tt902', 'tt903', 'tt904', 'tt905', 'tt906']) assert.ok(!shown.includes(out), out + ' left out');
  assert.deepEqual(shown.slice(0, 3), ['tt900', 'tt907', 'tt908'], "TMDB's order among equals");
  const r = plain(await p.more('movie', 'tt1'));
  assert.deepEqual(r.like[0], { id: 'tt900', type: 'movie', name: 'Film 0', year: '2010', poster: 'https://image.tmdb.org/t/p/w342/p0.jpg' });
  assert.equal(calls.filter((c) => c === 'api.themoviedb.org/3/movie/10').length, 1, 'kept: asked once');
});

test('More Like This: MORE_KEPT buffer (30) still fills 20 items when viewer rules filter out earlier picks', { skip }, async () => {
  const blocked = new Set(['tt900', 'tt901', 'tt902', 'tt903', 'tt904']);
  const { p } = posterPlugin({
    addons: [],
    find: moreAnswers({ recommendations: recs(35) }),
    keep: async (list) => list.filter((x) => !blocked.has(x.id)),
  });
  const shown = await ids(p);
  assert.equal(shown.length, 20);
  assert.equal(shown[0], 'tt905');
  assert.equal(shown[19], 'tt924');
});

test("More Like This: movie collection moves to its own chronological shelf above More Like This and is excluded from More Like This", { skip }, async () => {
  const { p } = posterPlugin({ addons: [], find: moreAnswers({
    recommendations: [film(10), film(0), film(1), film(2), film(3)],
    details: { belongs_to_collection: { id: 5, name: 'Dune Collection' }, credits: { crew: [{ job: 'Writer', id: 8 }, { job: 'Director', id: 7 }] }, keywords: { keywords: [{ id: 1 }, { id: 2 }, { id: 3 }] } },
    collection: {
      name: 'Dune Collection',
      parts: [
        film(12, { title: 'Dune: Part Three', release_date: '2099-12-18' }),
        { ...film(11, { title: 'Dune', release_date: '2021-09-15' }), id: 10 },
        film(10, { title: 'Dune: Part Two', release_date: '2024-02-27' }),
      ],
    },
    credits: { crew: [film(20, { job: 'Director' }), film(21, { job: 'Producer' })] },
    words: { 1: { results: [film(30)], total_results: 30 }, 2: { results: [film(31)], total_results: 5000 }, 3: { results: [film(30)], total_results: 40 } },
  }) });
  const r = plain(await p.more('movie', 'tt1'));
  assert.equal(r.collection.name, 'Dune Collection');
  assert.deepEqual(r.collection.items.map((x) => [x.id, x.current, x.upcoming]), [
    ['tt1', true, false],
    ['tt910', false, false],
    ['tt912', false, true],
  ], 'chronological order with current and upcoming flags');
  const shown = r.like.map((x) => x.id);
  assert.ok(!shown.includes('tt1'), 'current title excluded from More Like This');
  assert.ok(!shown.includes('tt910'), 'collection sequel excluded from More Like This even when in recommendations');
  assert.ok(!shown.includes('tt912'), 'upcoming collection part excluded from More Like This');
  assert.deepEqual(shown.slice(0, 3), ['tt920', 'tt930', 'tt900'], 'director, two rare keywords in common, then TMDB');
  assert.ok(!shown.includes('tt921'), 'a film they only produced is not theirs');
  assert.ok(!shown.includes('tt931'), 'a keyword thousands of titles share says nothing');
});

test('Collection: TVDB official franchise list works for shows (mixed series + movie), skips editorial lists, and excludes collection items from More Like This', { skip }, async () => {
  const show = (i, o = {}) => ({ ...film(i, o), title: undefined, name: 'Show ' + i, release_date: undefined, first_air_date: '2012-01-01' });
  const tvdbRoutes = {
    'POST /v4/login': { data: { token: 'jwt-ok' } },
    'GET /v4/search/remoteid/tt1': { data: [{ series: { id: 81189 } }] },
    'GET /v4/series/81189/extended?short=true': {
      data: {
        id: 81189,
        name: 'Breaking Bad',
        firstAired: '2008-01-20',
        image: '/banners/bb.jpg',
        lists: [
          { id: 1, name: 'Emmy Award Winners', isOfficial: true },
          { id: 2, name: 'Breaking Bad Universe', isOfficial: true },
          { id: 3, name: 'Fan Favorites', isOfficial: false },
        ],
      },
    },
    'GET /v4/lists/2/extended': {
      data: {
        id: 2,
        name: 'Breaking Bad',
        entities: [
          { order: 2, seriesId: 273181 },
          { order: 1, seriesId: 81189 },
          { order: 3, movieId: 9001 },
        ],
      },
    },
    'GET /v4/series/273181/extended?short=true': {
      data: { id: 273181, name: 'Better Call Saul', firstAired: '2015-02-08', image: 'https://artworks.thetvdb.com/bcs.jpg', remoteIds: [{ type: 2, id: 'tt901' }] },
    },
    'GET /v4/movies/9001/extended?short=true': {
      data: { id: 9001, name: 'El Camino', first_release: { date: '2019-10-11' }, image: '/banners/elc.jpg', remoteIds: [{ sourceName: 'IMDB', id: 'tt902' }] },
    },
  };
  const { p, reco } = posterPlugin({
    addons: [],
    find: moreAnswers({
      similar: [show(1, { name: 'Better Call Saul' }), show(3, { name: 'Ozark' })],
      details: { name: 'Breaking Bad', first_air_date: '2008-01-20', poster_path: '/bb.jpg' },
    }),
  });
  reco.tags.tvdbKey = () => 'tvdb-test-key';
  reco.tags.tvdbFetch = async (url, init) => {
    const u = new URL(url);
    const key = `${(init && init.method) || 'GET'} ${u.pathname}${u.search}`;
    const body = tvdbRoutes[key];
    return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => ({}) };
  };
  const r = plain(await p.more('series', 'tt1'));
  assert.equal(r.collection.name, 'Breaking Bad');
  assert.deepEqual(r.collection.items.map((x) => [x.type, x.id, x.current]), [
    ['series', 'tt1', true],
    ['series', 'tt901', false],
    ['movie', 'tt902', false],
  ]);
  assert.equal(r.collection.items[2].poster, 'https://artworks.thetvdb.com/banners/elc.jpg');
  assert.deepEqual(r.like.map((x) => x.id), ['tt903'], 'Better Call Saul (tt901) is in Collection so excluded from More Like This');
});

test('Collection: viewer/kids filter drops collection when fewer than 2 items remain', { skip }, async () => {
  const { p } = posterPlugin({
    addons: [],
    find: moreAnswers({
      recommendations: [film(0)],
      details: { belongs_to_collection: { id: 5, name: 'Duo Collection' } },
      collection: {
        name: 'Duo Collection',
        parts: [
          { ...film(11, { title: 'Part 1', release_date: '2020-01-01' }), id: 10 },
          film(10, { title: 'Part 2', release_date: '2022-01-01' }),
        ],
      },
    }),
    keep: async (list) => list.filter((x) => x.id !== 'tt910'),
  });
  const r = plain(await p.more('movie', 'tt1'));
  assert.equal(r.collection, undefined, '1 remaining item after kids/hidden filter drops the collection shelf');
  assert.deepEqual(r.like.map((x) => x.id), ['tt900']);
});

test('Collection R1 regressions: long 27-film collection keeps current and upcoming without hiding cut parts from More Like This', { skip }, async () => {
  const parts = Array.from({ length: 27 }, (_, i) => {
    const year = 1990 + i;
    if (i === 25) return { ...film(25, { title: 'Bond 26', release_date: '2025-05-01' }), id: 10 };
    if (i === 26) return film(26, { title: 'Bond 27', release_date: '2099-11-01' });
    return film(i, { title: `Bond ${i + 1}`, release_date: `${year}-06-01` });
  });
  const { p } = posterPlugin({
    addons: [],
    find: moreAnswers({
      recommendations: [parts[0], film(50)],
      details: { belongs_to_collection: { id: 5, name: 'Bond Collection' } },
      collection: { name: 'Bond Collection', parts },
    }),
  });
  const r = plain(await p.more('movie', 'tt1'));
  assert.equal(r.collection.items.length, 24);
  assert.ok(r.collection.items.some((x) => x.id === 'tt1' && x.current), 'current film (26 of 27) kept in window');
  assert.ok(r.collection.items.some((x) => x.id === 'tt926' && x.upcoming), 'upcoming film (27 of 27) kept in window');
  assert.ok(!r.collection.items.some((x) => x.id === 'tt900'), 'oldest film 1 was windowed out');
  assert.ok(r.like.some((x) => x.id === 'tt900'), 'windowed-out film 1 stays eligible in More Like This');
  assert.ok(!r.like.some((x) => x.id === 'tt924'), 'shown collection neighbor excluded from More Like This');
});

test('Collection R1 regressions: transient TVDB entity failure is not cached as complete and retries on next visit', { skip }, async () => {
  const show = (i, o = {}) => ({ ...film(i, o), title: undefined, name: 'Show ' + i, release_date: undefined, first_air_date: '2012-01-01' });
  let failEntity = true;
  const { p, reco } = posterPlugin({
    addons: [],
    find: moreAnswers({
      similar: [show(1, { name: 'Better Call Saul' }), show(3, { name: 'Ozark' })],
      details: { name: 'Breaking Bad', first_air_date: '2008-01-20', poster_path: '/bb.jpg' },
    }),
  });
  reco.tags.tvdbKey = () => 'tvdb-test-key';
  reco.tags.tvdbFetch = async (url, init) => {
    const u = new URL(url);
    const key = `${(init && init.method) || 'GET'} ${u.pathname}${u.search}`;
    if (key === 'POST /v4/login') return { ok: true, status: 200, json: async () => ({ data: { token: 'jwt-ok' } }) };
    if (key === 'GET /v4/search/remoteid/tt1') return { ok: true, status: 200, json: async () => ({ data: [{ series: { id: 81189 } }] }) };
    if (key === 'GET /v4/series/81189/extended?short=true') {
      return { ok: true, status: 200, json: async () => ({ data: { id: 81189, name: 'Breaking Bad', lists: [{ id: 2, name: 'Breaking Bad', isOfficial: true }] } }) };
    }
    if (key === 'GET /v4/lists/2/extended') {
      return { ok: true, status: 200, json: async () => ({ data: { id: 2, name: 'Breaking Bad', entities: [{ order: 1, seriesId: 81189 }, { order: 2, seriesId: 273181 }] } }) };
    }
    if (key === 'GET /v4/series/273181/extended?short=true') {
      if (failEntity) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ data: { id: 273181, name: 'Better Call Saul', firstAired: '2015-02-08', image: '/bcs.jpg', remoteIds: [{ type: 2, id: 'tt901' }] } }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const first = plain(await p.more('series', 'tt1'));
  assert.equal(first.collection, undefined, 'failed entity drops collection below 2 items');
  failEntity = false;
  const second = plain(await p.more('series', 'tt1'));
  assert.equal(second.collection.name, 'Breaking Bad', 'incomplete TVDB failure was not cached; retry recovers collection');
  assert.deepEqual(second.collection.items.map((x) => x.id), ['tt1', 'tt901']);
});

test('Collection merge regressions: stalled same-creator sequel external_ids does not blank More Like This or trailers', { skip }, async () => {
  const show = (i, o = {}) => ({ ...film(i, o), title: undefined, name: 'Show ' + i, release_date: undefined, first_air_date: '2012-01-01' });
  let stallSequel = true;
  let releaseStall = null;
  const { p, reco } = posterPlugin({
    addons: [],
    wait: async (u) => {
      if (stallSequel && u.pathname === '/3/tv/555/external_ids') {
        await new Promise((_, reject) => { releaseStall = () => reject(new Error('stalled')); });
      }
    },
    find: moreAnswers({
      recommendations: [show(1, { name: 'Ozark' }), show(2, { name: 'Dark' })],
      details: {
        name: 'Avatar: The Last Airbender',
        first_air_date: '2005-02-21',
        poster_path: '/atla.jpg',
        created_by: [{ id: 7, name: 'Michael Dante DiMartino' }],
      },
      credits: {
        crew: [
          { id: 555, name: 'Avatar: Seven Havens', first_air_date: '2099-05-01', poster_path: '/sh.jpg', job: 'Creator', genre_ids: [16], vote_count: 10, vote_average: 0 },
        ],
      },
      external: (n) => ({ imdb_id: n === 455 ? 'tt5555555' : 'tt' + (900 + n) }),
      videos: [{ site: 'YouTube', type: 'Trailer', key: 'trl_avatar', name: 'Trailer', official: true }],
    }),
  });
  const oldDeadline = reco.moreLike.MORE_DEADLINE;
  reco.moreLike.MORE_DEADLINE = 1200;
  try {
    const partial = plain(await p.more('series', 'tt1'));
    assert.ok(partial.like.length >= 2, 'More Like This survives stalled sequel lookup');
    assert.deepEqual(partial.videos.map((v) => v.key), ['trl_avatar'], 'Trailers survive stalled sequel lookup');
    stallSequel = false;
    if (releaseStall) releaseStall();
    await new Promise((r) => setTimeout(r, 10));
    const full = plain(await p.more('series', 'tt1'));
    assert.ok(full.collection && full.collection.items.some((x) => x.id === 'tt5555555'), 'incomplete answer was not cached; retry resolves sequel');
  } finally {
    if (releaseStall) releaseStall();
    reco.moreLike.MORE_DEADLINE = oldDeadline;
  }
});

test('Collection R2/R3 regressions: 30-item TVDB list preserves upcoming, refused TVDB key caches More Like This, slow /find keeps built collection, AniList TMDB 429 retries, and hanging TVDB keeps post-collection reserve', { skip }, async () => {
  const show = (i, o = {}) => ({ ...film(i, o), title: undefined, name: 'Show ' + i, release_date: undefined, first_air_date: '2012-01-01' });

  // 1. 30-item TVDB list: open item 1, item 30 is upcoming -> kept in 24-item chronological window
  {
    const entities = Array.from({ length: 30 }, (_, i) => ({ order: i + 1, seriesId: 1000 + i }));
    const { p, reco } = posterPlugin({
      addons: [],
      find: moreAnswers({
        similar: [show(50)],
        details: { name: 'Franchise 1', first_air_date: '2000-01-01', poster_path: '/f1.jpg' },
      }),
    });
    reco.tags.tvdbKey = () => 'tvdb-k';
    reco.tags.tvdbFetch = async (url, init) => {
      const u = new URL(url);
      const key = `${(init && init.method) || 'GET'} ${u.pathname}${u.search}`;
      if (key === 'POST /v4/login') return { ok: true, status: 200, json: async () => ({ data: { token: 'jwt-30' } }) };
      if (key === 'GET /v4/search/remoteid/tt1') return { ok: true, status: 200, json: async () => ({ data: [{ series: { id: 1000 } }] }) };
      if (key === 'GET /v4/series/1000/extended?short=true') {
        return { ok: true, status: 200, json: async () => ({ data: { id: 1000, name: 'Franchise 1', firstAired: '2000-01-01', lists: [{ id: 9, name: 'Long Franchise', isOfficial: true }] } }) };
      }
      if (key === 'GET /v4/lists/9/extended') return { ok: true, status: 200, json: async () => ({ data: { id: 9, name: 'Long Franchise', entities } }) };
      const m = key.match(/^GET \/v4\/series\/(10\d\d)\/extended\?short=true$/);
      if (m) {
        const idx = Number(m[1]) - 1000;
        const date = idx === 29 ? '2099-12-20' : `${2000 + idx}-05-01`;
        return { ok: true, status: 200, json: async () => ({ data: { id: Number(m[1]), name: `Franchise ${idx + 1}`, firstAired: date, image: `/f${idx}.jpg`, remoteIds: [{ type: 2, id: `tt${2000 + idx}` }] } }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const r = plain(await p.more('series', 'tt1'));
    assert.equal(r.collection.items.length, 24);
    assert.ok(r.collection.items.some((x) => x.id === 'tt1' && x.current), 'current item #1 kept');
    assert.ok(r.collection.items.some((x) => x.id === 'tt2029' && x.upcoming), 'upcoming item #30 kept');
  }

  // 2. Refused TVDB key (401) still caches More Like This (asked once)
  {
    const { p, reco, calls } = posterPlugin({
      addons: [],
      find: moreAnswers({
        similar: [show(1)],
        details: { name: 'Some Show', first_air_date: '2020-01-01', poster_path: '/s.jpg' },
      }),
    });
    reco.tags.tvdbKey = () => 'bad-key';
    reco.tags.tvdbFetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
    await p.more('series', 'tt1');
    await p.more('series', 'tt1');
    assert.equal(calls.filter((c) => c === 'api.themoviedb.org/3/tv/20').length, 1, 'refused TVDB key must not prevent caching');
  }

  // 3. Slow TMDB /find enrichment keeps already-built TVDB collection (marks incomplete so next visit retries)
  {
    let slowFind = true;
    const { p, reco } = posterPlugin({
      addons: [],
      find: (u) => {
        if (u.pathname === '/3/find/tt901') return { tv_results: [{ id: 101, name: 'English BCS' }], movie_results: [] };
        return moreAnswers({
          similar: [show(1), show(2)],
          details: { name: 'Breaking Bad', first_air_date: '2008-01-20', poster_path: '/bb.jpg' },
        })(u);
      },
      wait: (u) => (slowFind && u.pathname === '/3/find/tt901' ? new Promise((r) => setTimeout(r, 400)) : null),
    });
    reco.moreLike.COLLECTION_ENRICH_DEADLINE = 260;
    reco.tags.tvdbKey = () => 'tvdb-k';
    reco.tags.tvdbFetch = async (url, init) => {
      const u = new URL(url);
      const key = `${(init && init.method) || 'GET'} ${u.pathname}${u.search}`;
      if (key === 'POST /v4/login') return { ok: true, status: 200, json: async () => ({ data: { token: 'jwt-s' } }) };
      if (key === 'GET /v4/search/remoteid/tt1') return { ok: true, status: 200, json: async () => ({ data: [{ series: { id: 81189 } }] }) };
      if (key === 'GET /v4/series/81189/extended?short=true') {
        return { ok: true, status: 200, json: async () => ({ data: { id: 81189, name: 'Breaking Bad', lists: [{ id: 2, name: 'Breaking Bad', isOfficial: true }] } }) };
      }
      if (key === 'GET /v4/lists/2/extended') {
        return { ok: true, status: 200, json: async () => ({ data: { id: 2, name: 'Breaking Bad', entities: [{ order: 1, seriesId: 81189 }, { order: 2, seriesId: 273181 }] } }) };
      }
      if (key === 'GET /v4/series/273181/extended?short=true') {
        return { ok: true, status: 200, json: async () => ({ data: { id: 273181, name: 'Native BCS', firstAired: '2015-02-08', image: '/bcs.jpg', remoteIds: [{ type: 2, id: 'tt901' }] } }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const r1 = plain(await p.more('series', 'tt1'));
    assert.equal(r1.collection.name, 'Breaking Bad', 'already-built collection kept when /find times out');
    assert.equal(r1.collection.items[1].name, 'Native BCS');
    slowFind = false;
    const r2 = plain(await p.more('series', 'tt1'));
    assert.equal(r2.collection.items[1].name, 'English BCS', 'incomplete enrich retried and upgraded name');
  }

  // 4. AniList path: TMDB search failure marks incomplete so next visit retries
  {
    let failSearch = true;
    const baseFind = moreAnswers({
      similar: [show(2, { genre_ids: [16] })],
      details: { name: 'Naruto', original_language: 'ja', genres: [{ id: 16 }], first_air_date: '2002-10-03', poster_path: '/n.jpg' },
    });
    const { p } = posterPlugin({
      addons: [],
      find: (u) => {
        if (u.pathname === '/3/search/tv') {
          if (failSearch) return new Error('429');
          return { results: [{ id: 101, name: 'Naruto Shippuden', first_air_date: '2007-02-15', poster_path: '/ns.jpg' }] };
        }
        return baseFind(u);
      },
      meta: (u) => {
        if (u.hostname === 'graphql.anilist.co') {
          return {
            data: {
              Media: {
                id: 20,
                title: { english: 'Naruto', romaji: 'Naruto' },
                startDate: { year: 2002, month: 10, day: 3 },
                format: 'TV',
                relations: {
                  edges: [{
                    relationType: 'SEQUEL',
                    node: { id: 1735, title: { english: 'Naruto Shippuden', romaji: 'Naruto: Shippuuden' }, startDate: { year: 2007, month: 2, day: 15 }, format: 'TV', isAdult: false },
                  }],
                },
              },
            },
          };
        }
        return new Error('unexpected');
      },
    });
    const r1 = plain(await p.more('series', 'tt1'));
    assert.equal(r1.collection, undefined, 'failed TMDB search yields no collection');
    failSearch = false;
    const r2 = plain(await p.more('series', 'tt1'));
    assert.equal(r2.collection.name, 'Naruto Collection', 'AniList TMDB search failure was not cached; retry succeeds');
    assert.deepEqual(r2.collection.items.map((x) => x.id), ['tt1', 'tt901']);
  }

  // 5. Hanging TVDB lookup respects post-collection reserve so More Like This & trailers never blank out
  {
    const { p, reco } = posterPlugin({
      addons: [],
      find: moreAnswers({
        similar: [show(1), show(2)],
        details: { name: 'Slow Show', first_air_date: '2020-01-01', poster_path: '/s.jpg' },
        videos: [{ key: 'trail00001', site: 'YouTube', type: 'Trailer', name: 'Official Trailer', official: true, published_at: '2020-01-01' }],
      }),
    });
    reco.moreLike.MORE_DEADLINE = 1200;
    reco.moreLike.COLLECTION_DEADLINE = 900;
    reco.moreLike.COLLECTION_ENRICH_DEADLINE = 300;
    reco.tags.tvdbKey = () => 'tvdb-k';
    reco.tags.tvdbFetch = () => new Promise(() => {});
    const r = plain(await p.more('series', 'tt1'));
    assert.equal(r.collection, undefined, 'timed-out TVDB yields no collection');
    assert.deepEqual(r.like.map((x) => x.id), ['tt901', 'tt902'], 'More Like This still completes inside reserved budget');
    assert.deepEqual(r.videos.map((v) => v.key), ['trail00001'], 'Trailers still complete inside reserved budget');
  }

  // 6. TVDB named-franchise fallback (e.g. Ben 10) when no official list exists, and rejects TheTVDB Best Shows editorial lists
  {
    const { p, reco } = posterPlugin({
      addons: [],
      find: moreAnswers({
        similar: [show(1)],
        details: { name: 'Ben 10: Alien Force', first_air_date: '2008-04-18', poster_path: '/b10.jpg' },
      }),
    });
    assert.equal(reco.moreLike.isTvdbEditorialList({ name: "TheTVDB's Best Shows of 2020" }), true, 'TheTVDB Best Shows is editorial');
    assert.equal(reco.moreLike.isTvdbNamedFranchiseFallback({ name: 'Ben 10 Franchise', isOfficial: false }, 'Ben 10: Alien Force'), true);
    assert.equal(reco.moreLike.isTvdbNamedFranchiseFallback({ name: 'Personal Collection', isOfficial: false }, 'Ben 10: Alien Force'), false);
    reco.tags.tvdbKey = () => 'tvdb-k';
    reco.tags.tvdbFetch = async (url, init) => {
      const u = new URL(url);
      const key = `${(init && init.method) || 'GET'} ${u.pathname}${u.search}`;
      if (key === 'POST /v4/login') return { ok: true, status: 200, json: async () => ({ data: { token: 'jwt-b10' } }) };
      if (key === 'GET /v4/search/remoteid/tt1') return { ok: true, status: 200, json: async () => ({ data: [{ series: { id: 81841 } }] }) };
      if (key === 'GET /v4/series/81841/extended?short=true') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              id: 81841,
              name: 'Ben 10: Alien Force',
              lists: [
                { id: 7289, name: "TheTVDB's Best Shows of 2020", isOfficial: true },
                { id: 16473, name: 'Cartoon Network', isOfficial: false },
                { id: 6981, name: 'Ben 10 Franchise', isOfficial: false },
              ],
            },
          }),
        };
      }
      if (key === 'GET /v4/lists/6981/extended') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { id: 6981, name: 'Ben 10 Franchise', entities: [{ order: 1, seriesId: 79567 }, { order: 2, seriesId: 81841 }] },
          }),
        };
      }
      if (key === 'GET /v4/series/79567/extended?short=true') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { id: 79567, name: 'Ben 10', firstAired: '2005-12-27', image: '/ben10.jpg', remoteIds: [{ type: 2, id: 'tt0760437' }] },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const r = plain(await p.more('series', 'tt1'));
    assert.equal(r.collection.name, 'Ben 10 Franchise');
    assert.deepEqual(r.collection.items.map((x) => x.id), ['tt0760437', 'tt1']);
  }

  // 7. Same-creator + same-franchise-stem series sequels (including upcoming) merge into a TVDB collection and stay out of More Like This
  {
    const { p, reco } = posterPlugin({
      addons: [],
      find: moreAnswers({
        similar: [show(5, { name: 'Teen Titans' })],
        details: {
          name: 'Avatar: The Last Airbender',
          first_air_date: '2005-02-21',
          poster_path: '/atla.jpg',
          created_by: [{ id: 7, name: 'Michael Dante DiMartino' }],
        },
        credits: {
          crew: [
            { ...show(1), name: 'The Legend of Korra', first_air_date: '2012-04-14', job: 'Creator' },
            { ...show(2), name: 'Avatar: Seven Havens', first_air_date: '2099-05-01', job: 'Creator' },
            { ...show(3), name: 'Unrelated Creator Show', first_air_date: '2020-01-01', job: 'Creator' },
          ],
        },
      }),
    });
    reco.tags.tvdbKey = () => 'tvdb-k';
    reco.tags.tvdbFetch = async (url, init) => {
      const u = new URL(url);
      const key = `${(init && init.method) || 'GET'} ${u.pathname}${u.search}`;
      if (key === 'POST /v4/login') return { ok: true, status: 200, json: async () => ({ data: { token: 'jwt-av' } }) };
      if (key === 'GET /v4/search/remoteid/tt1') return { ok: true, status: 200, json: async () => ({ data: [{ series: { id: 74852 } }] }) };
      if (key === 'GET /v4/series/74852/extended?short=true') {
        return { ok: true, status: 200, json: async () => ({ data: { id: 74852, name: 'Avatar: The Last Airbender', lists: [{ id: 8116, name: 'Avatar: The Last Airbender Franchise', isOfficial: true }] } }) };
      }
      if (key === 'GET /v4/lists/8116/extended') {
        return { ok: true, status: 200, json: async () => ({ data: { id: 8116, name: 'Avatar: The Last Airbender Franchise', entities: [{ order: 1, seriesId: 74852 }, { order: 2, seriesId: 251085 }] } }) };
      }
      if (key === 'GET /v4/series/251085/extended?short=true') {
        return { ok: true, status: 200, json: async () => ({ data: { id: 251085, name: 'The Legend of Korra', firstAired: '2012-04-14', image: '/korra.jpg', remoteIds: [{ type: 2, id: 'tt901' }] } }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const r = plain(await p.more('series', 'tt1'));
    assert.equal(r.collection.name, 'Avatar: The Last Airbender Franchise');
    assert.deepEqual(r.collection.items.map((x) => [x.id, x.upcoming]), [
      ['tt1', false],
      ['tt901', false],
      ['tt902', true],
    ], 'upcoming Avatar: Seven Havens merged into TVDB collection chronologically');
    const likeIds = r.like.map((x) => x.id);
    assert.ok(!likeIds.includes('tt902'), 'merged sequel excluded from More Like This');
    assert.ok(likeIds.includes('tt903'), 'different-stem creator show stays in More Like This');
  }

  // 8. Standalone same-creator + same-stem collection when TVDB has no list (e.g. Adventure Time) + infix TVDB franchise match (Gumball)
  {
    const { p, reco } = posterPlugin({
      addons: [],
      find: moreAnswers({
        similar: [show(5, { name: 'Regular Show' })],
        details: {
          name: 'Adventure Time',
          first_air_date: '2010-04-05',
          poster_path: '/at.jpg',
          created_by: [{ id: 7, name: 'Pendleton Ward' }],
        },
        credits: {
          crew: [
            { ...show(1), name: 'Adventure Time: Distant Lands', first_air_date: '2020-06-25', job: 'Executive Producer', episode_count: 4 },
            { ...show(2), name: 'Adventure Time: Fionna and Cake', first_air_date: '2023-08-31', job: 'Executive Producer', episode_count: 10 },
            { ...show(3), name: 'The Midnight Gospel', first_air_date: '2020-04-20', job: 'Creator' },
          ],
        },
      }),
    });
    assert.equal(reco.moreLike.isTvdbNamedFranchiseFallback({ name: 'The Amazing Franchise of Gumball', isOfficial: false }, 'The Amazing World of Gumball'), true);
    assert.equal(reco.moreLike.isTvdbNamedFranchiseFallback({ name: 'Steven Universe', isOfficial: false }, 'Steven Universe'), true);
    assert.equal(reco.moreLike.isTvdbNamedFranchiseFallback({ name: 'Cartoon Network Collection', isOfficial: false }, 'The Amazing World of Gumball'), false);
    const r = plain(await p.more('series', 'tt1'));
    assert.equal(r.collection.name, 'Adventure Time Collection');
    assert.deepEqual(r.collection.items.map((x) => x.id), ['tt1', 'tt901', 'tt902']);
    assert.ok(!r.like.some((x) => x.id === 'tt901' || x.id === 'tt902'), 'Adventure Time spinoffs stay out of More Like This');
    assert.ok(r.like.some((x) => x.id === 'tt903'), 'Midnight Gospel (different stem) stays in More Like This');
  }

  // 9. Movie consistency: TMDB collection aligns with official TVDB franchise (e.g. Madagascar 3 vs Penguins), prefers TMDB posters, merges TMDB-only sequels, and ignores unofficial/unaligned TVDB lists
  {
    const baseFind = (u) => {
      if (u.pathname === '/3/find/tt0351283') return { movie_results: [{ id: 953, title: 'Madagascar', poster_path: '/tmdb_m1.jpg' }], tv_results: [] };
      if (u.pathname === '/3/find/tt0479952') return { movie_results: [{ id: 10527, title: 'Madagascar: Escape 2 Africa', poster_path: '/tmdb_m2.jpg' }], tv_results: [] };
      if (u.pathname === '/3/find/tt1277953') return { movie_results: [{ id: 80321, title: "Madagascar 3: Europe's Most Wanted", poster_path: '/tmdb_m3.jpg' }], tv_results: [] };
      if (u.pathname === '/3/find/tt1911658') return { movie_results: [{ id: 270946, title: 'Penguins of Madagascar', poster_path: '/tmdb_p.jpg' }], tv_results: [] };
      if (u.pathname === '/3/movie/80321') {
        return {
          id: 80321,
          title: "Madagascar 3: Europe's Most Wanted",
          release_date: '2012-06-06',
          poster_path: '/tmdb_m3.jpg',
          genres: [{ id: 16 }],
          belongs_to_collection: { id: 14740, name: 'Madagascar Collection' },
          keywords: { keywords: [] },
          credits: { crew: [] },
          recommendations: {
            results: [
              { id: 270946, title: 'Penguins of Madagascar', release_date: '2014-11-22', poster_path: '/tmdb_p.jpg', genre_ids: [16], vote_count: 4000, vote_average: 6.5 },
              { id: 269149, title: 'Zootopia', release_date: '2016-03-04', poster_path: '/tmdb_z.jpg', genre_ids: [16], vote_count: 15000, vote_average: 7.8 },
            ],
          },
          similar: { results: [] },
        };
      }
      if (u.pathname === '/3/movie/270946') {
        return {
          id: 270946,
          title: 'Penguins of Madagascar',
          release_date: '2014-11-22',
          poster_path: '/tmdb_p.jpg',
          genres: [{ id: 16 }],
          keywords: { keywords: [] },
          credits: { crew: [] },
          recommendations: {
            results: [
              { id: 80321, title: "Madagascar 3: Europe's Most Wanted", release_date: '2012-06-06', poster_path: '/tmdb_m3.jpg', genre_ids: [16], vote_count: 5000, vote_average: 6.6 },
              { id: 269149, title: 'Zootopia', release_date: '2016-03-04', poster_path: '/tmdb_z.jpg', genre_ids: [16], vote_count: 15000, vote_average: 7.8 },
            ],
          },
          similar: { results: [] },
        };
      }
      if (u.pathname === '/3/collection/14740') {
        return {
          id: 14740,
          name: 'Madagascar Collection',
          parts: [
            { id: 953, title: 'Madagascar', release_date: '2005-05-25', poster_path: '/tmdb_m1.jpg' },
            { id: 10527, title: 'Madagascar: Escape 2 Africa', release_date: '2008-10-30', poster_path: '/tmdb_m2.jpg' },
            { id: 80321, title: "Madagascar 3: Europe's Most Wanted", release_date: '2012-06-06', poster_path: '/tmdb_m3.jpg' },
            { id: 999904, title: 'Madagascar 4', release_date: '2099-06-01', poster_path: '/tmdb_m4.jpg' },
          ],
        };
      }
      if (u.pathname === '/3/movie/953/external_ids') return { imdb_id: 'tt0351283' };
      if (u.pathname === '/3/movie/10527/external_ids') return { imdb_id: 'tt0479952' };
      if (u.pathname === '/3/movie/999904/external_ids') return { imdb_id: 'tt9999004' };
      if (u.pathname === '/3/movie/269149/external_ids') return { imdb_id: 'tt2948356' };
      if (u.pathname.endsWith('/videos')) return { results: [] };
      return {};
    };
    const { p, reco } = posterPlugin({ addons: [], find: baseFind });
    let officialFlag = true;
    reco.tags.tvdbKey = () => 'tvdb-k';
    reco.tags.tvdbFetch = async (url, init) => {
      const u = new URL(url);
      const key = `${(init && init.method) || 'GET'} ${u.pathname}${u.search}`;
      if (key === 'POST /v4/login') return { ok: true, status: 200, json: async () => ({ data: { token: 'jwt-mad' } }) };
      if (key === 'GET /v4/search/remoteid/tt1277953') return { ok: true, status: 200, json: async () => ({ data: [{ movie: { id: 503 } }] }) };
      if (key === 'GET /v4/search/remoteid/tt1911658') return { ok: true, status: 200, json: async () => ({ data: [{ movie: { id: 504 } }] }) };
      if (key === 'GET /v4/movies/503/extended?short=true') {
        return { ok: true, status: 200, json: async () => ({ data: { id: 503, name: "Madagascar 3: Europe's Most Wanted", first_release: { date: '2012-06-06' }, image: '/tvdb_m3.jpg', remoteIds: [{ sourceName: 'IMDB', id: 'tt1277953' }], lists: [{ id: 42, name: 'Madagascar Franchise', isOfficial: officialFlag }] } }) };
      }
      if (key === 'GET /v4/movies/504/extended?short=true') {
        return { ok: true, status: 200, json: async () => ({ data: { id: 504, name: 'Penguins of Madagascar', first_release: { date: '2014-11-22' }, image: '/tvdb_p.jpg', remoteIds: [{ sourceName: 'IMDB', id: 'tt1911658' }], lists: [{ id: 42, name: 'Madagascar Franchise', isOfficial: true }] } }) };
      }
      if (key === 'GET /v4/lists/42/extended') {
        return { ok: true, status: 200, json: async () => ({ data: { id: 42, name: 'Madagascar Franchise', entities: [{ order: 1, movieId: 501 }, { order: 2, movieId: 502 }, { order: 3, movieId: 503 }, { order: 4, movieId: 504 }] } }) };
      }
      if (key === 'GET /v4/movies/501/extended?short=true') {
        return { ok: true, status: 200, json: async () => ({ data: { id: 501, name: 'Madagascar', first_release: { date: '2005-05-25' }, image: '/tvdb_m1.jpg', remoteIds: [{ sourceName: 'IMDB', id: 'tt0351283' }] } }) };
      }
      if (key === 'GET /v4/movies/502/extended?short=true') {
        return { ok: true, status: 200, json: async () => ({ data: { id: 502, name: 'Madagascar: Escape 2 Africa', first_release: { date: '2008-10-30' }, image: '/tvdb_m2.jpg', remoteIds: [{ sourceName: 'IMDB', id: 'tt0479952' }] } }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const mad3 = plain(await p.more('movie', 'tt1277953'));
    const penguins = plain(await p.more('movie', 'tt1911658'));
    assert.equal(mad3.collection.name, 'Madagascar Franchise');
    assert.equal(penguins.collection.name, 'Madagascar Franchise');
    assert.deepEqual(mad3.collection.items.map((x) => x.id), ['tt0351283', 'tt0479952', 'tt1277953', 'tt1911658', 'tt9999004'], 'official TVDB franchise + TMDB upcoming sequel merged');
    assert.equal(mad3.collection.items[4].upcoming, true);
    assert.deepEqual(penguins.collection.items.map((x) => x.id), ['tt0351283', 'tt0479952', 'tt1277953', 'tt1911658']);
    assert.deepEqual(
      penguins.collection.items.map((x) => x.poster),
      [
        'https://image.tmdb.org/t/p/w342/tmdb_m1.jpg',
        'https://image.tmdb.org/t/p/w342/tmdb_m2.jpg',
        'https://image.tmdb.org/t/p/w342/tmdb_m3.jpg',
        'https://image.tmdb.org/t/p/w342/tmdb_p.jpg',
      ],
      'TVDB enrichment prefers TMDB posters over TVDB artwork',
    );
    assert.deepEqual(mad3.collection.items.slice(0, 4).map((x) => x.poster), penguins.collection.items.map((x) => x.poster));
    assert.deepEqual(mad3.like.map((x) => x.id), ['tt2948356'], 'Penguins excluded from Madagascar 3 More Like This');

    // Unofficial TVDB list must not override a curated TMDB movie collection
    officialFlag = false;
    reco.moreLike.moreCache.clear();
    const mad3Unoff = plain(await p.more('movie', 'tt1277953'));
    assert.equal(mad3Unoff.collection.name, 'Madagascar Collection');
    assert.deepEqual(mad3Unoff.collection.items.map((x) => x.id), ['tt0351283', 'tt0479952', 'tt1277953', 'tt9999004']);

    // Unaligned TVDB official list (no shared sibling, different base name) keeps TMDB collection
    const unaligned = reco.moreLike.mergeMovieCollections(
      mad3Unoff.collection,
      { name: 'Talking Animals', items: [{ id: 'tt1277953', type: 'movie', name: 'Madagascar 3' }, { id: 'tt2948356', type: 'movie', name: 'Zootopia' }] },
      'movie',
      'tt1277953',
      '2026-12-13',
    );
    assert.equal(unaligned.name, 'Madagascar Collection');

    // Studio editorial filter catches plural "Studios" tag & studio list names without blocking singular "The Studio"
    assert.equal(reco.moreLike.isTvdbEditorialList({ name: 'Pixar Animation Studios' }), true);
    assert.equal(reco.moreLike.isTvdbEditorialList({ name: 'Pixar', tags: [{ name: 'Studios' }] }), true);
    assert.equal(reco.moreLike.isTvdbEditorialList({ name: 'The Studio' }), false);

    // Vague TVDB year ('2099') must not downgrade TMDB's exact date ('2099-06-01') or upcoming flag
    const vagueMerged = reco.moreLike.mergeMovieCollections(
      mad3Unoff.collection,
      {
        name: 'Madagascar Franchise',
        items: [
          { id: 'tt0351283', type: 'movie', name: 'Madagascar', releaseDate: '2005-05-25' },
          { id: 'tt1277953', type: 'movie', name: 'Madagascar 3', releaseDate: '2012-06-06' },
          { id: 'tt9999004', type: 'movie', name: 'Madagascar 4', releaseDate: '2099' },
        ],
      },
      'movie',
      'tt1277953',
      '2026-12-13',
    );
    const mad4 = vagueMerged.items.find((x) => x.id === 'tt9999004');
    assert.equal(mad4.releaseDate, '2099-06-01');
    assert.equal(mad4.upcoming, true);

    // Broad 35-item universe list merged with 3-film TMDB direct collection must pin all 3 TMDB sequels inside 24-item window
    const tight3 = reco.moreLike.buildCollection('Hero Collection', 'movie', 'tt2000001', '2026-12-13', [
      { id: 'tt2000001', type: 'movie', name: 'Hero 1', releaseDate: '2001-05-01' },
      { id: 'tt2000002', type: 'movie', name: 'Hero 2', releaseDate: '2015-05-01' },
      { id: 'tt2000003', type: 'movie', name: 'Hero 3', releaseDate: '2025-05-01' },
    ]);
    const broad35 = reco.moreLike.buildCollection(
      'Hero Universe',
      'movie',
      'tt2000001',
      '2026-12-13',
      Array.from({ length: 35 }, (_, idx) => {
        const i = idx + 1;
        if (i === 1) return { id: 'tt2000001', type: 'movie', name: 'Hero 1', releaseDate: '2001-05-01' };
        if (i === 18) return { id: 'tt2000002', type: 'movie', name: 'Hero 2', releaseDate: '2015-05-01' };
        if (i === 35) return { id: 'tt2000003', type: 'movie', name: 'Hero 3', releaseDate: '2025-05-01' };
        return { id: `tt2000${100 + i}`, type: 'movie', name: `Spin ${i}`, releaseDate: `${1990 + i}-01-01` };
      }),
      35,
    );
    const mergedBroad = reco.moreLike.mergeMovieCollections(tight3, broad35, 'movie', 'tt2000001', '2026-12-13');
    assert.equal(mergedBroad.items.length, 24);
    assert.ok(mergedBroad.items.some((x) => x.id === 'tt2000001'));
    assert.ok(mergedBroad.items.some((x) => x.id === 'tt2000002'));
    assert.ok(mergedBroad.items.some((x) => x.id === 'tt2000003'), 'direct TMDB sequel #3 stays pinned in 24-item window');

    // Slow/stalled TVDB on a movie with a TMDB collection must keep TMDB's collection (never null), then upgrade on retry
    officialFlag = true;
    let slowTvdb = true;
    const origFetch = reco.tags.tvdbFetch;
    reco.tags.tvdbFetch = async (url, init) => {
      if (slowTvdb && String(url).includes('/v4/movies/503/extended')) {
        await new Promise((r) => setTimeout(r, 1400));
      }
      return origFetch(url, init);
    };
    const oldMore = reco.moreLike.MORE_DEADLINE;
    const oldCol = reco.moreLike.COLLECTION_DEADLINE;
    const oldEnrich = reco.moreLike.COLLECTION_ENRICH_DEADLINE;
    try {
      reco.moreLike.MORE_DEADLINE = 3200;
      reco.moreLike.COLLECTION_DEADLINE = 1000;
      reco.moreLike.COLLECTION_ENRICH_DEADLINE = 400;
      reco.moreLike.moreCache.clear();
      const keptOnSlow = plain(await p.more('movie', 'tt1277953'));
      assert.equal(keptOnSlow.collection.name, 'Madagascar Collection', 'slow TVDB keeps finished TMDB collection');
      assert.deepEqual(keptOnSlow.collection.items.map((x) => x.id), ['tt0351283', 'tt0479952', 'tt1277953', 'tt9999004']);
      slowTvdb = false;
      const upgraded = plain(await p.more('movie', 'tt1277953'));
      assert.equal(upgraded.collection.name, 'Madagascar Franchise', 'incomplete answer retried and upgraded once TVDB recovered');
      assert.deepEqual(upgraded.collection.items.map((x) => x.id), ['tt0351283', 'tt0479952', 'tt1277953', 'tt1911658', 'tt9999004']);
    } finally {
      reco.moreLike.MORE_DEADLINE = oldMore;
      reco.moreLike.COLLECTION_DEADLINE = oldCol;
      reco.moreLike.COLLECTION_ENRICH_DEADLINE = oldEnrich;
    }
  }
});

test('Series collections stay symmetric across anchor TVDB upgrade, franchise stems, Original Series Creator spinoffs, and colonless TVDB prefixes', { skip }, async () => {
  const { p, reco, setFetch } = plugin({ extra: { settings: { tmdbKey: 'test-only', tvdbKey: 'tvdb-k', watchStats: false } } });

  // Pure rules matching CollectionSpec.lean
  assert.equal(reco.moreLike.tvdbNamedFranchiseTier({ name: 'Steven Universe', isOfficial: false }, 'Steven Universe Future'), 1);
  assert.equal(reco.moreLike.tvdbNamedFranchiseTier({ name: 'Breaking Bad Franchise', isOfficial: false }, 'Breaking Bad Minisodes'), 2);
  assert.equal(reco.moreLike.tvdbNamedFranchiseTier({ name: 'Marvel Franchise', isOfficial: false }, "Marvel's Daredevil"), 0);
  assert.equal(reco.moreLike.tvdbNamedFranchiseTier({ name: 'Action', isOfficial: false }, 'Action Man'), 0);
  assert.equal(reco.moreLike.tvdbNamedFranchiseTier({ name: 'Dark Universe', isOfficial: false }, 'Dark Matter'), 0);
  assert.equal(reco.moreLike.stemMatches('steven universe', 'steven universe future'), true);
  assert.equal(reco.moreLike.stemMatches('steven universe future', 'steven universe'), true);
  assert.equal(reco.moreLike.seriesCreditEligible('Original Series Creator', 10, [16, 35], [16, 10759], false), true);
  assert.equal(reco.moreLike.seriesCreditEligible('Original Series Creator', 15, [16, 10759], [10759, 18], false), false, 'live-action remake rejected');
  assert.equal(reco.moreLike.seriesCreditEligible('Original Series Creator', 10, [16, 10759], [16, 10759], true), false, 'exact-title remake rejected');
  assert.equal(reco.moreLike.seriesCreditEligible('Executive Producer', 4, [18, 10765], [99], false), false, 'documentary making-of rejected');

  // End-to-end mock covering Avatar (ATLA / Korra / Seven Havens) + Adventure Time (AT / Distant Lands / Fionna & Cake / Bubblegum & Marceline)
  reco.tags.tvdbFetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/login')) return { ok: true, status: 200, json: async () => ({ data: { token: 'jwt-sym' } }) };
    if (u.includes('/search/remoteid/tt0417299')) return { ok: true, status: 200, json: async () => ({ data: [{ series: { id: 74852 } }] }) };
    if (u.includes('/search/remoteid/tt1695360')) return { ok: true, status: 200, json: async () => ({ data: [{ series: { id: 251085 } }] }) };
    if (u.includes('/search/remoteid/tt35854736')) return { ok: true, status: 200, json: async () => ({ data: [{ series: { id: 460458 } }] }) };
    if (u.includes('/search/remoteid/tt1305826') || u.includes('/search/remoteid/tt11165358') || u.includes('/search/remoteid/tt15248880')) {
      return { ok: true, status: 200, json: async () => ({ data: [{ series: { id: 152831 } }] }) };
    }
    if (u.includes('/series/74852/extended')) return { ok: true, status: 200, json: async () => ({ data: { id: 74852, name: 'Avatar: The Last Airbender', firstAired: '2005-02-21', image: '/tvdb_atla.jpg', remoteIds: [{ sourceName: 'IMDB', id: 'tt0417299' }], lists: [{ id: 8116, name: 'Avatar: The Last Airbender Franchise', isOfficial: true }] } }) };
    if (u.includes('/series/251085/extended')) return { ok: true, status: 200, json: async () => ({ data: { id: 251085, name: 'The Legend of Korra', firstAired: '2012-04-14', image: '/tvdb_korra.jpg', remoteIds: [{ sourceName: 'IMDB', id: 'tt1695360' }], lists: [{ id: 8116, name: 'Avatar: The Last Airbender Franchise', isOfficial: true }] } }) };
    if (u.includes('/series/460458/extended')) return { ok: true, status: 200, json: async () => ({ data: { id: 460458, name: 'Avatar: Seven Havens', firstAired: '2026-10-09', lists: [] } }) };
    if (u.includes('/series/152831/extended')) return { ok: true, status: 200, json: async () => ({ data: { id: 152831, name: 'Adventure Time', firstAired: '2010-04-05', lists: [] } }) };
    if (u.includes('/lists/8116/extended')) return { ok: true, status: 200, json: async () => ({ data: { id: 8116, name: 'Avatar: The Last Airbender Franchise', entities: [{ order: 1, seriesId: 74852 }, { order: 2, seriesId: 251085 }] } }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };

  let slowAtlaExtMs = 0;
  setFetch(async (url) => {
    const u = new URL(url);
    const pt = u.pathname;
    if (pt === '/3/find/tt0417299') return { ok: true, json: async () => ({ tv_results: [{ id: 246, name: 'Avatar: The Last Airbender', first_air_date: '2005-02-21', poster_path: '/atla.jpg' }], movie_results: [] }) };
    if (pt === '/3/find/tt1695360') return { ok: true, json: async () => ({ tv_results: [{ id: 33880, name: 'The Legend of Korra', first_air_date: '2012-04-14', poster_path: '/korra.jpg' }], movie_results: [] }) };
    if (pt === '/3/find/tt35854736') return { ok: true, json: async () => ({ tv_results: [{ id: 284833, name: 'Avatar: Seven Havens', first_air_date: '2026-10-09', poster_path: '/sh.jpg' }], movie_results: [] }) };
    if (pt === '/3/find/tt1305826') return { ok: true, json: async () => ({ tv_results: [{ id: 15260, name: 'Adventure Time', first_air_date: '2010-04-05', poster_path: '/at.jpg' }], movie_results: [] }) };
    if (pt === '/3/find/tt11165358') return { ok: true, json: async () => ({ tv_results: [{ id: 94810, name: 'Adventure Time: Distant Lands', first_air_date: '2020-06-25', poster_path: '/dl.jpg' }], movie_results: [] }) };
    if (pt === '/3/find/tt15248880') return { ok: true, json: async () => ({ tv_results: [{ id: 131378, name: 'Adventure Time: Fionna and Cake', first_air_date: '2023-08-31', poster_path: '/fc.jpg' }], movie_results: [] }) };
    if (pt === '/3/tv/246') return { ok: true, json: async () => ({ id: 246, name: 'Avatar: The Last Airbender', first_air_date: '2005-02-21', poster_path: '/atla.jpg', genres: [{ id: 16 }], created_by: [{ id: 11 }], keywords: { results: [] }, credits: { crew: [] }, recommendations: { results: [] }, similar: { results: [] } }) };
    if (pt === '/3/tv/33880') return { ok: true, json: async () => ({ id: 33880, name: 'The Legend of Korra', first_air_date: '2012-04-14', poster_path: '/korra.jpg', genres: [{ id: 16 }], created_by: [{ id: 99 }], keywords: { results: [] }, credits: { crew: [] }, recommendations: { results: [] }, similar: { results: [] } }) };
    if (pt === '/3/tv/284833') return { ok: true, json: async () => ({ id: 284833, name: 'Avatar: Seven Havens', first_air_date: '2026-10-09', poster_path: '/sh.jpg', genres: [{ id: 16 }], created_by: [{ id: 11 }], keywords: { results: [] }, credits: { crew: [] }, recommendations: { results: [{ id: 33880, name: 'The Legend of Korra', first_air_date: '2012-04-14', poster_path: '/korra.jpg', genre_ids: [16], vote_count: 2000, vote_average: 8.0 }] }, similar: { results: [] } }) };
    if (pt === '/3/tv/15260') return { ok: true, json: async () => ({ id: 15260, name: 'Adventure Time', first_air_date: '2010-04-05', poster_path: '/at.jpg', genres: [{ id: 16 }], created_by: [{ id: 22 }], keywords: { results: [] }, credits: { crew: [] }, recommendations: { results: [] }, similar: { results: [] } }) };
    if (pt === '/3/tv/94810') return { ok: true, json: async () => ({ id: 94810, name: 'Adventure Time: Distant Lands', first_air_date: '2020-06-25', poster_path: '/dl.jpg', genres: [{ id: 16 }], created_by: [{ id: 22 }], keywords: { results: [] }, credits: { crew: [] }, recommendations: { results: [] }, similar: { results: [] } }) };
    if (pt === '/3/tv/131378') return { ok: true, json: async () => ({ id: 131378, name: 'Adventure Time: Fionna and Cake', first_air_date: '2023-08-31', poster_path: '/fc.jpg', genres: [{ id: 16 }], created_by: [{ id: 33 }], keywords: { results: [] }, credits: { crew: [] }, recommendations: { results: [] }, similar: { results: [] } }) };
    if (pt === '/3/person/11/tv_credits') return { ok: true, json: async () => ({ crew: [
      { id: 246, name: 'Avatar: The Last Airbender', first_air_date: '2005-02-21', poster_path: '/atla.jpg', genre_ids: [16], job: 'Creator' },
      { id: 33880, name: 'The Legend of Korra', first_air_date: '2012-04-14', poster_path: '/korra.jpg', genre_ids: [16], job: 'Creator' },
      { id: 284833, name: 'Avatar: Seven Havens', first_air_date: '2026-10-09', poster_path: '/sh.jpg', genre_ids: [16], job: 'Creator' },
      { id: 82452, name: 'Avatar: The Last Airbender', first_air_date: '2024-02-22', poster_path: '/live.jpg', genre_ids: [18, 10759], job: 'Original Series Creator', episode_count: 8 },
    ] }) };
    if (pt === '/3/person/99/tv_credits') return { ok: true, json: async () => ({ crew: [
      { id: 33880, name: 'The Legend of Korra', first_air_date: '2012-04-14', poster_path: '/korra.jpg', genre_ids: [16], job: 'Creator' },
      { id: 299999, name: 'Avatar: Fire & Ash', first_air_date: '2027-05-01', poster_path: '/fa.jpg', genre_ids: [16], job: 'Creator' },
    ] }) };
    if (pt === '/3/person/22/tv_credits') return { ok: true, json: async () => ({ crew: [
      { id: 15260, name: 'Adventure Time', first_air_date: '2010-04-05', poster_path: '/at.jpg', genre_ids: [16], job: 'Creator' },
      { id: 94810, name: 'Adventure Time: Distant Lands', first_air_date: '2020-06-25', poster_path: '/dl.jpg', genre_ids: [16], job: 'Creator' },
      { id: 131378, name: 'Adventure Time: Fionna and Cake', first_air_date: '2023-08-31', poster_path: '/fc.jpg', genre_ids: [16], job: 'Original Series Creator', episode_count: 10 },
      { id: 326337, name: 'Adventure Time: Bubblegum & Marceline', first_air_date: '', poster_path: '/bm.jpg', genre_ids: [16], job: 'Original Series Creator', episode_count: 10 },
      { id: 555555, name: 'Adventure Time: Making Of', first_air_date: '2021-01-01', poster_path: '/doc.jpg', genre_ids: [99], job: 'Executive Producer', episode_count: 4 },
    ] }) };
    if (pt === '/3/person/33/tv_credits') return { ok: true, json: async () => ({ crew: [
      { id: 15260, name: 'Adventure Time', first_air_date: '2010-04-05', poster_path: '/at.jpg', genre_ids: [16], job: 'Writer', episode_count: 13 },
      { id: 94810, name: 'Adventure Time: Distant Lands', first_air_date: '2020-06-25', poster_path: '/dl.jpg', genre_ids: [16], job: 'Executive Producer', episode_count: 4 },
      { id: 131378, name: 'Adventure Time: Fionna and Cake', first_air_date: '2023-08-31', poster_path: '/fc.jpg', genre_ids: [16], job: 'Creator' },
      { id: 326337, name: 'Adventure Time: Bubblegum & Marceline', first_air_date: '', poster_path: '/bm.jpg', genre_ids: [16], job: 'Creator' },
    ] }) };
    if (pt === '/3/tv/246/external_ids') {
      if (slowAtlaExtMs > 0) await new Promise((r) => setTimeout(r, slowAtlaExtMs));
      return { ok: true, json: async () => ({ imdb_id: 'tt0417299' }) };
    }
    if (pt === '/3/tv/284833/external_ids') return { ok: true, json: async () => ({ imdb_id: 'tt35854736' }) };
    if (pt === '/3/tv/299999/external_ids') return { ok: true, json: async () => ({ imdb_id: 'tt9999999' }) };
    if (pt === '/3/tv/15260/external_ids') return { ok: true, json: async () => ({ imdb_id: 'tt1305826' }) };
    if (pt === '/3/tv/94810/external_ids') return { ok: true, json: async () => ({ imdb_id: 'tt11165358' }) };
    if (pt === '/3/tv/131378/external_ids') return { ok: true, json: async () => ({ imdb_id: 'tt15248880' }) };
    if (pt === '/3/tv/326337/external_ids') return { ok: true, json: async () => ({ imdb_id: 'tt43616818' }) };
    if (pt === '/3/tv/555555/external_ids') return { ok: true, json: async () => ({ imdb_id: 'tt5555555' }) };
    if (pt.endsWith('/videos')) return { ok: true, json: async () => ({ results: [] }) };
    throw new Error('Unexpected TMDB path: ' + pt);
  });

  // Slow external_ids eats extraBudget so anchor TVDB lookup is skipped (< 800 ms left): must NOT cache the 2-item fallback as complete, and must recover on retry
  const oldMoreDeadline = reco.moreLike.MORE_DEADLINE;
  try {
    reco.moreLike.MORE_DEADLINE = 3200; // extraBudget <= 960ms
    slowAtlaExtMs = 300; // leaves ~660ms < 800ms -> anchor TVDB skipped
    const slowSh = plain(await p.more('series', 'tt35854736'));
    assert.equal(slowSh.collection.name, 'Avatar Collection', 'fallback shown when anchor TVDB skipped');
    assert.deepEqual(slowSh.collection.items.map((x) => x.id), ['tt0417299', 'tt35854736']);
    assert.ok(!reco.moreLike.moreCache.has('series:tt35854736'), 'skipped anchor TVDB must never be cached as complete');
  } finally {
    slowAtlaExtMs = 0;
    reco.moreLike.MORE_DEADLINE = oldMoreDeadline;
  }

  // On retry with normal network, Seven Havens upgrades via anchor ATLA -> canonical TVDB franchise including Korra, excluding Korra from More Like This
  // (Bounded 1-peer scan checks anchor ATLA's creator 11 here, not non-anchor Korra's creator 99; full multi-hop symmetry is deferred to /v1/franchise.)
  const sh = plain(await p.more('series', 'tt35854736'));
  assert.equal(sh.collection.name, 'Avatar: The Last Airbender Franchise');
  assert.deepEqual(sh.collection.items.map((x) => x.id), ['tt0417299', 'tt1695360', 'tt35854736']);
  assert.equal(sh.collection.items.find((x) => x.id === 'tt35854736').current, true);
  assert.equal(sh.collection.items.find((x) => x.id === 'tt0417299').current, false);
  assert.ok(!sh.like.some((x) => x.id === 'tt1695360'), 'Korra excluded from More Like This on Seven Havens');

  // Korra (different title stem AND different created_by=99) expands via anchor ATLA's creator=11 + franchise stem "avatar" -> includes Seven Havens AND its own creator's Fire & Ash, rejects 2024 live-action remake
  const korra = plain(await p.more('series', 'tt1695360'));
  assert.equal(korra.collection.name, 'Avatar: The Last Airbender Franchise');
  assert.deepEqual(korra.collection.items.map((x) => x.id), ['tt0417299', 'tt1695360', 'tt35854736', 'tt9999999']);

  // ATLA (the anchor itself, creator=11) scans newest sibling Korra's creator=99 too -> sees Fire & Ash symmetrically
  const atla = plain(await p.more('series', 'tt0417299'));
  assert.equal(atla.collection.name, 'Avatar: The Last Airbender Franchise');
  assert.deepEqual(atla.collection.items.map((x) => x.id), ['tt0417299', 'tt1695360', 'tt35854736', 'tt9999999']);

  // Adventure Time 3-way symmetry (AT, Distant Lands, Fionna & Cake all see the same 4 items including Bubblegum & Marceline, excluding Documentary making-of)
  for (const atId of ['tt1305826', 'tt11165358', 'tt15248880']) {
    const r = plain(await p.more('series', atId));
    assert.equal(r.collection.name, 'Adventure Time Collection');
    assert.deepEqual(r.collection.items.map((x) => x.id), ['tt1305826', 'tt11165358', 'tt15248880', 'tt43616818']);
  }
});

test('Precomputed D1/R2 /v1/franchise serves keyless collections first, excludes from More Like This, and falls back cleanly on 404 or 503', { skip }, async () => {
  let franchiseMode = 'ok';
  let tvdbCalls = 0;
  const { p, reco, setFetch } = plugin({
    extra: {
      CATALOG_ENDPOINT: 'https://cat.test',
      settings: { tmdbKey: 'test-only', tvdbKey: '', watchStats: false },
    },
  });
  reco.tags.tvdbFetch = async () => { tvdbCalls++; throw new Error('TVDB should not be called'); };
  setFetch(async (url) => {
    const u = new URL(url);
    if (u.host === 'cat.test') {
      if (u.pathname === '/v1/franchise/tt35854736') {
        if (franchiseMode === '503') return { ok: false, status: 503, json: async () => ({}) };
        if (franchiseMode === '404') return { ok: false, status: 404, json: async () => ({ error: 'Not found' }) };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            collectionId: 'tvdb:8116',
            name: 'Avatar: The Last Airbender Franchise',
            items: [
              { id: 'tt0417299', imdbId: 'tt0417299', media: 'tv', type: 'series', tmdbId: 246, title: 'Avatar: The Last Airbender', year: 2005, releaseDate: '2005-02-21', posterPath: '/atla.jpg' },
              { id: 'tt1695360', imdbId: 'tt1695360', media: 'tv', type: 'series', tmdbId: 33880, title: 'The Legend of Korra', year: 2012, releaseDate: '2012-04-14', posterPath: '/korra.jpg' },
              { id: 'tt35854736', imdbId: 'tt35854736', media: 'tv', type: 'series', tmdbId: 284833, title: 'Avatar: Seven Havens', year: 2026, releaseDate: '2026-10-09', posterPath: '/sh.jpg', stub: true },
            ],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
    const pt = u.pathname;
    if (pt === '/3/find/tt35854736') return { ok: true, json: async () => ({ tv_results: [{ id: 284833 }], movie_results: [] }) };
    if (pt === '/3/tv/284833') return { ok: true, json: async () => ({ id: 284833, name: 'Avatar: Seven Havens', first_air_date: '2026-10-09', poster_path: '/sh.jpg', genres: [{ id: 16 }], created_by: [], keywords: { results: [] }, credits: { crew: [] }, recommendations: { results: [{ id: 33880, name: 'The Legend of Korra', first_air_date: '2012-04-14', poster_path: '/korra.jpg', genre_ids: [16], vote_count: 2000, vote_average: 8.0 }] }, similar: { results: [] } }) };
    if (pt === '/3/tv/33880/external_ids') return { ok: true, json: async () => ({ imdb_id: 'tt1695360' }) };
    if (pt.endsWith('/videos')) return { ok: true, json: async () => ({ results: [] }) };
    throw new Error('Unexpected fetch: ' + url);
  });

  // 1. Catalog /v1/franchise hit with NO TVDB key -> instant 3-item collection, Korra excluded from More Like This
  const hit = plain(await p.more('series', 'tt35854736'));
  assert.equal(tvdbCalls, 0);
  assert.equal(hit.collection.name, 'Avatar: The Last Airbender Franchise');
  assert.deepEqual(hit.collection.items.map((x) => x.id), ['tt0417299', 'tt1695360', 'tt35854736']);
  assert.ok(!hit.like.some((x) => x.id === 'tt1695360'), 'Korra excluded from More Like This');
  assert.ok(reco.moreLike.moreCache.has('series:tt35854736'), 'catalog franchise hit cached as complete');

  // 2. Transient 503 marks incomplete (not cached), so recovery works once catalog comes back
  reco.moreLike.moreCache.clear();
  franchiseMode = '503';
  const degraded = plain(await p.more('series', 'tt35854736'));
  assert.equal(degraded.collection, undefined);
  assert.ok(!reco.moreLike.moreCache.has('series:tt35854736'), '503 franchise failure must not cache incomplete answer');

  // 3. 404 miss is a clean complete answer (falls back normally)
  reco.catalog.resetCooldown();
  franchiseMode = '404';
  const missed = plain(await p.more('series', 'tt35854736'));
  assert.equal(missed.collection, undefined);
  assert.ok(reco.moreLike.moreCache.has('series:tt35854736'), '404 miss caches complete fallback');
});

test("More Like This: a series' creator's other series and TMDB's similar ones, as series", { skip }, async () => {
  const { p } = posterPlugin({ addons: [], find: moreAnswers({
    similar: [{ ...film(0), title: undefined, name: 'Show', release_date: undefined, first_air_date: '2019-05-01' }],
    details: { created_by: [{ id: 7 }] },
    credits: { crew: [{ ...film(1), title: undefined, name: 'Older show', release_date: undefined, first_air_date: '2005-02-21', job: 'Creator' }] },
  }) });
  const r = plain(await p.more('series', 'tt1'));
  assert.deepEqual(r.like, [
    { id: 'tt901', type: 'series', name: 'Older show', year: '2005', poster: 'https://image.tmdb.org/t/p/w342/p1.jpg', reason: 'Same creator' },
    { id: 'tt900', type: 'series', name: 'Show', year: '2019', poster: 'https://image.tmdb.org/t/p/w342/p0.jpg' },
  ]);
});

test('More Like This: series creator Executive Producer credits, focused studio and network count; mega-studios ignored', { skip }, async () => {
  const show = (i, o = {}) => ({ ...film(i, o), title: undefined, name: 'Show ' + i, release_date: undefined, first_air_date: '2012-01-01' });
  const { p } = posterPlugin({ addons: [], find: moreAnswers({
    similar: [show(0)],
    details: { created_by: [{ id: 7 }], production_companies: [{ id: 50 }], networks: [{ id: 60 }] },
    credits: { crew: [show(1, { job: 'Executive Producer', episode_count: 10 }), show(2, { job: 'Executive Producer', episode_count: 1 })] },
    words: { 'c:50': { results: [show(3)], total_results: 40 }, 'n:60': { results: [show(4)], total_results: 150 } },
  }) });
  const shown = await ids(p, 'series', 'tt1');
  assert.deepEqual(shown.slice(0, 4), ['tt901', 'tt903', 'tt900', 'tt904'], 'creator EP show, focused studio, similar, network');
  assert.ok(!shown.includes('tt902'), 'single-episode EP credit ignored');

  // Giant studio (> 600 titles) adds nothing
  const huge = posterPlugin({ addons: [], find: moreAnswers({
    details: { production_companies: [{ id: 99 }] },
    words: { 'c:99': { results: [film(5)], total_results: 2500 } },
  }) });
  assert.deepEqual(await ids(huge.p, 'movie', 'tt1'), []);
});

test('More Like This: only titles this viewer may see, the ones they watched last; checked on every visit; undecided in time: none', { skip }, async () => {
  let blocked = new Set(['tt901']);
  const asked = [];
  const { p, calls } = posterPlugin({ addons: [], find: moreAnswers({ recommendations: recs(4) }), keep: async (list, type) => { asked.push(type); return list.filter((x) => !blocked.has(x.id)); } });
  p.libraryFlags = async () => new Map([['tt900', { watched: true }]]);
  assert.deepEqual(await ids(p), ['tt902', 'tt903', 'tt900'], 'the blocked one out, the watched one last');
  assert.deepEqual(asked, ['movie']);
  blocked = new Set();
  p.libraryFlags = async () => new Map();
  assert.deepEqual(await ids(p), ['tt900', 'tt901', 'tt902', 'tt903'], 'another viewer: checked again, from the kept answer');
  assert.equal(calls.filter((c) => c === 'api.themoviedb.org/3/movie/10').length, 1);
  const slow = posterPlugin({ addons: [], find: moreAnswers({ recommendations: recs(2) }), keep: () => new Promise(() => {}) });
  slow.reco.moreLike.KEEP_DEADLINE = 20;
  assert.deepEqual(plain(await slow.p.more('movie', 'tt1')).like, [], 'not decided in time: nothing shown');
});

test('More Like This: an answer TMDB left part of is asked again; no key, not on TMDB and non-IMDb ids ask nothing', { skip }, async () => {
  let fail = true;
  const { p, calls } = posterPlugin({ addons: [], find: moreAnswers({ recommendations: recs(3), external: (n) => (fail && n === 1 ? new Error('down') : { imdb_id: 'tt' + (900 + n) }) }) });
  assert.deepEqual(await ids(p), ['tt900', 'tt902']);
  fail = false;
  assert.deepEqual(await ids(p), ['tt900', 'tt901', 'tt902'], 'asked again, now whole');
  assert.equal(calls.filter((c) => c === 'api.themoviedb.org/3/movie/10').length, 2);
  assert.deepEqual(plain(await p.more('movie', 'tt2')), { tmdb: true, like: [], videos: [] });
  const before = calls.length;
  assert.deepEqual(plain(await p.more('movie', 'kitsu:1')), { tmdb: true, like: [], videos: [] });
  assert.equal(calls.length, before);
  const nokey = posterPlugin({ key: '', addons: [], find: moreAnswers() });
  assert.deepEqual(plain(await nokey.p.more('movie', 'tt1')), { tmdb: false, like: [], videos: [] });
  assert.equal(nokey.calls.length, 0);
});

test('More Like This: past the deadline the page gets an empty answer, not kept', { skip }, async () => {
  const { p, reco } = posterPlugin({ addons: [], find: moreAnswers({ recommendations: recs(2) }), wait: (u) => (u.pathname === '/3/movie/10' ? new Promise((r) => setTimeout(r, 60)) : null) });
  reco.moreLike.MORE_DEADLINE = 20;
  assert.deepEqual(plain(await p.more('movie', 'tt1')), { tmdb: true, like: [], videos: [] });
  reco.moreLike.MORE_DEADLINE = 1000;
  assert.equal(plain(await p.more('movie', 'tt1')).like.length, 2, 'asked again');
});

test('Trailers & More: YouTube only, trailers first, official first, newest first; bad keys left out', { skip }, async () => {
  const videos = [
    { key: 'feat000001', site: 'YouTube', type: 'Featurette', name: 'Making of', official: true, published_at: '2020-01-01' },
    { key: 'trail00old', site: 'YouTube', type: 'Trailer', name: 'Fan cut', official: false, published_at: '2021-01-01' },
    { key: 'trail00off', site: 'YouTube', type: 'Trailer', name: 'Official Trailer', official: true, published_at: '2019-01-01' },
    { key: 'trail00new', site: 'YouTube', type: 'Trailer', name: 'Official Trailer 2', official: true, published_at: '2019-06-01' },
    { key: 'vimeo00001', site: 'Vimeo', type: 'Trailer', name: 'Elsewhere' },
    { key: 'bad key!', site: 'YouTube', type: 'Clip', name: 'Broken' },
    { key: 'teaser0001', site: 'YouTube', type: 'Teaser', name: 'Teaser', official: true, published_at: '2018-01-01' },
  ];
  const { p } = posterPlugin({ addons: [], find: moreAnswers({ recommendations: recs(1), videos }) });
  const r = plain(await p.more('movie', 'tt1'));
  assert.deepEqual(r.videos.map((v) => v.key), ['trail00new', 'trail00off', 'trail00old', 'teaser0001', 'feat000001']);
  assert.deepEqual(r.videos[0], { key: 'trail00new', name: 'Official Trailer 2', type: 'Trailer' });
});

test('Trailers & More: a video TMDB lists twice is listed once', { skip }, async () => {
  const videos = [
    { key: 'same000001', site: 'YouTube', type: 'Trailer', name: 'Trailer', official: true, published_at: '2020-01-01' },
    { key: 'other00001', site: 'YouTube', type: 'Clip', name: 'Clip' },
    { key: 'same000001', site: 'YouTube', type: 'Featurette', name: 'Again' },
  ];
  const { p } = posterPlugin({ addons: [], find: moreAnswers({ recommendations: recs(1), videos }) });
  assert.deepEqual(plain(await p.more('movie', 'tt1')).videos.map((v) => v.key), ['same000001', 'other00001']);
});

test("More Like This: no more than 4 of the director's films before the other picks", { skip }, async () => {
  const { p } = posterPlugin({ addons: [], find: moreAnswers({
    recommendations: [film(0), film(1)],
    details: { credits: { crew: [{ job: 'Director', id: 7 }] } },
    credits: { crew: Array.from({ length: 6 }, (_, i) => film(20 + i, { job: 'Director' })) },
  }) });
  assert.deepEqual(await ids(p), ['tt920', 'tt921', 'tt922', 'tt923', 'tt900', 'tt901', 'tt924', 'tt925']);
});

test("More Like This: the director's cap counts what this viewer hasn't watched", { skip }, async () => {
  const { p } = posterPlugin({ addons: [], find: moreAnswers({
    recommendations: [film(0)],
    details: { credits: { crew: [{ job: 'Director', id: 7 }] } },
    credits: { crew: Array.from({ length: 6 }, (_, i) => film(20 + i, { job: 'Director' })) },
  }) });
  p.libraryFlags = async () => new Map([['tt920', { watched: true }], ['tt921', { watched: true }]]);
  assert.deepEqual(await ids(p), ['tt922', 'tt923', 'tt924', 'tt925', 'tt900', 'tt920', 'tt921']);
});

test('More Like This: collection films by the same director are excluded from More Like This and do not eat director slots', { skip }, async () => {
  const { p } = posterPlugin({ addons: [], find: moreAnswers({
    recommendations: [film(0)],
    details: { belongs_to_collection: { id: 5, name: 'Quad Collection' }, credits: { crew: [{ id: 7, job: 'Director' }] } },
    collection: { name: 'Quad Collection', parts: [{ ...film(9), id: 10 }, ...Array.from({ length: 3 }, (_, i) => film(10 + i))] },
    credits: { crew: Array.from({ length: 8 }, (_, i) => film(10 + i, { job: 'Director' })) },
  }) });
  const r = plain(await p.more('movie', 'tt1'));
  assert.equal(r.collection.items.length, 4);
  const shown = r.like.map((x) => x.id);
  for (const colId of ['tt910', 'tt911', 'tt912']) assert.ok(!shown.includes(colId), colId + ' stays in Collection, not More Like This');
  assert.deepEqual(shown.slice(0, 5), ['tt913', 'tt914', 'tt915', 'tt916', 'tt900']);
});

test('More Like This: failed or missing appended sections are never cached as complete', { skip }, async () => {
  for (const section of ['recommendations', 'similar', 'credits', 'keywords']) {
    for (const invalid of [undefined, { success: false, status_code: 11 }]) {
      let broken = true;
      const healthy = moreAnswers({ recommendations: recs(1) });
      const { p, calls } = posterPlugin({ addons: [], find: u => {
        const answer = healthy(u);
        return u.pathname === '/3/movie/10' && broken ? { ...answer, [section]: invalid } : answer;
      } });
      await p.more('movie', 'tt1');
      broken = false;
      await p.more('movie', 'tt1');
      assert.equal(calls.filter(c => c === 'api.themoviedb.org/3/movie/10').length, 2, section + ' must retry');
    }
  }
});

test('More Like This: an expired details request launches no downstream requests', { skip }, async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const { p, reco, calls } = posterPlugin({ addons: [], find: moreAnswers({ recommendations: recs(3),
    details: { belongs_to_collection: { id: 5 }, credits: { crew: [{ id: 7, job: 'Director' }] }, keywords: { keywords: [{ id: 1 }] } },
    collection: { parts: recs(2) },
  }), wait: u => u.pathname === '/3/movie/10' ? gate : null });
  reco.moreLike.MORE_DEADLINE = 10;
  assert.deepEqual(plain(await p.more('movie', 'tt1')).like, []);
  const before = calls.length;
  release();
  await tick(); await tick();
  assert.equal(calls.length, before, 'expired generation must stop before collection, creator, keywords and IDs');
  assert.equal(reco.moreLike.moreCache.size, 0);
});

test('More Like This: expired ID resolution stops queued requests and the next visit can retry', { skip }, async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const { p, reco, calls } = posterPlugin({ addons: [], find: moreAnswers({ recommendations: recs(24) }),
    wait: u => u.pathname.endsWith('/external_ids') ? gate : null });
  reco.moreLike.MORE_DEADLINE = 150;
  assert.deepEqual(plain(await p.more('movie', 'tt1')).like, []);
  const before = calls.filter(c => c.endsWith('/external_ids')).length;
  assert.equal(before, 8, 'uses the shared resolver, eight at a time');
  release(); await tick(); await tick();
  assert.equal(calls.filter(c => c.endsWith('/external_ids')).length, before, 'remaining expired IDs are never started');
  reco.moreLike.MORE_DEADLINE = 1000;
  assert.equal((await p.more('movie', 'tt1')).like.length, 20, 'revisit starts a fresh generation');
});

test('More Like This: slow ID resolution keeps partial resolved picks and trailers before MORE_DEADLINE without caching', { skip }, async () => {
  let slow = true;
  const videos = [{ key: 'trail00001', site: 'YouTube', type: 'Trailer', name: 'Trailer', official: true, published_at: '2020-01-01' }];
  const { p, reco } = posterPlugin({
    addons: [],
    find: moreAnswers({ recommendations: recs(24), videos }),
    wait: (u) => {
      if (!slow || !u.pathname.endsWith('/external_ids')) return null;
      const id = Number(u.pathname.match(/\/(\d+)\/external_ids$/)[1]);
      // First 6 resolve immediately; remaining ones stall past MORE_DEADLINE
      return id < 106 ? null : new Promise((r) => setTimeout(r, 800));
    },
  });
  reco.moreLike.MORE_DEADLINE = 300;
  const partial = plain(await p.more('movie', 'tt1'));
  assert.equal(partial.like.length, 6, 'returns the 6 picks resolved before soft IMDb deadline');
  assert.equal(partial.videos.length, 1, 'preserves Trailers & More instead of blanking out');
  assert.equal(reco.moreLike.moreCache.size, 0, 'incomplete partial answer is not cached');

  slow = false;
  reco.moreLike.MORE_DEADLINE = 2000;
  const full = plain(await p.more('movie', 'tt1'));
  assert.equal(full.like.length, 20, 'revisit fills all 20 picks once fast');
  assert.equal(reco.moreLike.moreCache.size, 1, 'complete answer is cached');
});

test('More Like This: queued lookups dropped by a busy thread across imdbDeadline are never cached as complete', { skip }, async () => {
  let stalled = false;
  const { p, reco } = posterPlugin({
    addons: [],
    find: moreAnswers({ recommendations: recs(24) }),
    wait: async (u) => {
      if (!u.pathname.endsWith('/external_ids')) return;
      const id = Number(u.pathname.match(/\/(\d+)\/external_ids$/)[1]);
      if (id <= 107) {
        await new Promise((r) => setTimeout(r, 1020));
        if (id === 100 && !stalled) {
          stalled = true;
          // Block the event loop while all 8 initial workers are still active so Date.now() crosses
          // imdbDeadline (1080 ms) before until (1200 ms); pumpResolvers then drops queued entries
          // and Promise.all settles before imdbTimer fires.
          const end = Date.now() + 90;
          while (Date.now() < end) {}
        }
      }
    },
  });
  reco.moreLike.MORE_DEADLINE = 1200;
  const partial = plain(await p.more('movie', 'tt1'));
  assert.ok(partial.like.length > 0 && partial.like.length < 20, `expected short partial row, got ${partial.like.length}`);
  assert.equal(reco.moreLike.moreCache.size, 0, 'short row dropped across imdbDeadline must not be cached');
});

test('Spotlight: lookups run eight at a time, and a slow connection gives what came by the deadline', { skip }, async () => {
  const results = Array.from({ length: 32 }, (_, i) => ({ id: i + 1, title: 'T' + (i + 1), release_date: '2024-01-01', poster_path: '/p.jpg', backdrop_path: '/b.jpg' }));
  // each IMDb lookup takes 200 ms, so 32 of them, eight at a time, take 800 ms; the deadline here is 300 ms
  const { p, peak } = plugin({ results, resolverWait: () => new Promise(r => setTimeout(r, 200)) });
  p.SPOT_BUDGET = 400; p.SPOT_KEEP = 100;
  const started = Date.now();
  const r = await p.spotlight(p.defaults(), 20);
  const took = Date.now() - started;
  assert.ok(took < 600, 'answers within the budget, took ' + took + ' ms');
  assert.equal(r.incomplete, true, 'says it ran out of time, so the phone asks again');
  assert.ok(peak() <= 8 && peak() >= 6, 'in parallel, at most eight: ' + peak());
  assert.ok(r.items.length >= 3 && r.items.length <= 8, 'the titles that came: ' + r.items.length);
  assert.deepEqual(r.items.map(t => t.id), r.items.map(t => t.id).slice().sort((a, b) => Number(a.slice(2)) - Number(b.slice(2))), 'in the list order');
});

test('Spotlight: one budget for the whole answer; late profile rules give an incomplete, empty answer', { skip }, async () => {
  const results = [{ id: 1, title: 'T1', release_date: '2024-01-01', poster_path: '/p.jpg', backdrop_path: '/b.jpg' }];
  const fast = plugin({ results });
  const done = await fast.p.spotlight(fast.p.defaults(), 6);
  assert.deepEqual([Array.from(done.items, t => t.id), done.incomplete], [['tt1'], false]);
  // the profile's rules (kids, hidden) never answer in time: nothing goes out unchecked, and it says so
  const slow = plugin({ results, keep: () => new Promise(() => {}) });
  slow.p.SPOT_BUDGET = 300; slow.p.SPOT_KEEP = 100;
  const started = Date.now();
  const late = await slow.p.spotlight(slow.p.defaults(), 6);
  assert.ok(Date.now() - started < 600, 'within the budget');
  assert.deepEqual([late.items.length, late.incomplete], [0, true]);
});

test('Spotlight: titles the profile rules have not decided yet make the answer incomplete, not empty', { skip }, async () => {
  const results = [{ id: 1, title: 'T1', release_date: '2024-01-01', poster_path: '/p.jpg', backdrop_path: '/b.jpg' }];
  // veraKeep gave up on its own (12 s) and left the undecided title out
  const { p } = plugin({ results, keep: async () => [], verdict: () => null });
  const r = await p.spotlight(p.defaults(), 6);
  assert.deepEqual([r.items.length, r.incomplete], [0, true]);
  // decided and refused: a real exclusion, complete
  const refused = plugin({ results, keep: async () => [], verdict: () => false });
  const r2 = await refused.p.spotlight(refused.p.defaults(), 6);
  assert.deepEqual([r2.items.length, r2.incomplete], [0, false]);
});

const TMDB_FILM_GENRES = [[28,'Action'],[12,'Adventure'],[16,'Animation'],[35,'Comedy'],[80,'Crime'],[99,'Documentary'],[18,'Drama'],[10751,'Family'],[14,'Fantasy'],[36,'History'],[27,'Horror'],[10402,'Music'],[9648,'Mystery'],[10749,'Romance'],[878,'Science Fiction'],[53,'Thriller'],[10752,'War'],[37,'Western']].map(([id, name]) => ({ id, name }));
const genreNames = (list) => Array.from(list, g => g.name);
const thisYear = new Date().getFullYear();

test('Search genres: the six defaults at first, and with Watch stats off', { skip }, () => {
  assert.deepEqual(genreNames(plugin().p.genres(TMDB_FILM_GENRES, false)), ['Action', 'Comedy', 'Drama', 'Horror', 'Science Fiction', 'Animation']);
  assert.deepEqual(genreNames(plugin().p.genres(TMDB_FILM_GENRES, true)), ['Action', 'Comedy', 'Drama', 'Family', 'Science Fiction', 'Animation']);
  // a little watched (under two hours) changes nothing yet
  assert.deepEqual(genreNames(plugin({ watched: { Romance: { [thisYear]: 3000 } } }).p.genres(TMDB_FILM_GENRES, false))[0], 'Action');
  // Watch stats off: nothing is read
  assert.deepEqual(genreNames(plugin({ watched: 'off' }).p.genres(TMDB_FILM_GENRES, false))[0], 'Action');
});

test('Search genres: their top three lead (stats names from any source), then three fresh ones, the same all day', { skip }, () => {
  const watched = { 'Sci-Fi': { [thisYear]: 9 * 3600 }, Thriller: { [thisYear]: 5 * 3600 }, Mystery: { [thisYear - 1]: 6 * 3600 }, Action: { [thisYear]: 1800 } };
  const { p } = plugin({ watched });
  const day = Date.UTC(2026, 10, 17, 12);
  const g = p.genres(TMDB_FILM_GENRES, false, day);
  assert.deepEqual(genreNames(g).slice(0, 3), ['Science Fiction', 'Thriller', 'Mystery']);
  assert.deepEqual(Array.from(g, x => x.fresh), [false, false, false, true, true, true]);
  // fresh ones: watched under an hour, never their own; ids are Search's own, so each opens
  for (const x of Array.from(g).slice(3)) assert.ok(!['Science Fiction', 'Thriller', 'Mystery'].includes(x.name) && TMDB_FILM_GENRES.some(t => String(t.id) === x.id), x.name);
  assert.equal(new Set(genreNames(g)).size, 6);
  assert.deepEqual(genreNames(p.genres(TMDB_FILM_GENRES, false, day + 3600 * 1000)), genreNames(g), 'the same all day');
  const week = new Set();
  for (let d = 0; d < 7; d++) week.add(genreNames(p.genres(TMDB_FILM_GENRES, false, day + d * 86400000)).slice(3).join());
  assert.ok(week.size > 1, 'and others on other days');
});

test('Search genres: one genre of their own leads and defaults fill in; kids never get Horror, Thriller, Crime or War', { skip }, () => {
  const one = plugin({ watched: { Romance: { [thisYear]: 3 * 3600 } } }).p.genres(TMDB_FILM_GENRES, false, Date.UTC(2026, 0, 1));
  assert.deepEqual(genreNames(one).slice(0, 3), ['Romance', 'Action', 'Comedy']);
  const kids = plugin({ watched: { Horror: { [thisYear]: 20 * 3600 }, Animation: { [thisYear]: 4 * 3600 } } });
  for (let d = 0; d < 10; d++) {
    const g = genreNames(kids.p.genres(TMDB_FILM_GENRES, true, Date.UTC(2026, 0, 1) + d * 86400000));
    assert.equal(g[0], 'Animation');
    assert.equal(g.length, 6);
    assert.ok(!g.some(n => ['Horror', 'Thriller', 'Crime', 'War'].includes(n)), g.join());
  }
});

test('Library search: the whole library, every word, best match first, only what may show', { skip }, async () => {
  const library = [
    { _id: 'tt1', type: 'series', name: 'Breaking Bad', state: { lastWatched: '2026-01-01' } },
    { _id: 'tt2', type: 'movie', name: 'El Camino: A Breaking Bad Movie', state: { lastWatched: '2026-03-01' } },
    { _id: 'tt3', type: 'series', name: 'Bad Sisters', state: { lastWatched: '2026-05-01', video_id: 'tt3:1:4' } },
    { _id: 'tt4', type: 'movie', name: 'Breaking Away', removed: true },
    { _id: 'tt5', type: 'movie', name: 'Breaking Bad Recap', temp: true },
    { _id: 'tt999', type: 'movie', name: 'Breaking Bad: Hidden' },
    { _id: 'tt6', type: 'series', name: 'Amélie', poster: 'https://p/a.jpg' },
    { _id: 'tt7', type: 'series', name: 'Other viewer Breaking Bad' },
  ];
  const { p, calls } = plugin({ library, mine: (id) => id !== 'tt7' });
  const found = async (q) => plain(await p.library(q)).items;
  const r = await found('breaking bad');
  // (the whole name first, then the newest watched; removed, temporary, another viewer's and hidden ones never)
  assert.deepEqual(r.map((i) => i.id), ['tt1', 'tt2']);
  assert.deepEqual(r[0], { id: 'tt1', type: 'series', name: 'Breaking Bad', poster: null, shape: 'poster', watched: false, inLibrary: true, times: 0, started: false, progress: 0, last: Date.parse('2026-01-01'), added: 0 });
  assert.deepEqual((await found('bre ba')).map((i) => i.id), ['tt1', 'tt2']);
  assert.deepEqual((await found('bad')).map((i) => i.id), ['tt3', 'tt2', 'tt1']);
  // (a series' saved episode goes along: opening a split series from Library opens the merged show there)
  assert.deepEqual((await found('bad')).map((i) => i.savedVideoId), ['tt3:1:4', undefined, undefined]);
  // (accents and capitals don't matter)
  assert.deepEqual((await found('AMELIE')).map((i) => [i.id, i.poster]), [['tt6', 'https://p/a.jpg']]);
  assert.deepEqual(await found('dune'), []);
  assert.deepEqual(await found('  '), []);
  assert.equal(calls.length, 0);
});

test('Library search: titles the profile may not see never crowd out one it may', { skip }, async () => {
  const library = Array.from({ length: 250 }, (_, i) => ({ _id: 'tt' + (1000 + i), type: 'movie', name: 'Night ' + i, state: { lastWatched: '2026-02-01' } }));
  library.push({ _id: 'tt5', type: 'movie', name: 'Night Shift', state: { lastWatched: '2020-01-01' } });
  const { p } = plugin({ library, keep: async (list) => list.filter((t) => t.id === 'tt5') });
  assert.deepEqual(plain(await p.library('night')).items.map((i) => i.id), ['tt5']);
  // (and nothing is cut off: the phone orders all of them, A-Z or Most watched)
  const all = plugin({ library, keep: async (list) => list });
  assert.equal(plain(await all.p.library('night')).items.length, 251);
});

test("Library's own list: the whole library with nothing typed, and what its filters and orders need", { skip }, async () => {
  const library = [
    { _id: 'tt1', type: 'movie', name: 'Done', _ctime: '2025-01-01T00:00:00Z', state: { lastWatched: '2026-03-01', timesWatched: 2, flaggedWatched: 1 } },
    { _id: 'tt2', type: 'series', name: 'Halfway', _ctime: '2026-02-01T00:00:00Z', state: { lastWatched: '2026-04-01', timeOffset: 1200000, duration: 4800000, timesWatched: 0 } },
    { _id: 'tt3', type: 'movie', name: 'Untouched', _ctime: '2026-05-01T00:00:00Z', state: {} },
    { _id: 'tt4', type: 'movie', name: 'Gone', removed: true },
    { _id: 'tt999', type: 'movie', name: 'Hidden' },
  ];
  const { p } = plugin({ library });
  assert.equal((await p.library('')).items.length, 0, 'the search itself still needs words');
  const all = plain(await p.library('', true)).items;
  assert.deepEqual(all.map((i) => i.id).sort(), ['tt1', 'tt2', 'tt3']);
  const by = Object.fromEntries(all.map((i) => [i.id, i]));
  assert.deepEqual([by.tt1.watched, by.tt1.started, by.tt1.times], [true, false, 2]);
  assert.deepEqual([by.tt2.watched, by.tt2.started, by.tt2.progress, by.tt1.progress], [false, true, .25, 0]);
  assert.deepEqual([by.tt3.watched, by.tt3.started, by.tt3.last], [false, false, 0]);
  assert.equal(by.tt3.added, Date.parse('2026-05-01T00:00:00Z'));
  assert.equal(by.tt2.last, Date.parse('2026-04-01'));
});

test("Library's own list: another viewer's progress on a shared title is none for this one", { skip }, async () => {
  const library = [
    { _id: 'tt1', type: 'series', name: 'Shared', state: { lastWatched: '2026-04-01', timeOffset: 900000, timesWatched: 3 } },
    { _id: 'tt2', type: 'movie', name: 'Mine', state: { lastWatched: '2026-03-01', timeOffset: 600000 } },
  ];
  // (dx.bi's library per viewer is on; tt1's progress is another viewer's)
  const { p } = plugin({ library, perViewer: true, ownProgress: (item) => item._id !== 'tt1' });
  const by = Object.fromEntries(plain(await p.library('', true)).items.map((i) => [i.id, i]));
  assert.deepEqual([by.tt1.watched, by.tt1.started, by.tt1.last, by.tt1.times], [false, false, 0, 0]);
  assert.deepEqual([by.tt2.started, by.tt2.last], [true, Date.parse('2026-03-01')]);
});

test("Library's own list after a switch of Stremio's profiles: never the last profile's, and an empty one is synced", { skip }, async () => {
  const library = [{ _id: 'tt1', type: 'movie', name: 'Mine', state: {} }];
  const saved = { library_recent: JSON.stringify({ uid: 'old', items: { tt9: {} } }) };
  const localStorage = { getItem: (k) => saved[k] ?? null };
  const viewers = { key: (k) => 'a:' + k, current: () => ({ id: 'a', stremioId: 'new' }) };
  const synced = [];
  const veraStremio = { on: () => true, dispatch: (action, args) => { synced.push([action, args.action]); return true; } };
  let now = 1_000_000;
  const RealDate = Date;
  const FakeDate = class extends RealDate { static now() { return now; } };
  const { p } = plugin({ library, extra: { localStorage, viewers, veraStremio, Date: FakeDate } });
  // (still the last profile's: not shown, nothing asked of Stremio)
  const before = plain(await p.library('', true));
  assert.equal(before.loading, true);
  assert.deepEqual(before.items, []);
  assert.equal(plain(await p.library('the')).loading, true, 'its search box waits too');
  assert.deepEqual(synced, []);
  // (this profile's, empty: Stremio is asked to sync it, once, and it's "loading" for 8 s)
  saved.library_recent = JSON.stringify({ uid: 'new', items: {} });
  assert.equal(plain(await p.library('', true)).loading, true);
  now += 5000;
  assert.equal(plain(await p.library('', true)).loading, true);
  assert.deepEqual(synced, [['Ctx', 'SyncLibraryWithAPI']]);
  // (8 s on and still empty: it says so, and isn't asked again within the minute)
  now += 4000;
  const empty = plain(await p.library('', true));
  assert.equal(empty.loading, undefined);
  assert.equal(synced.length, 1);
  now += 60000;
  assert.equal(plain(await p.library('', true)).loading, true);
  assert.equal(synced.length, 2, 'a minute later it is asked again');
  // (synced: it shows)
  saved.library_recent = JSON.stringify({ uid: 'new', items: { tt1: {} } });
  const after = plain(await p.library('', true));
  assert.equal(after.loading, undefined);
  assert.deepEqual(after.items.map((i) => i.id), ['tt1']);
  assert.equal(after.viewer, 'a', 'every answer says which viewer it is for');
  assert.equal(before.viewer, 'a');
  // (without Stremio's profiles, nothing is held back or asked)
  saved.library_recent = JSON.stringify({ uid: 'old', items: {} });
  const off = plugin({ library, extra: { localStorage, viewers, veraStremio: { on: () => false, dispatch: veraStremio.dispatch } } });
  assert.deepEqual(plain(await off.p.library('', true)).items.map((i) => i.id), ['tt1']);
  assert.equal(synced.length, 2);
});

test("The grid's All · Films · Series take every tap, and Library waits for a profile's titles", () => {
  const kotlin = readFileSync(androidKtPath("VeraSearch.kt"), 'utf8');
  const engineKt = readFileSync(androidKtPath("SearchSessionEngine.kt"), 'utf8');
  const reducerKt = readFileSync(androidKtPath("SearchSessionReducer.kt"), 'utf8');
  const gridUiKt = readFileSync(androidKtPath("SearchGridUi.kt"), 'utf8');
  // (SearchSessionEngine + reduceSearchSession resolve filters authoritatively from state, and @DontMemoize guards every tab/grid handler)
  assert.ok(engineKt.includes('val from = state.filters ?: return'));
  assert.ok(reducerKt.includes('val from = state.filters ?: return SearchTransition(state)'));
  assert.ok(!/::(switchType|leaveList|change|resetGrid)\b/.test(kotlin.replace(/\/\/.*$/gm, '')), 'no kept references to the grid handlers');
  for (const handler of [
    'onType = @DontMemoize { switchType(it) }',
    'onLeave = @DontMemoize { engine.dispatch(SearchSessionAction.LeaveList) }',
    'onFiltersChange = @DontMemoize { engine.dispatch(SearchSessionAction.ApplyFilterSheet(it)) }',
    'onResetGrid = @DontMemoize { engine.dispatch(SearchSessionAction.ResetGrid) }',
  ])
    assert.ok(kotlin.includes(handler), handler);
  assert.ok(gridUiKt.includes('onChange = @DontMemoize { onFiltersChange(it) }'));
  assert.ok(gridUiKt.includes('onReset = @DontMemoize { onResetGrid() }'));
  const library = readFileSync(androidKtPath("VeraLibrary.kt"), 'utf8') + '\n' + readFileSync(androidKtPath("VeraLibraryModel.kt"), 'utf8');
  assert.ok(library.includes('r.optBoolean("loading")'), 'Library waits while the plugin says loading');
  assert.ok(library.includes('next = if (loading) 1_000L else 30_000L'));
  // (titles that arrive later show when Stremio says the library changed, as Stremio's own Library does)
  assert.ok(library.includes('val VERA_LIBRARY_EVENTS = setOf("ProfileSwitched", "LibraryItemsPushedToStorage", "LibraryItemsPulledFromAPI")'));
  assert.ok(library.includes('stremio.engine.events.collect { (event, _) -> if (event in VERA_LIBRARY_EVENTS) stremioSaid.trySend(Unit) }'));
  assert.ok(library.includes('if (kotlinx.coroutines.withTimeoutOrNull(next) { stremioSaid.receive() } != null) delay(300)'));
  assert.equal((library.match(/it != viewer\?\.id/g) || []).length, 2, "another viewer's answer is never shown, in the list or the search box");
});

test('Search grid follows the agreed v2 mockup: the box folds into a magnifier, the title stays the list\'s, no sheet close', () => {
  const readKt = (f) => readFileSync(androidKtPath(f), 'utf8');
  const kotlin = readKt('VeraSearch.kt');
  const headerKt = readKt('VeraSearchHeader.kt');
  const sheetKt = readKt('VeraSearchSheet.kt');
  const reducerKt = readKt('SearchSessionReducer.kt');
  // (the folded bar used to say "Search" with the list's name under it)
  assert.ok(!kotlin.includes('Text("Search", color = Dx.Text'));
  assert.ok(readKt('VeraSearchMemory.kt').includes('internal val SEARCH_GRID_TYPES = listOf("all" to "All", "movie" to "Films", "series" to "Series")'));
  // (the box is SearchScreen's, drawn by SearchTop, first and always)
  assert.ok(headerKt.includes('box?.invoke('));
  assert.ok(reducerKt.includes('SearchSessionAction.LeaveList') && reducerKt.includes('SearchSessionAction.ResetGrid'));
  // (no ✕ in the sheet: a tap outside or a swipe closes it)
  const sheet = sheetKt.slice(sheetKt.indexOf('internal fun SearchSheet('), sheetKt.indexOf('private fun Float.roundToIntSafe()'));
  assert.ok(sheet.length > 0 && !sheet.includes('contentDescription = "Close"'));
  const searchScreen = readFileSync(join((process.env.VERA_ANDROID_BUILD || _veraRepoRoot) || (process.env.VERA_BUILD || _veraRepoRoot) || new URL('../../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/SearchScreen.kt'), 'utf8');
  assert.ok(searchScreen.includes('VeraSearch(stremio, query, { query = it }, onOpen, onPlay, box = veraBox, onDownloads = onDownloads)'));
});

test('REV 96 Studios & Networks: params pass with_companies / with_networks and sides drops movies on TV networks', { skip }, async () => {
  const { p, calls } = plugin({
    results: [{ id: 501, title: 'Moonlight', release_date: '2016-10-21', poster_path: '/m.jpg', vote_average: 7.4, genre_ids: [18] }],
  });
  const d = plain(p.defaults());
  assert.equal(d.company, null);
  assert.equal(d.network, null);

  assert.equal(plain(p.params({ ...d, type: 'movie', company: 41077 }, 1)).with_companies, '41077');
  assert.equal(plain(p.params({ ...d, type: 'series', company: 41077 }, 1)).with_companies, '41077');
  assert.equal(plain(p.params({ ...d, type: 'movie', network: 49 }, 1)).with_networks, undefined);
  assert.equal(plain(p.params({ ...d, type: 'series', network: 49 }, 1)).with_networks, '49');

  const netSides = plain(p.sides({ ...d, type: 'all', network: 49 }));
  assert.equal(netSides[0], null, 'TV-only network never opens a movie discover stream');
  assert.equal(netSides[1].type, 'series');

  const impossible = plain(p.sides({ ...d, type: 'all', network: 49, genres: { 27: 1 } }));
  assert.deepEqual(impossible, [null, null]);
  const emptyBrowse = plain(await p.browse({ type: 'all', network: 49, genres: { 27: 1 } }, 1));
  assert.deepEqual(emptyBrowse.items, []);
  assert.equal(emptyBrowse.more, false);
  assert.equal(emptyBrowse.total, 0);

  const a24 = plain(await p.browse({ type: 'movie', company: 41077 }, 1));
  assert.equal(a24.items.length, 1);
  assert.ok(calls.some((u) => u instanceof URL && u.pathname === '/3/discover/movie' && u.searchParams.get('with_companies') === '41077'));
});

test('REV 174: series hide Talk, News and Soap unless asked for or scoped; films never', { skip }, () => {
  const {p}=plugin();
  const ex=(f)=>String(p.params({...p.defaults(),...f},1).without_genres||'').split(',').filter(Boolean).sort();
  assert.deepEqual(ex({type:'series'}),['10763','10766','10767']);
  assert.deepEqual(ex({type:'anime'}),['10763','10766','10767']);
  assert.deepEqual(ex({type:'movie'}),[]);
  assert.deepEqual(ex({type:'series',genres:{10767:1}}),['10763','10766'],'asked for Talk');
  assert.deepEqual(ex({type:'series',anyGenres:[10766,18]}),['10763','10767'],'a mood asking for Soap');
  assert.deepEqual(ex({type:'series',genres:{27:-1}}),['10763','10766','10767','27']);
  for (const scope of [{network:49},{company:3},{networks:[49]},{companies:[3]},{person:{id:5}}]) assert.deepEqual(ex({type:'series',...scope}),[],JSON.stringify(scope));
});

test('REV 174: Newest needs a few votes; higher floors and maxVotes still win', { skip }, () => {
  const {p}=plugin();
  const g=(f)=>p.params({...p.defaults(),sort:'newest',...f},1)['vote_count.gte'];
  assert.equal(g({type:'movie'}),20);
  assert.equal(g({type:'series'}),10);
  assert.equal(g({type:'movie',rating:7}),50);
  assert.equal(g({type:'movie',maxVotes:12}),12);
  assert.equal(p.params({...p.defaults(),type:'movie'},1)['vote_count.gte'],undefined,'Popular keeps no floor');
});

test('REV 174: Hidden gems browse the catalog gem set under any sort, pinned across pages', { skip }, async () => {
  const urls=[];
  const {p,calls,setFetch}=plugin({extra:{CATALOG_ENDPOINT:'https://cat.test'}});
  const item={media:'movie',tmdbId:77,imdbId:'tt0000077',title:'Gem',year:2015,releaseDate:'2015-01-01',posterPath:'/g.jpg',lang:'en',genreIds:[18],score:820,pop:30,gemScore:700,scores:{}};
  setFetch(async (url)=>{
    const u=new URL(url);
    if (u.host==='cat.test') { urls.push(u); return { ok:true, status:200, json: async()=>({ more:true, gems:true, items:[{...item, tmdbId: 77 + urls.length}] }) }; }
    calls.push(u);
    if (u.pathname.includes('/genre/')) return { ok:true, json: async()=>({ genres: [{ id: 18, name: 'Drama' }] }) };
    if (u.pathname.includes('/external_ids')) return { ok:true, json: async()=>({ imdb_id: 'tt1' }) };
    if (u.pathname.includes('/discover/')) return { ok:true, json: async()=>({ results: [], total_pages: 1, total_results: 0 }) };
    throw new Error('Unexpected network request '+u);
  });
  const gems={type:'movie',gems:true,rating:7,maxVotes:1500,minAgeDays:365,sort:'popular'};
  await p.browse(gems,1);
  assert.equal(urls.at(-1).searchParams.get('sort'),'gem');
  assert.equal(urls.at(-1).searchParams.get('gems'),null);
  await p.browse(gems,2);
  assert.equal(urls.at(-1).searchParams.get('page'),'2','page 2 stays on the catalog');
  await p.browse({...gems,sort:'newest'},1);
  assert.equal(urls.at(-1).searchParams.get('sort'),'newest');
  assert.equal(urls.at(-1).searchParams.get('gems'),'1');
  assert.ok(!calls.some((u)=>u.pathname.includes('/discover/')),'TMDB discover not asked while the catalog answers');
  // without gems, Popular stays on TMDB
  const before=urls.length;
  await p.browse({type:'movie',sort:'popular'},1);
  assert.equal(urls.length,before);
});

test('REV 174 review: a pinned catalog grid stays on the catalog when TMDB goes down; an empty gem answer is no gems', { skip }, async () => {
  const urls=[];
  let answer=(n)=>({ more:true, items:[{media:'movie',tmdbId:90+n,imdbId:'tt00000'+(90+n),title:'Gem',year:2015,releaseDate:'2015-01-01',posterPath:'/g.jpg',backdropPath:'/b.jpg',lang:'en',genreIds:[18],score:820,pop:30,gemScore:700,scores:{}}] });
  const {p,calls,setFetch}=plugin({extra:{CATALOG_ENDPOINT:'https://cat.test'}});
  setFetch(async (url)=>{
    const u=new URL(url);
    if (u.host==='cat.test') { urls.push(u); return { ok:true, status:200, json: async()=>({ gems:true, ...answer(urls.length) }) }; }
    calls.push(u);
    if (u.pathname.includes('/genre/')) return { ok:true, json: async()=>({ genres: [{ id: 18, name: 'Drama' }] }) };
    throw new Error('Unexpected network request '+u);
  });
  const gems={type:'movie',gems:true,rating:7,maxVotes:1500,minAgeDays:365,sort:'popular'};
  await p.browse(gems,1);
  p.tmdbFailedAt=Date.now();
  const r2=await p.browse(gems,2);
  assert.equal(urls.at(-1).searchParams.get('page'),'2','page 2 asks the catalog, not Cinemeta');
  assert.equal(r2.failed,undefined);
  assert.equal(r2.items.length,1);
  p.tmdbFailedAt=0;
  // a successful empty gem answer: zero results, TMDB's discover never asked
  answer=()=>({ more:false, items:[] });
  const r=await p.browse({...gems,sort:'newest'},1);
  assert.deepEqual(Array.from(r.items),[]);
  assert.equal(r.total,0);
  assert.ok(!calls.some((u)=>u.pathname.includes('/discover/')));
  // the Spotlight card reads the same gem set
  answer=(n)=>({ more:false, items:[0,1,2].map((i)=>({media:i?'tv':'movie',tmdbId:300+i,imdbId:'tt00003'+i+'0',title:'G'+i,releaseDate:'2015-01-01',posterPath:'/p.jpg',backdropPath:'/b.jpg',genreIds:[18],score:800,gemScore:600,scores:{}})) });
  const spot=await p.spotlight({type:'all',gems:true,rating:7,maxVotes:1500,minAgeDays:365},6);
  assert.deepEqual(Array.from(spot.items,(t)=>t.id),['tt0000300','tt0000310','tt0000320']);
  assert.deepEqual(Array.from(spot.items,(t)=>t.type),['movie','series','series']);
  assert.equal(urls.at(-1).searchParams.get('media'),'all');
  assert.equal(urls.at(-1).searchParams.get('sort'),'gem');
  assert.ok(!calls.some((u)=>u.pathname.includes('/discover/')||u.pathname.includes('/external_ids')));
});

test('REV 174 review 2: an older Worker that ignores gems=1 is not the gem set; page 1 goes to TMDB', { skip }, async () => {
  const urls=[];
  const {p,calls,setFetch}=plugin({extra:{CATALOG_ENDPOINT:'https://cat.test'}});
  const item={media:'movie',tmdbId:77,imdbId:'tt0000077',title:'Not a gem',year:2015,releaseDate:'2015-01-01',posterPath:'/g.jpg',lang:'en',genreIds:[18],score:820,scores:{}};
  setFetch(async (url)=>{
    const u=new URL(url);
    // (no gems field: an older Worker answering the plain Newest sort)
    if (u.host==='cat.test') { urls.push(u); return { ok:true, status:200, json: async()=>({ more:true, items:[item] }) }; }
    calls.push(u);
    if (u.pathname.includes('/genre/')) return { ok:true, json: async()=>({ genres: [{ id: 18, name: 'Drama' }] }) };
    if (u.pathname.includes('/discover/')) return { ok:true, json: async()=>({ results: [], total_pages: 1, total_results: 0 }) };
    throw new Error('Unexpected network request '+u);
  });
  const gems={type:'movie',gems:true,rating:7,maxVotes:1500,minAgeDays:365,sort:'newest'};
  const r=await p.browse(gems,1);
  assert.equal(urls.at(-1).searchParams.get('gems'),'1');
  assert.ok(calls.some((u)=>u.pathname.includes('/discover/')),'falls back to TMDB discover');
  assert.ok(!Array.from(r.items).some((t)=>t.id==='tt0000077'),'the non-gem row is never shown');
  assert.equal(Array.from(p.browseSources.values()).at(-1),'tmdb','not pinned to the catalog');
  // sort=gem needs no echo: every catalog Worker sorts by gem score only over the gem set
  const before=urls.length;
  await p.browse({...gems,sort:'popular'},1);
  assert.equal(urls.length,before+1);
  assert.equal(urls.at(-1).searchParams.get('sort'),'gem');
  assert.equal(Array.from(p.browseSources.values()).at(-1),'catalog','sort=gem pins as before');
});

test('REV 174 review 2: a pinned page 2 stays on the catalog without a TMDB key; a failed page 1 with TMDB down uses Cinemeta', { skip }, async () => {
  const cinemeta={transportUrl:'https://example.org/manifest.json',manifest:{id:'com.linvo.cinemeta',name:'Cinemeta',catalogs:[{id:'top',type:'movie',extra:[{name:'skip'}]}]}};
  // (a fresh plugin each time: a failed catalog request starts the client's cooldown)
  const make=()=>{
    const urls=[], st={fail:false};
    const h=plugin({addons:[cinemeta],extra:{CATALOG_ENDPOINT:'https://cat.test'}});
    h.setFetch(async (url)=>{
      const u=new URL(url);
      if (u.host==='cat.test') { urls.push(u); if (st.fail) return { ok:false, status:503, json: async()=>({}) }; return { ok:true, status:200, json: async()=>({ more:true, gems:true, items:[{media:'movie',tmdbId:90+urls.length,imdbId:'tt00000'+(90+urls.length),title:'Gem',year:2015,releaseDate:'2015-01-01',posterPath:'/g.jpg',lang:'en',genreIds:[18],score:820,scores:{}}] }) }; }
      h.calls.push(u);
      if (u.pathname.includes('/genre/')) return { ok:true, json: async()=>({ genres: [{ id: 18, name: 'Drama' }] }) };
      if (u.pathname.includes('/catalog/')) return { ok:true, json: async()=>({ metas:[{ id:'tt5', type:'movie', name:'From Cinemeta' }] }) };
      throw new Error('Unexpected network request '+u);
    });
    return {...h,urls,st};
  };
  const gems={type:'movie',gems:true,rating:7,maxVotes:1500,minAgeDays:365,sort:'popular'};
  const a=make();
  await a.p.browse(gems,1);
  a.setKey('');
  const r2=await a.p.browse(gems,2);
  assert.equal(a.urls.at(-1).searchParams.get('page'),'2','page 2 asks the catalog');
  assert.equal(r2.failed,undefined);
  assert.equal(r2.items.length,1);
  assert.ok(!a.calls.some((u)=>u.pathname.includes('/catalog/')),'Cinemeta never mixed into a pinned grid');
  // a pinned page 3 that fails shows Retry instead of switching sources
  a.setKey('test-only');
  a.st.fail=true;
  const n=a.calls.length;
  const f3=await a.p.browse(gems,3);
  assert.ok(f3.failed,'Retry shown');
  assert.equal(a.calls.slice(n).filter((u)=>u.pathname.includes('/catalog/')||u.pathname.includes('/discover/')).length,0);
  // page 1: the catalog request fails and TMDB is down, so the installed catalogs answer
  const b=make();
  b.st.fail=true;
  b.p.tmdbFailedAt=Date.now();
  const r=await b.p.browse(gems,1);
  assert.equal(b.urls.length,1,'the catalog was asked first');
  assert.equal(r.failed,undefined);
  assert.deepEqual(Array.from(r.items,(t)=>t.id),['tt5']);
});

test('REV 175 review 5: a catalog grid keeps its source through a detour to another grid and Back', { skip }, async () => {
  const urls=[];
  const {p,calls,setFetch}=plugin({extra:{CATALOG_ENDPOINT:'https://cat.test'}});
  setFetch(async (url)=>{
    const u=new URL(url);
    if (u.host==='cat.test') { urls.push(u); return { ok:true, status:200, json: async()=>({ more:true, gems:true, items:[{media:'movie',tmdbId:90+urls.length,imdbId:'tt00000'+(90+urls.length),title:'Gem',year:2015,releaseDate:'2015-01-01',posterPath:'/g.jpg',lang:'en',genreIds:[18],score:820,scores:{}}] }) }; }
    calls.push(u);
    if (u.pathname.includes('/genre/')) return { ok:true, json: async()=>({ genres: [{ id: 18, name: 'Drama' }] }) };
    if (u.pathname.includes('/discover/')) return { ok:true, json: async()=>({ results: [{ id: 5, title: 'From TMDB', release_date: '2020-01-01', poster_path: '/t.jpg', genre_ids: [18], vote_average: 7, vote_count: 900, popularity: 9 }], total_pages: 3, total_results: 60 }) };
    if (u.pathname.includes('/external_ids')) return { ok:true, json: async()=>({ imdb_id: 'tt0000005' }) };
    if (u.pathname.includes('/person/')) return { ok:true, json: async()=>({ cast: [{ id: 5, title: 'From TMDB', media_type: 'movie', release_date: '2020-01-01', poster_path: '/t.jpg', genre_ids: [18], vote_average: 7, vote_count: 900, popularity: 9 }], crew: [] }) };
    throw new Error('Unexpected network request '+u);
  });
  const gems={type:'movie',gems:true,rating:7,maxVotes:1500,minAgeDays:365,sort:'popular'};
  await p.browse(gems,1);
  // (a cast name's grid in between: TMDB answers its page 1)
  await p.browse({type:'movie',sort:'votes',person:{id:31,name:'Someone'}},1);
  assert.ok(calls.some((u)=>!u.pathname.includes('/genre/')),'the detour asked TMDB');
  assert.equal(Array.from(p.browseSources.values()).at(-1),'tmdb','the detour pinned its own grid');
  const tmdbAsked=()=>calls.filter((u)=>!u.pathname.includes('/genre/')).length;
  const before=urls.length, tmdbBefore=tmdbAsked();
  const r2=await p.browse(gems,2);
  assert.equal(urls.length,before+1,'page 2 asks the catalog');
  assert.equal(urls.at(-1).searchParams.get('page'),'2');
  assert.equal(tmdbAsked(),tmdbBefore,'never TMDB');
  assert.equal(r2.failed,undefined);
  // the same with TMDB failing a moment ago: still the catalog, never the installed catalogs
  p.tmdbFailedAt=Date.now();
  await p.browse(gems,3);
  assert.equal(urls.at(-1).searchParams.get('page'),'3');
});

test('REV 175 review 5: removing the TMDB key part way through a TMDB grid asks for it, never switches to the installed catalogs', { skip }, async () => {
  const cinemeta={transportUrl:'https://example.org/manifest.json',manifest:{id:'com.linvo.cinemeta',name:'Cinemeta',catalogs:[{id:'top',type:'movie',extra:[{name:'skip'}]}]}};
  const {p,calls,setFetch,setKey}=plugin({addons:[cinemeta]});
  setFetch(async (url)=>{
    const u=new URL(url);
    calls.push(u);
    if (u.pathname.includes('/genre/')) return { ok:true, json: async()=>({ genres: [{ id: 18, name: 'Drama' }] }) };
    if (u.pathname.includes('/discover/')) return { ok:true, json: async()=>({ results: [{ id: 5, title: 'From TMDB', release_date: '2020-01-01', poster_path: '/t.jpg', genre_ids: [18], vote_average: 7, vote_count: 900, popularity: 9 }], total_pages: 3, total_results: 60 }) };
    if (u.pathname.includes('/external_ids')) return { ok:true, json: async()=>({ imdb_id: 'tt0000005' }) };
    if (u.pathname.includes('/catalog/')) return { ok:true, json: async()=>({ metas:[{ id:'tt6', type:'movie', name:'From Cinemeta' }] }) };
    throw new Error('Unexpected network request '+u);
  });
  const grid={type:'movie',sort:'votes'};
  await p.browse(grid,1);
  setKey('');
  const r2=await p.browse(grid,2);
  assert.equal(r2.needsTmdb,true);
  assert.ok(!calls.some((u)=>u.pathname.includes('/catalog/')),'Cinemeta never mixed in');
  // a new grid's page 1 without the key is the installed catalogs, as before
  const r1=await p.browse({type:'movie',sort:'popular'},1);
  assert.equal(r1.needsTmdb,undefined);
});

test('REV 174 review 3: a pinned studio grid goes on without a TMDB key; other keyless scoped grids still ask for one', { skip }, async () => {
  const urls=[];
  const {p,calls,setFetch,setKey}=plugin({extra:{CATALOG_ENDPOINT:'https://cat.test'}});
  setFetch(async (url)=>{
    const u=new URL(url);
    if (u.host==='cat.test') { urls.push(u); return { ok:true, status:200, json: async()=>({ more:true, items:[{media:'movie',tmdbId:90+urls.length,imdbId:'tt00000'+(90+urls.length),title:'A24 film',year:2015,releaseDate:'2015-01-01',posterPath:'/g.jpg',lang:'en',genreIds:[18],score:820,scores:{}}] }) }; }
    calls.push(u);
    if (u.pathname.includes('/genre/')) return { ok:true, json: async()=>({ genres: [{ id: 18, name: 'Drama' }] }) };
    if (u.pathname==='/3/search/company') return { ok:true, json: async()=>({ results:[{ id:41077, name:'A24' }] }) };
    throw new Error('Unexpected network request '+u);
  });
  // by id
  const studio={type:'movie',sort:'rated',company:41077};
  await p.browse(studio,1);
  setKey('');
  const r2=await p.browse(studio,2);
  assert.equal(r2.needsTmdb,undefined);
  assert.equal(r2.items.length,1);
  assert.equal(urls.at(-1).searchParams.get('company'),'41077');
  assert.equal(urls.at(-1).searchParams.get('page'),'2');
  // another studio's page 2 (not the pinned grid) still asks for the key, and so does a network grid's page 1
  assert.equal((await p.browse({...studio,company:3},2)).needsTmdb,true);
  assert.equal((await p.browse({type:'series',sort:'rated',network:49},1)).needsTmdb,true);
  // by name (TVDB's studios): page 1 resolves the company, page 2 reuses it without the key
  setKey('test-only');
  const named={type:'movie',sort:'rated',brandLookup:{name:'A24',kind:'company'}};
  await p.browse(named,1);
  assert.equal(urls.at(-1).searchParams.get('company'),'41077');
  setKey('');
  const n=calls.length;
  const n2=await p.browse(named,2);
  assert.equal(n2.needsTmdb,undefined);
  assert.equal(n2.items.length,1);
  assert.equal(calls.length,n,'no TMDB request without the key');
  assert.equal((await p.browse({...named,brandLookup:{name:'Neon',kind:'company'}},2)).needsTmdb,true,'a studio never looked up still needs the key');
});

test('REV 174 review 4: a keyless studio whose name lookup missed asks for the key even while another grid is pinned', { skip }, async () => {
  const {p,calls,setFetch,setKey}=plugin({extra:{CATALOG_ENDPOINT:'https://cat.test'}});
  setFetch(async (url)=>{
    const u=new URL(url);
    if (u.host==='cat.test') return { ok:true, status:200, json: async()=>({ more:true, items:[{media:'movie',tmdbId:91,imdbId:'tt0000091',title:'A24 film',year:2015,releaseDate:'2015-01-01',posterPath:'/g.jpg',lang:'en',genreIds:[18],score:820,scores:{}}] }) };
    calls.push(u);
    if (u.pathname.includes('/genre/')) return { ok:true, json: async()=>({ genres: [{ id: 18, name: 'Drama' }] }) };
    if (u.pathname==='/3/search/company') return { ok:true, json: async()=>({ results:[] }) };
    if (u.pathname.startsWith('/3/discover/')) return { ok:true, json: async()=>({ page:1, total_pages:1, total_results:0, results:[] }) };
    throw new Error('Unexpected network request '+u);
  });
  // with the key, "Nobody Films" is looked up and not found (a cached miss)
  const missed={type:'movie',sort:'rated',brandLookup:{name:'Nobody Films',kind:'company'}};
  await p.browse(missed,1);
  // an unrelated studio grid is then pinned to the catalog
  await p.browse({type:'movie',sort:'rated',company:41077},1);
  setKey('');
  const n=calls.length;
  const r=await p.browse(missed,2);
  assert.equal(r.needsTmdb,true,'not an empty success');
  assert.equal(calls.length,n,'no TMDB request without the key');
});

test('REV 174 review 3: Retry on a failed pinned catalog page asks again during the cooldown and names the catalog', { skip }, async () => {
  const urls=[];
  let fail=false;
  const {p,setFetch}=plugin({extra:{CATALOG_ENDPOINT:'https://cat.test'}});
  setFetch(async (url)=>{
    const u=new URL(url);
    if (u.host==='cat.test') { urls.push(u); if (fail) return { ok:false, status:503, json: async()=>({}) }; return { ok:true, status:200, json: async()=>({ more:true, gems:true, items:[{media:'movie',tmdbId:90+urls.length,imdbId:'tt00000'+(90+urls.length),title:'Gem',year:2015,releaseDate:'2015-01-01',posterPath:'/g.jpg',lang:'en',genreIds:[18],score:820,scores:{}}] }) }; }
    if (u.pathname.includes('/genre/')) return { ok:true, json: async()=>({ genres: [{ id: 18, name: 'Drama' }] }) };
    throw new Error('Unexpected network request '+u);
  });
  const gems={type:'movie',gems:true,rating:7,maxVotes:1500,minAgeDays:365,sort:'popular'};
  await p.browse(gems,1);
  fail=true;
  const f2=await p.browse(gems,2);
  assert.equal(f2.failed,"Vera's catalog could not be reached. Try again.");
  // the Worker recovers within the 60 s cooldown; Retry really asks it
  fail=false;
  const before=urls.length;
  const r2=await p.browse(gems,2);
  assert.equal(urls.length,before+1,'Retry sent a request');
  assert.equal(r2.failed,undefined);
  assert.equal(r2.items.length,1);
});

test('REV 174 review: Hidden gems keep their age floor with Include unreleased on', { skip }, () => {
  const {p}=plugin();
  const latest=new Date(Date.now()-365*86400000).toISOString().slice(0,10);
  assert.equal(p.params({...p.defaults(),type:'movie',gems:true,minAgeDays:365,unreleased:true},1)['primary_release_date.lte'],latest);
  assert.equal(p.params({...p.defaults(),type:'series',gems:true,minAgeDays:365,unreleased:true},1)['first_air_date.lte'],latest);
  assert.equal(p.params({...p.defaults(),type:'movie',minAgeDays:365,unreleased:true},1)['primary_release_date.lte'],undefined,'not a gems list: unreleased wins as before');
});

test('collections edge-case pass: post-viewer windowing preserves kids items, canonical tmdbCol pins sequels, keyless /v1/franchise works, tvdbKey change invalidates moreCache, and Pass 1 upgrades via catalog anchor', { skip }, async () => {
  // 1. Post-viewer windowing: 30-item franchise where only indices 0, 27, 29 are kids-safe (current at 29)
  {
    const items = Array.from({ length: 30 }, (_, i) => ({
      imdbId: `tt300${String(i).padStart(4, '0')}`,
      type: 'movie',
      tmdbId: 3000 + i,
      title: `Entry ${i}`,
      year: 1995 + i,
      releaseDate: `${1995 + i}-05-01`,
      posterPath: `/e${i}.jpg`,
      tmdbCol: (i === 0 || i === 1 || i === 29) ? 'tmdb_col:direct' : null,
    }));
    const kidsAllowed = new Set(['tt3000000', 'tt3000027', 'tt3000029']);
    let kidsMode = true;
    const { p, reco } = plugin({
      keep: async (list) => (kidsMode ? list.filter((x) => kidsAllowed.has(x.id)) : list),
      extra: {
        veraCatalog: {
          fetchFranchise: async () => ({ collectionId: 'tvdb:300', name: 'Big Franchise', items }),
          fetchNeighbors: async () => [],
          fetchNeighborLists: async () => ({ neighbors: [], semantic: [] }),
        },
      },
    });
    // Keyless call works via /v1/franchise and filters BEFORE 24-item windowing -> keeps all 3 kids-safe entries!
    p.moreCache?.clear?.();
    const keylessCtx = plugin({
      key: '',
      keep: async (list) => (kidsMode ? list.filter((x) => kidsAllowed.has(x.id)) : list),
    });
    keylessCtx.reco.catalog.fetchFranchise = async () => ({ collectionId: 'tvdb:300', name: 'Big Franchise', items });
    const kidsAns = plain(await keylessCtx.p.more('movie', 'tt3000029'));
    assert.equal(kidsAns.tmdb, false, 'keyless call still reports tmdb:false');
    assert.equal(kidsAns.collection.name, 'Big Franchise');
    assert.deepEqual(kidsAns.collection.items.map((x) => x.id), ['tt3000000', 'tt3000027', 'tt3000029'], 'post-viewer windowing keeps scattered kids-safe entries');

    // Non-kids call on the same 30-item canonical franchise windows to 24 AND pins same-tmdbCol direct sequels (index 0 & 1)!
    kidsMode = false;
    const adultAns = plain(await keylessCtx.p.more('movie', 'tt3000029'));
    assert.equal(adultAns.collection.items.length, 24);
    assert.ok(adultAns.collection.items.some((x) => x.id === 'tt3000000'), 'direct tmdbCol sequel at index 0 pinned');
    assert.ok(adultAns.collection.items.some((x) => x.id === 'tt3000001'), 'direct tmdbCol sequel at index 1 pinned');
    assert.ok(adultAns.collection.items.some((x) => x.id === 'tt3000029' && x.current), 'current item pinned');

    // buildCollection with requireCurrent rejects collections missing the active title
    assert.equal(
      reco.moreLike.buildCollection('Bad List', 'movie', 'tt9999999', '2026-12-14', [
        { id: 'tt3000000', type: 'movie', name: 'A', releaseDate: '2020-01-01' },
        { id: 'tt3000001', type: 'movie', name: 'B', releaseDate: '2021-01-01' },
      ], 24, null, { requireCurrent: true }),
      null,
    );
  }

  // 2. Changing tvdbKey invalidates moreCache immediately (no permanent collection:null poisoning)
  {
    let curTvdbKey = 'bad-key';
    let tvdbLoginCalls = 0;
    const { p, setFetch, reco } = plugin();
    reco.catalog.fetchFranchise = async () => null;
    reco.catalog.fetchNeighbors = async () => [];
    reco.catalog.fetchNeighborLists = async () => ({ neighbors: [], semantic: [] });
    reco.tags.tvdbKey = () => curTvdbKey;
    reco.tags.tvdbJwt = async () => {
      tvdbLoginCalls++;
      if (curTvdbKey === 'bad-key') return { token: null, refused: true };
      return { token: 'good-jwt', refused: false };
    };
    reco.tags.tvdbFetch = async (url) => {
      if (String(url).includes('/search/remoteid/tt1111111')) return { ok: true, status: 200, json: async () => ({ data: [{ series: { id: 10 } }] }) };
      if (String(url).includes('/series/10/extended')) return { ok: true, status: 200, json: async () => ({ data: { id: 10, name: 'Show One', firstAired: '2020-01-01', lists: [{ id: 77, name: 'Show Franchise', isOfficial: true }] } }) };
      if (String(url).includes('/lists/77/extended')) return { ok: true, status: 200, json: async () => ({ data: { id: 77, name: 'Show Franchise', entities: [{ seriesId: 10, order: 1 }, { seriesId: 11, order: 2 }] } }) };
      if (String(url).includes('/series/11/extended')) return { ok: true, status: 200, json: async () => ({ data: { id: 11, name: 'Show Two', firstAired: '2022-01-01', remoteIds: [{ type: 2, id: 'tt2222222' }] } }) };
      return { ok: false, status: 404, json: async () => ({}) };
    };
    setFetch(async (url) => {
      const u = new URL(url);
      if (u.pathname === '/3/find/tt1111111') return { ok: true, json: async () => ({ tv_results: [{ id: 101 }], movie_results: [] }) };
      if (u.pathname === '/3/find/tt2222222') return { ok: true, json: async () => ({ tv_results: [{ id: 102, name: 'Show Two', first_air_date: '2022-01-01', poster_path: '/s2.jpg' }], movie_results: [] }) };
      if (u.pathname === '/3/tv/101') return { ok: true, json: async () => ({ id: 101, name: 'Show One', first_air_date: '2020-01-01', poster_path: '/s1.jpg', genres: [{ id: 18 }], created_by: [], keywords: { results: [] }, credits: { crew: [] }, recommendations: { results: [] }, similar: { results: [] } }) };
      if (u.pathname === '/3/tv/101/videos') return { ok: true, json: async () => ({ results: [] }) };
      return { ok: true, json: async () => ({ results: [] }) };
    });
    const r1 = plain(await p.more('series', 'tt1111111'));
    assert.equal(r1.collection, undefined, 'bad TVDB key yields no collection');
    curTvdbKey = 'good-key';
    const r2 = plain(await p.more('series', 'tt1111111'));
    assert.equal(r2.collection.name, 'Show Franchise', 'fixing tvdbKey invalidates moreCache immediately');
    assert.deepEqual(r2.collection.items.map((x) => x.id), ['tt1111111', 'tt2222222']);
    assert.equal(tvdbLoginCalls, 2);
  }

  // 3. Series Pass 1 upgrades an unlisted spinoff via anchor's /v1/franchise even with NO TVDB key
  {
    const { p, setFetch, reco } = plugin();
    reco.catalog.fetchFranchise = async (id) => (id === 'tt0417299'
      ? {
          collectionId: 'tvdb:8116',
          name: 'Avatar: The Last Airbender Franchise',
          items: [
            { imdbId: 'tt0417299', type: 'series', tmdbId: 246, title: 'Avatar: The Last Airbender', releaseDate: '2005-02-21', posterPath: '/atla.jpg' },
            { imdbId: 'tt1695360', type: 'series', tmdbId: 33880, title: 'The Legend of Korra', releaseDate: '2012-04-14', posterPath: '/korra.jpg' },
          ],
        }
      : null);
    reco.catalog.fetchNeighbors = async () => [];
    reco.catalog.fetchNeighborLists = async () => ({ neighbors: [], semantic: [] });
    reco.tags.tvdbKey = () => '';
    setFetch(async (url) => {
      const u = new URL(url);
      if (u.pathname === '/3/find/tt9990099') return { ok: true, json: async () => ({ tv_results: [{ id: 9990 }], movie_results: [] }) };
      if (u.pathname === '/3/tv/9990') return { ok: true, json: async () => ({ id: 9990, name: 'Avatar: New Dawn', first_air_date: '2027-01-01', poster_path: '/nd.jpg', genres: [{ id: 16 }], created_by: [{ id: 11 }], keywords: { results: [] }, credits: { crew: [] }, recommendations: { results: [] }, similar: { results: [] } }) };
      if (u.pathname === '/3/tv/246') return { ok: true, json: async () => ({ id: 246, name: 'Avatar: The Last Airbender', first_air_date: '2005-02-21', created_by: [{ id: 11 }] }) };
      if (u.pathname === '/3/person/11/tv_credits') return { ok: true, json: async () => ({ crew: [{ id: 246, name: 'Avatar: The Last Airbender', first_air_date: '2005-02-21', poster_path: '/atla.jpg', genre_ids: [16], job: 'Creator' }] }) };
      if (u.pathname === '/3/tv/246/external_ids') return { ok: true, json: async () => ({ imdb_id: 'tt0417299' }) };
      if (u.pathname === '/3/tv/9990/videos') return { ok: true, json: async () => ({ results: [] }) };
      return { ok: true, json: async () => ({ results: [] }) };
    });
    const ans = plain(await p.more('series', 'tt9990099'));
    assert.equal(ans.collection.name, 'Avatar: The Last Airbender Franchise', 'adopted anchor canonical /v1/franchise without TVDB key');
    assert.deepEqual(ans.collection.items.map((x) => x.id), ['tt0417299', 'tt1695360', 'tt9990099']);
  }
});
