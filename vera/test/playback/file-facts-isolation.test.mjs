import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { veraAudioCopies } from "../../playback/borrow-audio.js";
import { SYNC_PACK_KEYS } from "../../sync/pack.js";

function walkFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

describe("Local file-facts stay off sync", () => {
  test("SYNC_PACK_KEYS never matches fileFacts keys", () => {
    assert.equal(SYNC_PACK_KEYS.test("fileFacts:abc"), false);
    assert.equal(SYNC_PACK_KEYS.test("vera-file-facts:abc"), false);
  });

  test("vera/sync contains zero references to fileFacts or vera-file-facts", () => {
    const syncDir = new URL("../../sync/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
    for (const file of walkFiles(syncDir)) {
      const text = readFileSync(file, "utf8");
      assert.equal(/fileFacts|vera-file-facts/i.test(text), false, file);
    }
  });

  test("veraAudioCopies passes optional infoHash and fileIdx only when valid", () => {
    const now = {
      st: { url: "https://cdn.example/now.mkv", deepLinks: { player: "#/player/now/a/b/series/tt1/tt1:1:1" } },
      torrent: false,
      d: { langs: ["English"], res: 1080, rate: 6, source: "WEB", instant: true, pending: false, lesser: false },
    };
    const plain = {
      st: { url: "https://cdn.example/p.mkv", deepLinks: { player: "#/player/p/a/b/series/tt1/tt1:1:1" } },
      torrent: false,
      d: { langs: ["Spanish"], res: 1080, rate: 5, source: "WEB", instant: true, pending: false, lesser: false },
    };
    const withHash = {
      st: {
        url: "https://cdn.example/h.mkv",
        deepLinks: { player: "#/player/h/a/b/series/tt1/tt1:1:1" },
        infoHash: "ABCDEF0123456789ABCDEF0123456789ABCDEF01",
        fileIdx: 3,
      },
      torrent: false,
      d: { langs: ["Spanish"], res: 1080, rate: 6, source: "WEB", instant: true, pending: false, lesser: false },
    };
    const copies = veraAudioCopies([now, plain, withHash], "Spanish", {
      playing: now.st.deepLinks.player,
      torrents: false,
      desired: ["English"],
      allowed: () => true,
    });
    assert.deepEqual(copies[0], { url: plain.st.url, headers: {} });
    assert.deepEqual(copies[1], {
      url: withHash.st.url,
      headers: {},
      infoHash: "abcdef0123456789abcdef0123456789abcdef01",
      fileIdx: 3,
    });
  });
});
