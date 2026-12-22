-- Vera Pre-Pooled Multi-DB Catalog Schema (Cloudflare D1 / SQLite)
-- Build-once schema covering Layers 1, 2, and 3 (multi-DB scores, cross-DB subgenres,
-- series episode intelligence, franchises, people/brands, awards, and FTS5 fallback).
--
-- Key invariants enforced here:
--   1. Deterministic integer PK `pk = tmdb_id * 2 + (media === 'tv' ? 1 : 0)` so external-content
--      FTS5 `content_rowid='pk'` stays identical between local SQLite builds and Cloudflare D1.
--   2. FTS5 triggers fire ONLY on INSERT, DELETE, and UPDATE OF title, orig_title, tags_text
--      (score-only deltas touch ZERO FTS5 rows and ZERO child tables).
--   3. Adult/general B-tree indexes never place `kids_safe` in column 2; kids/anime/series
--      use partial indexes for fast, low-rows_read queries under D1 Free & Paid limits.

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- How many Mood descriptions were embedded on each day (UTC), for VECTOR_DAILY_CAP. The builder never touches it.
CREATE TABLE IF NOT EXISTS vector_spend (
  day TEXT PRIMARY KEY,
  n INTEGER NOT NULL
);
-- Per-IP daily share of Mood embeddings (hashed IP), preventing one IP from exhausting VECTOR_DAILY_CAP.
CREATE TABLE IF NOT EXISTS vector_ip_spend (
  day TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, ip_hash)
);

CREATE TABLE IF NOT EXISTS titles (
  pk INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  media TEXT NOT NULL CHECK(media IN ('movie', 'tv')),
  tmdb_id INTEGER NOT NULL,
  imdb_id TEXT,
  anilist_id INTEGER,
  tvdb_id INTEGER,
  tvmaze_id INTEGER,
  mal_id INTEGER,
  title TEXT NOT NULL,
  orig_title TEXT,
  year INTEGER,
  decade INTEGER,
  release_date TEXT,
  digital_date TEXT,
  theatrical_confirmed INTEGER NOT NULL DEFAULT 0,
  runtime INTEGER,
  lang TEXT,
  country TEXT,
  poster_path TEXT,
  backdrop_path TEXT,
  overview TEXT,
  cert TEXT,
  age_rating INTEGER,
  unrated_kids_safe INTEGER NOT NULL DEFAULT 0,
  kids_safe INTEGER NOT NULL DEFAULT 0,
  kids_blocked INTEGER NOT NULL DEFAULT 0,
  is_anime INTEGER NOT NULL DEFAULT 0,
  is_adult INTEGER NOT NULL DEFAULT 0,
  genre_mask INTEGER NOT NULL DEFAULT 0,
  subgenre_lo INTEGER NOT NULL DEFAULT 0,
  subgenre_hi INTEGER NOT NULL DEFAULT 0,
  awards_mask INTEGER NOT NULL DEFAULT 0,
  source_material TEXT,
  genre_ids TEXT NOT NULL DEFAULT '[]',
  kw_ids TEXT NOT NULL DEFAULT '[]',
  imdb_r INTEGER,
  imdb_v INTEGER,
  tmdb_r INTEGER,
  tmdb_v INTEGER,
  al_r INTEGER,
  al_v INTEGER,
  tvmaze_r INTEGER,
  rt_critic INTEGER,
  rt_audience INTEGER,
  metacritic INTEGER,
  score INTEGER NOT NULL DEFAULT 0,
  score_conf INTEGER NOT NULL DEFAULT 0,
  source_count INTEGER NOT NULL DEFAULT 0,
  pop INTEGER NOT NULL DEFAULT 0,
  gem_score INTEGER NOT NULL DEFAULT 0,
  status TEXT,
  seasons INTEGER,
  episodes INTEGER,
  total_runtime INTEGER,
  ep_avg INTEGER,
  ep_consistency INTEGER,
  ep_trend INTEGER,
  collection_id TEXT,
  net TEXT,
  net_id INTEGER,
  tags_text TEXT NOT NULL DEFAULT '',
  creators_json TEXT NOT NULL DEFAULT '[]',
  meta_hash TEXT NOT NULL,
  score_hash TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(media, tmdb_id)
);

-- Lookup indexes
CREATE INDEX IF NOT EXISTS idx_titles_imdb ON titles(imdb_id) WHERE imdb_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_titles_collection ON titles(collection_id) WHERE collection_id IS NOT NULL;

