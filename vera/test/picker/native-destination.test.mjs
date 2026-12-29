import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";

test("native media redirects use the picker's adult words and VR patterns", () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
  const js = read("../../picker/normalize.js");
  const native = read("../../../tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/VeraMediaDestination.kt");
  const words = (text) => text.match(/xxx\|porn\|[^"]+/)?.[0];
  assert.ok(words(js));
  assert.equal(words(native), words(js));
  const quality = js.match(/const _VERA_RELEASE_TAG = "([^"]+)"/)[1];
  assert.ok(native.includes('const val quality = "' + quality + '"'));
  assert.ok(native.includes(js.split("_VERA_MIXED_FOLDER_RE = /")[1].split("/i;")[0]));
  for (const [key, source, replacement] of [["RELEASE", "_VERA_RELEASE_TAG", "$quality"], ["TOKEN", "_VERA_ADULT_WORDS", "$vocabulary"]]) {
    const pattern = js.split("_VERA_" + key + "_RE = new RegExp(\"")[1].split('", "')[0].replace('" + ' + source + ' + "', replacement);
    assert.ok(native.includes('Regex("""' + pattern + '""")'), key);
  }
  const split = js.split("_VERA_SPLIT_MARKER_RE = /")[1].split("/g;")[0];
  assert.ok(native.includes('Regex("""' + split + '""")'));
  const invisible = js.split("_VERA_INVISIBLE_RE = /")[1].split("/g;")[0];
  assert.ok(native.includes('Regex("' + invisible + '")'));
  for (const name of ["STREAM", "TITLE"]) {
    const pattern = js.split("_VERA_VR_" + name + "_RE = /")[1].split("/i;")[0];
    assert.ok(native.includes('Regex("""' + pattern + '""")'), name + " VR pattern changed");
  }
});
