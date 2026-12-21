// The vector job's own file (vectors.sqlite, next to catalog.sqlite): every embedding made so far, and what each
// Vectorize slot is known to hold. Losing it costs one full embedding pass, never the live index.

import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  EMBED_DIMS,
  EMBED_MODEL,
  TEMPLATE_VERSION,
  normalizeVector,
  textRowOf,
  titleText,
  validVector,
  vectorMetadata,
  vectorWork,
} from "../catalog-shared/vector.mjs";
import { parseTitleId } from "../catalog-shared/taxonomy.mjs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS vectors (
  pk INTEGER PRIMARY KEY, hash TEXT NOT NULL, v BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS slot_vectors (
  slot TEXT NOT NULL, pk INTEGER NOT NULL, sig TEXT NOT NULL, PRIMARY KEY (slot, pk)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const sha = (text) => createHash("sha256").update(text).digest("hex").slice(0, 32);

/** What a vector was made from. Any change to the text, the model or the template asks for a new one. */
export const inputHash = (text) => sha([EMBED_MODEL, TEMPLATE_VERSION, text].join("\u0000"));

/** What an index holds for a title: the vector and the facts filtered on. */
export const slotSig = (hash, metadata) => `${hash}:${sha(JSON.stringify(metadata)).slice(0, 12)}`;

const SCALE = 32767;

/** Unit vectors at 16 bits a number: 2 KB each, and a cosine error under 0.0001 (measured in the tests). */
export function packVector(values) {
  const unit = normalizeVector(values);
  const out = new Int16Array(unit.length);
  for (let i = 0; i < unit.length; i++) out[i] = Math.round(unit[i] * SCALE);
  return new Uint8Array(out.buffer);
}

export function unpackVector(blob) {
  const bytes = Uint8Array.from(blob);
  return normalizeVector(new Int16Array(bytes.buffer));
}

export function openVectorStore(path = ":memory:") {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  const getState = db.prepare("SELECT value FROM state WHERE key = ?");
  const setState = db.prepare("INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const putVector = db.prepare("INSERT INTO vectors (pk, hash, v) VALUES (?, ?, ?) ON CONFLICT(pk) DO UPDATE SET hash = excluded.hash, v = excluded.v");
  const dropVector = db.prepare("DELETE FROM vectors WHERE pk = ?");
  const oneVector = db.prepare("SELECT v FROM vectors WHERE pk = ?");
  const putSlot = db.prepare("INSERT INTO slot_vectors (slot, pk, sig) VALUES (?, ?, ?) ON CONFLICT(slot, pk) DO UPDATE SET sig = excluded.sig");
  const dropSlot = db.prepare("DELETE FROM slot_vectors WHERE slot = ? AND pk = ?");

  const atomically = (fn) => {
    db.exec("BEGIN");
    try {
      fn();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  };

  return {
    db,
    close: () => db.close(),
    state: (key) => getState.get(key)?.value ?? null,
    setState: (key, value) => setState.run(key, String(value)),

    /** One store holds one provider's vectors: the same model run elsewhere rounds differently. */
    claimProvider(provider) {
      const had = getState.get("provider")?.value;
      if (had && had !== provider) throw new Error(`This vector store holds "${had}" vectors; "${provider}" needs its own file.`);
      setState.run("provider", provider);
    },

    hashes: () => new Map(db.prepare("SELECT pk, hash FROM vectors").all().map((r) => [r.pk, r.hash])),
    vector(pk) {
      const row = oneVector.get(pk);
      return row ? unpackVector(row.v) : null;
    },
    /** @param {{pk:number, hash:string, values:ArrayLike<number>}[]} list */
    saveVectors(list) {
      for (const { pk, values } of list) {
        if (!validVector(values, EMBED_DIMS)) throw new Error(`The embedding of ${pk} isn't ${EMBED_DIMS} finite, nonzero numbers.`);
      }
      atomically(() => { for (const { pk, hash, values } of list) putVector.run(pk, hash, packVector(values)); });
    },
    dropVectors: (pks) => atomically(() => { for (const pk of pks) dropVector.run(pk); }),

    slotSigs: (slot) => new Map(db.prepare("SELECT pk, sig FROM slot_vectors WHERE slot = ? ORDER BY pk").all(slot).map((r) => [r.pk, r.sig])),
    recordSlot: (slot, list) => atomically(() => { for (const { pk, sig } of list) putSlot.run(slot, pk, sig); }),
    forgetSlot: (slot, pks) => atomically(() => { for (const pk of pks) dropSlot.run(slot, pk); }),
    clearSlot(slot) {
      db.prepare("DELETE FROM slot_vectors WHERE slot = ?").run(slot);
    },

  };
}

/** One line per vector, hashed: the same for the same content, whatever order it was written in. */
export function checksumOf(sigs) {
  const hash = createHash("sha256");
  for (const pk of [...sigs.keys()].sort((a, b) => a - b)) hash.update(`${pk}:${sigs.get(pk)}\n`);
  return hash.digest("hex");
}

/**
 * What the index should say, from a committed catalog snapshot. `titles` in catalog.sqlite mirrors D1; titles that
 * wait for a later delta are only in `pending_titles`, which is not read, so no vector runs ahead of its row.
 * @returns {{version:string, titles:Map<number,{id:string, metadata:object}>, wanted:Map<number,{hash:string, text:string}>}}
 */
export function readSnapshot(catalogDb) {
  const version = catalogDb.prepare("SELECT value FROM meta WHERE key = 'catalog_version'").get()?.value;
  if (!version) throw new Error("The catalog snapshot has no catalog_version.");
  const tagsOf = new Map();
  for (const t of catalogDb.prepare("SELECT title_pk, tag, source FROM title_tags ORDER BY title_pk").iterate()) {
    if (!tagsOf.has(t.title_pk)) tagsOf.set(t.title_pk, []);
    tagsOf.get(t.title_pk).push({ tag: t.tag, source: t.source });
  }
  const titles = new Map();
  const wanted = new Map();
  const rows = catalogDb.prepare("SELECT pk, id, media, year, runtime, lang, is_anime, overview, genre_ids, subgenre_lo, subgenre_hi, creators_json FROM titles ORDER BY pk");
  for (const row of rows.iterate()) {
    const parsed = parseTitleId(row.id);
    if (!parsed || parsed.pk !== row.pk) throw new Error(`Title ${row.id} doesn't match its key ${row.pk}.`);
    titles.set(row.pk, { id: row.id, metadata: vectorMetadata(row) });
    const text = titleText(textRowOf(row, tagsOf.get(row.pk) || []));
    if (text) wanted.set(row.pk, { hash: inputHash(text), text });
  }
  return { version, titles, wanted };
}

/** The embedding work (`vectorWork` on every title either side knows). */
export function embeddingPlan(wanted, have) {
  const plan = { embed: [], drop: [], kept: 0 };
  for (const pk of new Set([...wanted.keys(), ...have.keys()])) {
    const what = vectorWork(wanted.get(pk)?.hash, have.get(pk));
    if (what === "embed") plan.embed.push(pk);
    else if (what === "delete") plan.drop.push(pk);
    else if (what === "keep") plan.kept += 1;
  }
  plan.embed.sort((a, b) => a - b);
  plan.drop.sort((a, b) => a - b);
  return plan;
}

/** The signatures a slot should end up with: titles whose stored vector is the one wanted now. */
export function slotTarget(snapshot, have) {
  const target = new Map();
  for (const [pk, { hash }] of snapshot.wanted) {
    if (have.get(pk) === hash) target.set(pk, slotSig(hash, snapshot.titles.get(pk).metadata));
  }
  return target;
}