-- General / adult sort indexes (never gated by kids_safe in column 2)
CREATE INDEX IF NOT EXISTS idx_titles_score ON titles(score DESC, pk);
CREATE INDEX IF NOT EXISTS idx_titles_media_score ON titles(media, score DESC, pk);
CREATE INDEX IF NOT EXISTS idx_titles_gem ON titles(gem_score DESC, pk);
-- Highest Rated key (score + 3 per award ceremony, at most 9; CatalogScoringSpec.lean ratedKey). The expression
-- must match the Worker's RATED_KEY_SQL token for token or SQLite won't use these indexes (a test checks it).
CREATE INDEX IF NOT EXISTS idx_titles_rated ON titles((score + 3 * MIN(3, ((awards_mask & 3) != 0) + ((awards_mask & 12) != 0) + ((awards_mask & 16) != 0) + ((awards_mask & 32) != 0) + ((awards_mask & 64) != 0) + ((awards_mask & 128) != 0) + ((awards_mask & 256) != 0) + ((awards_mask & 512) != 0) + ((awards_mask & 1024) != 0))) DESC, score DESC, score_conf DESC, pk DESC);
CREATE INDEX IF NOT EXISTS idx_titles_media_rated ON titles(media, (score + 3 * MIN(3, ((awards_mask & 3) != 0) + ((awards_mask & 12) != 0) + ((awards_mask & 16) != 0) + ((awards_mask & 32) != 0) + ((awards_mask & 64) != 0) + ((awards_mask & 128) != 0) + ((awards_mask & 256) != 0) + ((awards_mask & 512) != 0) + ((awards_mask & 1024) != 0))) DESC, score DESC, score_conf DESC, pk DESC);
CREATE INDEX IF NOT EXISTS idx_titles_media_gem ON titles(media, gem_score DESC, pk);
CREATE INDEX IF NOT EXISTS idx_titles_pop ON titles(pop DESC, pk);
CREATE INDEX IF NOT EXISTS idx_titles_media_pop ON titles(media, pop DESC, pk);
CREATE INDEX IF NOT EXISTS idx_titles_release ON titles(release_date DESC, pk);
CREATE INDEX IF NOT EXISTS idx_titles_media_release ON titles(media, release_date DESC, pk);
CREATE INDEX IF NOT EXISTS idx_titles_title ON titles(title COLLATE NOCASE, pk);

-- Selective partial indexes (low write amplification, fast kids/anime/series queries)
CREATE INDEX IF NOT EXISTS idx_titles_kids_score ON titles(media, score DESC, pk) WHERE kids_safe = 1;
CREATE INDEX IF NOT EXISTS idx_titles_kids_all_score ON titles(score DESC, pk) WHERE kids_safe = 1;
CREATE INDEX IF NOT EXISTS idx_titles_anime_score ON titles(score DESC, pk) WHERE is_anime = 1;
CREATE INDEX IF NOT EXISTS idx_titles_tv_ep_avg ON titles(ep_avg DESC, pk) WHERE media = 'tv' AND ep_avg IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_titles_tv_ep_cons ON titles(ep_consistency DESC, pk) WHERE media = 'tv' AND ep_consistency IS NOT NULL;

-- Inverted tag / subgenre / keyword index (drives selective Mood & subgenre queries without full scans)
-- Conventions: normalized tag (`"cyberpunk"`), subgenre (`"sub:cozy"`), TMDB keyword ID (`"kw:12190"`).
CREATE TABLE IF NOT EXISTS title_tags (
  title_pk INTEGER NOT NULL,
  tag TEXT NOT NULL,
  source TEXT NOT NULL,
  weight INTEGER NOT NULL DEFAULT 100,
  title_score INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (title_pk, tag)
);

CREATE INDEX IF NOT EXISTS idx_title_tags_lookup ON title_tags(tag, title_score DESC, title_pk);

-- People & Brand catalog (person_id prefixed: p:<tmdb_person>, c:<tmdb_company>, n:<tmdb_network>)
CREATE TABLE IF NOT EXISTS title_people (
  title_pk INTEGER NOT NULL,
  person_id TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('director', 'creator', 'writer', 'cast', 'company', 'network')),
  ord INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (title_pk, person_id, role)
);

CREATE INDEX IF NOT EXISTS idx_people_lookup ON title_people(person_id, role, title_pk);
CREATE INDEX IF NOT EXISTS idx_people_name ON title_people(name COLLATE NOCASE, role);

-- Franchise & AniList relations graph
CREATE TABLE IF NOT EXISTS title_relations (
  from_pk INTEGER NOT NULL,
  to_pk INTEGER NOT NULL,
  rel TEXT NOT NULL CHECK(rel IN ('prequel', 'sequel', 'spin_off', 'side_story', 'collection', 'adaptation')),
  ord INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (from_pk, to_pk, rel)
);

CREATE INDEX IF NOT EXISTS idx_rel_to ON title_relations(to_pk);

-- External-content FTS5 bound to deterministic integer PK `pk` (never `INSERT OR REPLACE`!)
CREATE VIRTUAL TABLE IF NOT EXISTS titles_fts USING fts5(
  title,
  orig_title,
  tags_text,
  content='titles',
  content_rowid='pk',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS titles_ai AFTER INSERT ON titles BEGIN
  INSERT INTO titles_fts(rowid, title, orig_title, tags_text)
  VALUES (new.pk, new.title, COALESCE(new.orig_title, ''), new.tags_text);
END;

CREATE TRIGGER IF NOT EXISTS titles_ad AFTER DELETE ON titles BEGIN
  INSERT INTO titles_fts(titles_fts, rowid, title, orig_title, tags_text)
  VALUES ('delete', old.pk, old.title, COALESCE(old.orig_title, ''), old.tags_text);
END;

CREATE TRIGGER IF NOT EXISTS titles_au AFTER UPDATE OF title, orig_title, tags_text ON titles BEGIN
  INSERT INTO titles_fts(titles_fts, rowid, title, orig_title, tags_text)
  VALUES ('delete', old.pk, old.title, COALESCE(old.orig_title, ''), old.tags_text);
  INSERT INTO titles_fts(rowid, title, orig_title, tags_text)
  VALUES (new.pk, new.title, COALESCE(new.orig_title, ''), new.tags_text);
END;
