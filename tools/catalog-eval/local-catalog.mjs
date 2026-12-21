// The frozen sample as a local catalog: D1's own schema in SQLite, filled from data/sample.jsonl.gz.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { encodeGenreMask, encodeSubgenreMasks, parseTitleId } from "../catalog-shared/taxonomy.mjs";
import { createD1Mock } from "../catalog-worker/d1-mock.mjs";

export function readSample(url = new URL("./data/sample.jsonl.gz", import.meta.url)) {
  const text = gunzipSync(readFileSync(url)).toString("utf8");
  const manifest = JSON.parse(readFileSync(new URL("./sample.manifest.json", url), "utf8"));
  if (createHash("sha256").update(text).digest("hex") !== manifest.sha256) throw new Error("The sample isn't the one its manifest describes.");
  return { version: manifest.catalogVersion, rows: text.trim().split("\n").map((line) => JSON.parse(line)) };
}

/** The names the catalog keeps as a title's makers: a film's directors or a series' creators, at most four. */
const makersOf = (t) => [...new Set(t.people.filter(([, , role]) => role === (t.media === "tv" ? "creator" : "director"))
  .sort((a, b) => a[3] - b[3]).map(([, name]) => name))].slice(0, 4);

const scaled = (score, by) => (score && score.r != null ? Math.round(score.r * by) : null);

/** The D1 mock, filled; its `.db` is the SQLite file the vector job reads as `catalog.sqlite`. */
export function localCatalog({ version, rows }, path = ":memory:") {
  const d1 = createD1Mock(path);
  const { db } = d1;
  const putTag = db.prepare("INSERT INTO title_tags (title_pk, tag, source, weight, title_score) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING");
  const putPerson = db.prepare("INSERT INTO title_people (title_pk, person_id, name, role, ord) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING");
  let put = null;
  db.exec("BEGIN");
  for (const t of rows) {
    const { pk } = parseTitleId(t.catalogId);
    const { lo, hi } = encodeSubgenreMasks(t.subgenres);
    const { imdb, tmdb, al, tvmaze } = t.scores;
    const values = {
      pk, id: t.catalogId, media: t.media, tmdb_id: t.tmdbId, imdb_id: t.imdbId, anilist_id: t.anilistId, title: t.title,
      orig_title: t.origTitle, year: t.year, decade: t.year ? Math.floor(t.year / 10) * 10 : null, release_date: t.releaseDate,
      runtime: t.runtime, lang: t.lang, country: t.country, poster_path: t.poster ? `/${t.media}-${t.tmdbId}.jpg` : null,
      overview: t.overview, cert: t.cert, age_rating: t.ageRating,
      // The public answer has no kids_blocked: whatever isn't kids-safe counts as blocked, the strict reading.
      unrated_kids_safe: t.kidsSafe && t.ageRating == null ? 1 : 0, kids_safe: t.kidsSafe ? 1 : 0, kids_blocked: t.kidsSafe ? 0 : 1,
      is_anime: t.isAnime ? 1 : 0, genre_mask: encodeGenreMask(t.genreIds), subgenre_lo: lo, subgenre_hi: hi,
      source_material: t.sourceMaterial, genre_ids: JSON.stringify(t.genreIds), kw_ids: JSON.stringify(t.kwIds), creators_json: JSON.stringify(makersOf(t)),
      imdb_r: scaled(imdb, 100), imdb_v: imdb?.v ?? null, tmdb_r: scaled(tmdb, 100), tmdb_v: tmdb?.v ?? null,
      al_r: scaled(al, 10), al_v: al?.v ?? null, tvmaze_r: scaled(tvmaze, 100),
      score: t.score, score_conf: t.scoreConf, source_count: t.sourceCount, pop: t.pop, gem_score: t.gemScore,
      total_runtime: t.series?.totalRuntime ?? null, collection_id: t.collectionId, net: t.net, net_id: t.netId,
      tags_text: [...new Set([...t.richTags.map(([tag]) => tag), ...t.subgenres])].join(" "), meta_hash: "", score_hash: "", updated_at: 0,
    };
    const cols = Object.keys(values);
    put ??= db.prepare(`INSERT INTO titles (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
    put.run(...cols.map((c) => values[c] ?? null));
    for (const [tag, source, weight] of t.richTags) putTag.run(pk, tag, source, weight, t.score);
    for (const sub of t.subgenres) putTag.run(pk, `sub:${sub}`, "compiled", 100, t.score);
    for (const kw of t.kwIds.slice(0, 12)) putTag.run(pk, `kw:${kw}`, "tmdb_kw", 90, t.score);
    for (const [id, name, role, ord] of t.people) putPerson.run(pk, id, name, role, ord);
  }
  db.prepare("INSERT INTO meta (key, value) VALUES ('catalog_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(version);
  db.exec("COMMIT");
  return d1;
}
