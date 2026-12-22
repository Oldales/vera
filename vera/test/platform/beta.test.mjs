import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { repoRoot as _veraRepoRoot } from '../repo.mjs';

// Vera Beta (tv/app/build.gradle.kts -PveraBetaBuild, Updates.kt BuildConfig.IS_BETA, .github/workflows/beta.yml):
// the phone app as its own test app that updates itself from Vera's beta pre-releases without mutating git-tracked sources.
const android = process.env.VERA_ANDROID_BUILD || _veraRepoRoot;
const skip = !android || !existsSync(join(android, 'tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/search/VeraSearch.kt'))
  ? 'no Android patch in this build: checked in the Android jobs'
  : false;

const read = (rel) => readFileSync(join(android, rel), 'utf8').replaceAll('\r\n', '\n');

test('vera/beta.mjs is retired and replaced by native Gradle -PveraBetaBuild configuration', { skip }, () => {
  assert.equal(existsSync(join(android, 'vera/beta.mjs')), false, 'vera/beta.mjs string patcher should be retired');
  const gradle = read('tv/app/build.gradle.kts');
  assert.match(gradle, /providers\.gradleProperty\("veraBetaBuild"\)/);
  assert.match(gradle, /providers\.gradleProperty\("veraBetaName"\)/);
  assert.match(gradle, /1_000_000_000L \+ b\.toLong\(\)/);
  assert.match(gradle, /variant\.applicationId\.set\("com\.oldales\.vera\.beta"\)/);
  assert.match(gradle, /"IS_BETA"[^\n]+"true"/);
  assert.match(gradle, /"APK_NAME"[^\n]+"\\"Vera-Beta\.apk\\""/);
  assert.match(gradle, /variant\.makeResValueKey\("string", "app_name"\)/);
  assert.match(gradle, /class StampBetaManifestVersionTask/);
  assert.match(gradle, /versionName\.set\("\$baseVersionName\.\$betaBuild"\)/);
  assert.match(gradle, /versionCode\.set\(betaCode!!\)/);
  assert.match(gradle, /\.toTransform\(SingleArtifact\.MERGED_MANIFEST\)/);
  // Main releases keep full proguard-android-optimize.txt; preview/beta relax R8 unless -PveraR8Optimize=true
  assert.match(gradle, /providers\.gradleProperty\("veraR8Optimize"\)/);
  assert.match(gradle, /val releaseUseR8Optimize = betaBuild == null \|\| forceR8Optimize/);
  assert.match(gradle, /getDefaultProguardFile\(if \(releaseUseR8Optimize\) "proguard-android-optimize\.txt" else "proguard-android\.txt"\)/);
  // TV keeps its own app id and APK name, and unused ui-tooling-preview is omitted
  assert.match(gradle, /applicationId = "com\.oldales\.vera\.tv"/);
  assert.match(gradle, /"\\"Vera-TV\.apk\\""/);
  assert.doesNotMatch(gradle, /androidx\.compose\.ui:ui-tooling-preview/);
  const strings = read('tv/app/src/main/res/values/strings.xml');
  assert.doesNotMatch(strings, /name="app_name"/, 'app_name comes from Gradle resValue so beta resValues never conflict');
});

