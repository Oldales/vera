// Anyone changes their own profile's look (vera/patch.mjs section 25), in dx.bi's plugin as built: another
// profile than the main one may edit only itself, with no PIN, and nothing it saves goes to Stremio.
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs> node --test "vera/test/*.test.mjs"
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const pluginPath = root && join(root, "dxbi.plugin.js");
const source = root && existsSync(pluginPath) ? readFileSync(pluginPath, "utf8") : "";
const skip = !root ? "VERA_BUILD not set" : false;
if (root) assert.ok(source.includes("const veraOwnLook ="), `VERA_BUILD has no section 25: ${pluginPath}`);

// the body of one of the phone's methods, as built
function method(name) {
  const a = source.indexOf(`      async ${name}(`);
  assert.ok(a > 0, `${name} not found`);
  return source.slice(a, source.indexOf("\n      },\n", a));
}

describe("anyone changes their own profile's look (phone)", { skip }, () => {
  test("editing: another profile than the main one may open only itself, with no PIN", () => {
    const body = method("veraEditAllowed");
    assert.match(body, /if \(veraStremio\.on\(\) && !veraStremio\.adminNow\(\)\) return id === viewers\.current\(\)\.id \? null : \{ error:/);
    // that rule comes before any PIN is asked for
    assert.ok(body.indexOf("veraStremio.adminNow()") < body.indexOf("needPin"));
  });

  test("saving: its look only, and Stremio is never asked", () => {
    const body = method("veraSaveProfile");
    const own = body.indexOf("const veraOwnLook =");
    const stremio = body.indexOf("veraStremio.update(");
    assert.ok(own > 0 && stremio > own, "the own-look rule comes before anything goes to Stremio");
    assert.match(body, /if \(veraStremio\.on\(\) && !veraOwnLook\) \{/);
    for (const field of ["kids", "pinToOpen", "manageAddons"]) assert.ok(body.includes(`"${field}" in c`), field);
    assert.match(body, /Only the main profile can rename profiles/);
    // a Stremio avatar it picks is kept as its picture in Vera (not refused, not sent to Stremio)
    assert.doesNotMatch(body, /veraStremio\.avatarOf\(c\.image\) != null\) return \{ error:/);
    assert.match(source, /const veraImageOk = [^;]*www\\\.stremio\\\.com\\\/images\\\/avatars\\\/avatar-/);
  });

  test("the phone's own picture goes through the same rule", () => {
    assert.match(method("veraSaveProfilePhoto"), /const stop = await this\.veraEditAllowed\(pin, id\);/);
  });

  test("deleting and PINs stay the main profile's", () => {
    assert.match(method("veraRemoveProfile"), /if \(!veraStremio\.adminNow\(\)\) return \{ error: "Only the main profile can delete profiles[^]*?await veraStremio\.remove\(id\)/);
    assert.match(method("veraStremioPin"), /if \(!veraStremio\.adminNow\(\)\) return \{ error:/);
  });
});

// The computer's and TV's "Who's watching?" (dx.bi's own picker): a Stremio profile with its own PIN asks for it
// and waits for Stremio's switch; before, choosing one called the switch with no PIN and closed (nothing happened)
describe("the computer and TV picker with Stremio's profiles", { skip }, () => {
  test("a Stremio profile's PIN is asked and the switch awaited before the picker closes", () => {
    const at = source.indexOf("        viewers.select(tile.dataset.viewer);\n        this.close();\n");
    assert.ok(at > 0, "picker tile handler not found");
    const before = source.slice(source.lastIndexOf('const tile = e.target.closest("[data-viewer]");', at), at);
    assert.match(before, /veraStremio\.on\(\) && to\.id !== viewers\.current\(\)\.id\)/);
    assert.match(before, /if \(to\.stremioPin === "1"\) \{[\s\S]*?pin = await prompt\("dxbi-viewer"/);
    // (REV 195: Stremio opened it, so it's noted as opened for this run before the picker closes: ViewerSafetySpec)
    assert.match(before, /if \(!\(await veraStremio\.switchTo\(to\.id, pin\)\)\) \{[\s\S]*?showAlert[\s\S]*?return;\s*\}\s*if \(parentPin\.still\(veraAt\)\) viewers\.markOpened\(to\.id\);[^\n]*\n\s*this\.close\(\);\s*return;/);
  });
});
