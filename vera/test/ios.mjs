// What the tests read of the iPhone app's engine: Stremio.swift, with each lane's part of it (Stremio+Home.swift, …)
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./repo.mjs";

export function stremioSwift(root = repoRoot) {
  const folder = join(root, "ios/Dxbi/Engine");
  const parts = readdirSync(folder).filter((name) => /^Stremio\+\w+\.swift$/.test(name)).sort();
  return ["Stremio.swift", ...parts].map((name) => readFileSync(join(folder, name), "utf8").replace(/\r\n/g, "\n")).join("\n");
}
