// The iPhone's watch party (ios/Dxbi/Engine/Stremio+Party.swift) against the page it asks.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { repoRoot } from "../repo.mjs";

const read = (rel) => readFileSync(resolve(repoRoot, rel), "utf8");

test("Join gives the page's whole search for a stream time, and the player some to start", () => {
    const search = read("dxbi.plugin.js").match(/async function findStream\([^)]*timeoutMs = (\d+)/);
    assert.ok(search, "findStream has its limit");
    const patience = read("ios/Dxbi/Engine/Stremio+Party.swift").match(/static var patience: TimeInterval \{[\s\S]*?\n\s*return (\d+)\n/);
    assert.ok(patience, "the sheet has its patience");
    assert.ok(Number(patience[1]) >= Number(search[1]) / 1000 + 10, `${patience[1]} s for a search of ${search[1]} ms`);
});

test("the answers that end Join at once are answers the page gives, and the others may still open", () => {
    const plugin = read("dxbi.plugin.js");
    const at = plugin.indexOf("async follow(media,");
    const answers = new Set([...plugin.slice(at, plugin.indexOf("// --- chat ---", at)).matchAll(/return "(\w+)"/g)].map((m) => m[1]));
    assert.deepEqual([...answers].sort(), ["closed", "failed", "here", "noStream", "notAllowed", "nothing", "opened", "opening", "overtaken"]);
    const over = read("ios/Dxbi/Engine/Stremio+Party.swift").match(/notOpening: Set<String> = \[([^\]]*)\]/)[1].match(/\w+/g);
    assert.deepEqual(over.sort(), ["closed", "failed", "noStream", "notAllowed", "nothing"]);
});
