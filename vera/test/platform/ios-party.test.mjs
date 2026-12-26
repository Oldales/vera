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