test('Vera TV Beta: the TV app from the same beta run, beside Vera TV, updating from its own APKs in the beta pre-releases', { skip }, () => {
  const gradle = read('tv/app/build.gradle.kts');
  const tvBeta = gradle.slice(gradle.indexOf('withFlavor("device" to "tv").withBuildType("release")'));
  assert.ok(gradle.indexOf('if (betaBuild != null)') < gradle.indexOf('withFlavor("device" to "tv").withBuildType("release")'), 'only a beta build');
  assert.match(tvBeta, /variant\.applicationId\.set\("com\.oldales\.vera\.tv\.beta"\)/);
  assert.match(tvBeta, /"IS_BETA"[^\n]+"true"/);
  assert.match(tvBeta, /"APK_NAME"[^\n]+"\\"Vera-TV-Beta\.apk\\""/);
  assert.match(tvBeta, /ResValue\(betaTvAppName\)/);
  assert.match(tvBeta, /registerBetaManifestVersion\(variant\)/);
  assert.match(gradle, /\?: "Vera TV Beta"/);
  const betaYml = readFileSync(new URL('../../../.github/workflows/beta.yml', import.meta.url), 'utf8');
  assert.match(betaYml, /assembleMobileRelease[^\n]*--no-daemon -PveraBetaBuild=/);
  assert.match(betaYml, /assembleTvRelease[^\n]*--no-daemon -PveraBetaBuild=/);
  for (const abi of ['universal', 'arm64-v8a', 'armeabi-v7a']) {
    const name = abi === 'universal' ? 'Vera-TV-Beta' : `Vera-TV-Beta-${abi}`;
    assert.ok(betaYml.includes(`app/build/outputs/apk/tv/release/app-tv-${abi}-release-unsigned.apk ../${name}-unsigned.apk`), `${name} built`);
    assert.ok(betaYml.includes(`            ${name}-unsigned.apk\n`), `${name} uploaded`);
  }
  assert.match(betaYml, /for name in [^\n]*Vera-TV-Beta Vera-TV-Beta-arm64-v8a Vera-TV-Beta-armeabi-v7a; do/, 'signed with the update token');
  const buildYml = readFileSync(new URL('../../../.github/workflows/build.yml', import.meta.url), 'utf8');
  const updates = read('tv/app/src/main/java/com/notdxbi/dxbi/tv/Updates.kt');
  const buildCert = buildYml.match(/VERA_CERT_SHA256:\s*([0-9a-f]+)/i)?.[1]?.toLowerCase();
  const betaCert = betaYml.match(/VERA_BETA_CERT_SHA256:\s*([0-9a-f]+)/i)?.[1]?.toLowerCase();
  const pinnedProd = updates.match(/VERA_PINNED_CERT_SHA256\s*=\s*"([0-9a-f]+)"/i)?.[1]?.toLowerCase();
  const pinnedBeta = updates.match(/VERA_BETA_PINNED_CERT_SHA256\s*=\s*"([0-9a-f]+)"/i)?.[1]?.toLowerCase();
  assert.ok(buildCert && betaCert && buildCert !== betaCert, 'beta.yml must use an isolated signing certificate distinct from build.yml');
  assert.equal(buildCert, pinnedProd, 'build.yml VERA_CERT_SHA256 must match Updates.VERA_PINNED_CERT_SHA256');
  assert.equal(betaCert, pinnedBeta, 'beta.yml VERA_BETA_CERT_SHA256 must match Updates.VERA_BETA_PINNED_CERT_SHA256');
  assert.match(buildYml, /publish:\n(?:[ \t]+.*\n)*?[ \t]+environment:\s*release\b/, 'build.yml publish job must use the release environment');
  assert.match(betaYml, /publish:\n(?:[ \t]+.*\n)*?[ \t]+environment:\s*beta\b/, 'beta.yml publish job must use the beta environment');
  assert.match(betaYml, /secrets\.VERA_BETA_KEYSTORE_B64/);
  assert.match(betaYml, /secrets\.VERA_BETA_KEYSTORE_PASSWORD/);
  assert.match(betaYml, /--ks-key-alias vera-beta\b/);
  assert.doesNotMatch(betaYml, /VERA_ANDROID_KEYSTORE_B64|VERA_ANDROID_KEYSTORE_PASSWORD/, 'beta.yml must not reference production signing secrets');
});

test('Dev galleries (:design and :gestures) are gated behind BuildConfig.DEV_GALLERY (false in release/beta)', { skip }, () => {
  const gradle = read('tv/app/build.gradle.kts');
  assert.match(gradle, /buildConfigField\("boolean", "DEV_GALLERY", "false"\)/);
  const search = read('tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/search/VeraSearch.kt');
  assert.match(search, /query\.trim\(\) == ":design" && (?:com\.notdxbi\.dxbi\.tv\.)?BuildConfig\.DEV_GALLERY/);
  assert.match(search, /query\.trim\(\) == ":gestures" && (?:com\.notdxbi\.dxbi\.tv\.)?BuildConfig\.DEV_GALLERY/);
  assert.doesNotMatch(search, /packageName\.endsWith\("\.dev"\)/);
});

