// The file SideStore and AltStore read to offer Vera Beta and its updates ("source": https://faq.altstore.io/developers/make-a-source).
// beta.yml publishes it after every beta, always at the same address.
//
//   node ios/source.mjs --version 2.38.631.320 --repo Oldales/vera --ipa Vera-iOS-Beta.ipa --out source.json [--was old.json] [--notes-file summary.txt]
//
// --was: the file published before. When that has a newer build (two branches can finish out of order), it's kept.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const build = (version) => Number(/^\d+\.\d+\.\d+\.(\d+)$/.exec(version)?.[1] ?? NaN);

/** Only the newest build: SideStore offers the first one that isn't the installed one, and older betas are deleted */
export function source({ version, repo, size, date, privacy, notes }) {
  if (Number.isNaN(build(version))) throw new Error(`not a beta's version: ${version}`);
  const icon = `https://raw.githubusercontent.com/${repo}/main/ios/Dxbi/Assets.xcassets/AppIcon.appiconset/icon-1024.png`;
  const description = typeof notes === "string" && notes.trim() ? notes.trim() : `Test build ${version}`;
  return {
    name: "Vera Beta",
    subtitle: "Test builds of Vera for iPhone and iPad",
    iconURL: icon,
    website: `https://github.com/${repo}`,
    apps: [
      {
        name: "Vera Beta",
        bundleIdentifier: "com.oldales.vera.beta",
        developerName: "Oldales",
        subtitle: "Test builds of Vera",
        localizedDescription: "Vera's test builds, installed beside Vera. They can break.",
        iconURL: icon,
        category: "entertainment",
        // (no marketplaceID and no buildVersion: with them SideStore takes this for a notarized app and refuses the source)
        versions: [
          {
            version,
            date,
            localizedDescription: description,
            downloadURL: `https://github.com/${repo}/releases/download/beta-${version}/Vera-iOS-Beta.ipa`,
            size,
            minOSVersion: "18.0",
          },
        ],
        // (an app asking for more than this isn't installed)
        appPermissions: { entitlements: [], privacy },
      },
    ],
    news: [],
  };
}

/** The build a published file offers, or -1 */
export function offered(text) {
  try {
    const n = build(JSON.parse(text).apps[0].versions[0].version);
    return Number.isNaN(n) ? -1 : n;
  } catch {
    return -1;
  }
}

/** What the app asks the owner of the phone for, as project.yml says it */
export function privacyOf(projectYml) {
  return Object.fromEntries([...projectYml.matchAll(/^\s+(NS\w+UsageDescription): (.+?)\s*$/gm)].map((m) => [m[1], m[2]]));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const arg = (name) => {
    const at = process.argv.indexOf(`--${name}`);
    return at < 0 ? null : process.argv[at + 1];
  };
  const version = arg("version");
  const notesFile = arg("notes-file");
  const notes = notesFile && existsSync(notesFile) ? readFileSync(notesFile, "utf8") : "";
  const made = source({
    version,
    repo: arg("repo"),
    size: statSync(arg("ipa")).size,
    date: new Date().toISOString(),
    privacy: privacyOf(readFileSync(new URL("./project.yml", import.meta.url), "utf8")),
    notes,
  });
  const was = arg("was") ? readFileSync(arg("was"), "utf8") : "";
  if (offered(was) > build(version)) {
    console.log(`kept: ${offered(was)} is newer than ${version}`);
    writeFileSync(arg("out"), was);
  } else {
    writeFileSync(arg("out"), `${JSON.stringify(made, null, 2)}\n`);
    console.log(`Vera Beta ${version}`);
  }
}
