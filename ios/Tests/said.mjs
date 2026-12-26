// What every screen test said last, on each device, kept from one run of a pull request to the next (plan.mjs picks by it).
//
//   DEVICES='[…]' LAB=<word> CANCELLED=true|false node ios/Tests/said.mjs <folder>
//
// <folder>: iphone-said-<device>-<part>/ with that Mac's logs and marks (lab.sh). Adds them to ios/build/said.json:
//   { iphone: { units: { ok, lab }, testGallery: { ok, full, s, app, base, part } }, small: … }
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parts } from "./plan.mjs";

/** Each test's last word in xcodebuild's own logs, the second try after the first: { testGallery: { ok, s } } */
export function results(logs) {
  const said = {};
  for (const log of logs) {
    // (not only at the start of a line: what the app prints can come right before it)
    for (const [, name, how, s] of log.matchAll(/Test Case '-\[DxbiUITests\.ScreenTests (\w+)\]' (passed|failed|skipped) \(([\d.]+)/g)) {
      said[name] = { ok: how !== "failed", s: Math.round(Number(s)) };
    }
  }
  return said;
}

/** [macs]: plan()'s, each with its `logs` and `marks`, or none of both when it left nothing */
export function remember(before, { macs, now, lab, cancelled }) {
  const said = structuredClone(before);
  for (const { device, full, tests, logs, marks } of macs) {
    if (!logs) continue;
    const of = (said[device] ??= {});
    const found = results(logs);
    for (const test of tests.split(" ")) {
      const words = { app: now.words.app, base: now.words.base, part: now.words[test === "motion" ? "motion" : now.tests[test]] };
      // (stopped half-way is no failure. Without that, a test that never answered didn't pass)
      if (test === "units" || test === "motion") {
        const ok = marks.includes(`${test}-passed`);
        if (ok || !cancelled) of[test] = test === "units" ? { ok, lab } : { ok, full: false, ...words };
      } else if (found[test] || !cancelled) {
        of[test] = { ok: false, ...found[test], full: !!full, ...words };
      }
    }
  }
  // (a test that's gone would be asked for forever)
  for (const of of Object.values(said)) for (const test of Object.keys(of)) if (!now.tests[test] && !["units", "motion"].includes(test)) delete of[test];
  return said;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { DEVICES, LAB, CANCELLED, SAID = "ios/build/said.json" } = process.env;
  const folder = process.argv[2];
  const macs = JSON.parse(DEVICES).map((mac) => {
    const from = join(folder, `iphone-said-${mac.device}-${mac.part}`);
    if (!existsSync(from)) return mac;
    const files = readdirSync(from);
    // ("…-retry.log" after "….log")
    const logs = files.filter((file) => file.endsWith(".log")).sort((a, b) => a.length - b.length).map((file) => readFileSync(join(from, file), "utf8"));
    return { ...mac, logs, marks: files.filter((file) => file.endsWith("-passed")) };
  });
  const before = existsSync(SAID) ? JSON.parse(readFileSync(SAID, "utf8")) : {};
  const said = remember(before, { macs, now: parts(process.cwd()), lab: LAB, cancelled: CANCELLED === "true" });
  mkdirSync(dirname(SAID), { recursive: true });
  writeFileSync(SAID, JSON.stringify(said));
  for (const [device, of] of Object.entries(said)) {
    const failed = Object.keys(of).filter((test) => !of[test].ok);
    console.log(`${device}: ${Object.keys(of).length - failed.length} passed${failed.length ? `, not ${failed.join(", ")}` : ""}`);
  }
}
