import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

test("Vera modular sources match dxbi.plugin.js, worker.js and schema.sql", () => {
    execFileSync(process.execPath, [join(root, "vera/sync-modules.mjs"), "--check"], { cwd: root, stdio: "pipe" });
});

test("Vera version files match vera/UPSTREAM and vera/REV", () => {
    execFileSync(process.execPath, [join(root, "vera/version.mjs"), "--check"], { cwd: root, stdio: "pipe" });
});
