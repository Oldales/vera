// Vera Beta for iPhone: the file SideStore reads (ios/source.mjs) and the app it leads to (beta.yml, ios/project.yml).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { offered, privacyOf, source } from "../../../ios/source.mjs";
import { repoRoot } from "../repo.mjs";

const read = (path) => readFileSync(join(repoRoot, path), "utf8").replace(/\r\n/g, "\n");
const project = read("ios/project.yml");
const beta = read(".github/workflows/beta.yml");
const made = source({ version: "2.38.631.320", repo: "Oldales/vera", size: 18_000_000, date: "2026-12-25T12:00:00.000Z", privacy: privacyOf(project) });

test("the source has every field AltStore asks for, and none that make SideStore refuse it", () => {
  const [app] = made.apps;
  for (const key of ["name", "bundleIdentifier", "developerName", "localizedDescription", "iconURL", "versions", "appPermissions"]) assert.ok(app[key], key);
  const [version] = app.versions;
  assert.equal(app.versions.length, 1);
  assert.equal(version.version, "2.38.631.320");
  assert.equal(version.downloadURL, "https://github.com/Oldales/vera/releases/download/beta-2.38.631.320/Vera-iOS-Beta.ipa");
  assert.equal(version.size, 18_000_000);
  assert.equal(version.minOSVersion, /iOS: "([\d.]+)"/.exec(project)[1]);
  assert.doesNotMatch(JSON.stringify(made), /marketplaceID|buildVersion/);
  assert.equal(version.localizedDescription, "Test build 2.38.631.320");
  assert.throws(() => source({ version: "2.38.631" }));

  const withNotes = source({
    version: "2.38.633.341",
    repo: "Oldales/vera",
    size: 18_000_000,
    date: "2026-12-28T12:00:00.000Z",
    privacy: privacyOf(project),
    notes: "New\n• Faster title pages.\n",
  });
  assert.equal(withNotes.apps[0].versions[0].localizedDescription, "New\n• Faster title pages.");
});

test("the source lists what the app asks for", () => {
  assert.deepEqual(Object.keys(made.apps[0].appPermissions.privacy), project.match(/NS\w+UsageDescription/g));
  assert.match(made.apps[0].appPermissions.privacy.NSLocalNetworkUsageDescription, /^Vera looks for/);
  assert.doesNotMatch(project, /entitlements/i, "an entitlement has to be listed in the source too");
});

test("an older build finishing last doesn't replace a newer one", () => {
  assert.equal(offered(JSON.stringify(made)), 320);
  for (const none of ["", "{}", "not json", '{"apps":[]}']) assert.equal(offered(none), -1);
});

test("the beta is an app of its own, and never offers a release", () => {
  const id = made.apps[0].bundleIdentifier;
  assert.ok(beta.includes(`VERA_APP_ID=${id} VERA_NAME="Vera Beta" VERA_BETA=YES`));
  assert.ok(beta.includes('MARKETING_VERSION="$VERSION.$BETA_NUMBER"'));
  assert.match(project, /VERA_APP_ID: com\.oldales\.vera\n/);
  assert.match(project, /VERA_BETA: "NO"/);
  assert.match(project, /PRODUCT_BUNDLE_IDENTIFIER: \$\(VERA_APP_ID\)/);
  // (not by itself, not when someone asks, and not on Profile's line)
  const updates = read("ios/Dxbi/Engine/Updates.swift");
  assert.match(updates, /static func check\([^{]*\{\n(?:\s*#if[\s\S]*?#endif\n)?\s*guard !isBeta, /);
  assert.match(updates, /static func ask\([^{]*\{\n\s*guard !isBeta else \{ return say\("Vera Beta gets its updates in SideStore or AltStore\."\) \}/);
  assert.match(updates, /func toTell\([^{]*\{\n\s*isBeta \? nil : stillNewer\(/);
  const told = [...updates.matchAll(/\bnewer = (.*)/g)].map((m) => m[1]).filter((to) => !to.startsWith("isNewer("));
  assert.ok(told.length >= 3 && told.every((to) => to === "nil" || to.startsWith("toTell(") || to.startsWith("Updates.toTell(")), told.join(" | "));
  assert.doesNotMatch(read(".github/workflows/build.yml"), /VERA_BETA|VERA_APP_ID/);
  // The Android betas don't wait for the iPhone
  assert.match(beta, /  publish:\n    needs: \[check, js-tests, android-tests, android-mobile, android-tv\]/);
});