test('Updates.kt branches on BuildConfig.IS_BETA for paginated prerelease discovery, fast beta checks, and build-number comparison', { skip }, () => {
  const updates = read('tv/app/src/main/java/com/notdxbi/dxbi/tv/Updates.kt');
  assert.match(updates, /BETA_RELEASES_URL = "https:\/\/api\.github\.com\/repos\/\$REPO\/releases\?per_page=100"/);
  assert.match(updates, /MAX_BETA_RELEASE_PAGES = 2/);
  assert.match(updates, /!r\.optBoolean\("prerelease"\) \|\| r\.optBoolean\("draft"\)/);
  assert.match(updates, /val build = BETA_TAG\.matchEntire\(r\.optString\("tag_name"\)\)\?\.groupValues\?\.get\(1\)\?\.toIntOrNull\(\)/);
  assert.match(updates, /if \(best == null \|\| build > best\.first\) best = build to candidate/);
  assert.match(updates, /removePrefix\("beta-"\)/);
  assert.match(updates, /BETA_COLD_CHECK_MS = 2 \* 60 \* 1000L/);
  assert.match(updates, /BETA_CHECK_MS = 5 \* 60 \* 1000L/);
  assert.match(updates, /val recheckMs = if \(BuildConfig\.IS_BETA\) BETA_CHECK_MS else RECHECK_MS/);
  assert.match(updates, /System\.currentTimeMillis\(\) - lastCheck >= recheckMs/);
  assert.match(updates, /if \(isBeta\) \(if \(isColdStart\) BETA_COLD_CHECK_MS else BETA_CHECK_MS\) else VERA_CHECK_MS/);
  const body = updates.slice(updates.indexOf('fun isNewer('), updates.indexOf('\n    }\n', updates.indexOf('fun isNewer(')));
  assert.match(body, /BuildConfig\.IS_BETA && candidate\.count \{ it == '\.' \} == 3 && current\.count \{ it == '\.' \} == 3/);
  const isNewer = (a, b) => (a.split('.').length === 4 && b.split('.').length === 4 ? Number(a.split('.')[3]) > Number(b.split('.')[3]) : null);
  assert.equal(isNewer('2.38.347.15', '2.38.348.14'), true, 'a later build from an older branch is newer');
  assert.equal(isNewer('2.38.348.14', '2.38.348.14'), false);
});

test('released apps never take a beta, and workflows pass -PveraBetaBuild cleanly without beta.mjs', { skip }, () => {
  const updates = read('tv/app/src/main/java/com/notdxbi/dxbi/tv/Updates.kt');
  assert.match(updates, /RELEASES_URL = "https:\/\/api\.github\.com\/repos\/\$REPO\/releases\/latest"/);
  assert.match(updates, /\bfun pickAsset\(/);
  assert.match(updates, /"arm64-v8a"/);
  assert.match(updates, /"armeabi-v7a"/);
  assert.match(updates, /"\$prefix-\$abi\.apk"/);
  assert.match(updates, /it\.optString\("name"\) == baseName/);
  assert.match(updates, /pickAsset\(assets\)/);
  const build = readFileSync(new URL('../../../.github/workflows/build.yml', import.meta.url), 'utf8');
  assert.match(build, /gh release list -R "\$GITHUB_REPOSITORY" --exclude-drafts --exclude-pre-releases /, "a beta's tag is never taken for the newest release");
  assert.match(build, /testMobileDebugUnitTest/);
  assert.match(build, /npx tsc --noEmit/);
  const betaYml = readFileSync(new URL('../../../.github/workflows/beta.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(betaYml, /vera\/beta\.mjs/);
  assert.match(betaYml, /VERA_BETA_RUN_OFFSET:\s*"300"/);
  assert.match(betaYml, /BETA_NUMBER:\s*\$\{\{ needs\.check\.outputs\.beta_number \}\}/);
  assert.match(betaYml, /-PveraBetaBuild="\$BETA_NUMBER"/);
  assert.match(betaYml, /gh release create "\$TAG" Vera-Beta\.apk Vera-Beta-arm64-v8a\.apk Vera-Beta-armeabi-v7a\.apk Vera-TV-Beta\.apk Vera-TV-Beta-arm64-v8a\.apk Vera-TV-Beta-armeabi-v7a\.apk -R "\$GITHUB_REPOSITORY" --prerelease /);
  assert.match(betaYml, /TAG: beta-\$\{\{ needs\.check\.outputs\.version \}\}\.\$\{\{ needs\.check\.outputs\.beta_number \}\}/);
  assert.doesNotMatch(betaYml, /VERA_UPDATE_TOKEN|vera-update-token/);
  assert.doesNotMatch(build, /VERA_UPDATE_TOKEN|vera-update-token/);
  assert.doesNotMatch(betaYml, /\$\{\{ github\.ref_name \}\}/);
  assert.ok(betaYml.includes('from $GITHUB_REF_NAME"'));
  assert.ok(betaYml.includes('sort_by(.tagName | split(".") | last | tonumber)'));
});
