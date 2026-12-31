// node tools/android-lab-data.mjs --out <folder>: what the page answers in the Android app's made-up account (the "lab"
// build, tv/app/src/lab), where the answer is Vera's own rather than the account's: the Settings list and the Moods.
// (and Your stats, from the approved sample diary: android-lab-stats.mjs)
// Taken from the plugin as it is now, at every build, so a setting or Mood added there is in the pictures too.
// Writes plugin.json; tv/app/src/lab/assets/android.json goes over it, and it goes over the iPhone's home.json.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { DESKTOP_ONLY_SETTINGS, forDeviceText } from "../vera/bridge/plugin-loader.js";
import { moodApp } from "../vera/test/mood-app.mjs";
import { statsAnswers } from "./android-lab-stats.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** TMDB's genres, as it lists them */
const named = (list) => Object.entries(list).map(([id, name]) => ({ id: Number(id), name }));
const GENRES = {
  movie: named({
    28: "Action", 12: "Adventure", 16: "Animation", 35: "Comedy", 80: "Crime", 99: "Documentary", 18: "Drama", 10751: "Family", 14: "Fantasy", 36: "History",
    27: "Horror", 10402: "Music", 9648: "Mystery", 10749: "Romance", 878: "Science Fiction", 53: "Thriller", 10752: "War", 37: "Western",
  }),
  tv: named({
    10759: "Action & Adventure", 16: "Animation", 35: "Comedy", 80: "Crime", 99: "Documentary", 18: "Drama", 10751: "Family", 10762: "Kids", 9648: "Mystery",
    10764: "Reality", 10765: "Sci-Fi & Fantasy", 10767: "Talk", 10768: "War & Politics", 37: "Western",
  }),
};

/** The Settings list as the phone gets it: the plugin's own SCHEMA block, run by itself, each at its default */
export function settingsList() {
  const plugin = readFileSync(join(root, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
  const from = plugin.indexOf("\n  const DEFAULTS = {");
  const to = plugin.indexOf("\n  const settings = { ...DEFAULTS };", from);
  if (from < 0 || to < 0) throw new Error("dxbi.plugin.js: the settings block isn't between \"const DEFAULTS\" and \"const settings\" any more");
  const schema = vm.runInNewContext(`(() => { const IN_TV = false; const __VERA_TARGET__ = "mobile"; const SETTINGS_SECTION = "Vera"; ${plugin.slice(from, to)}\nreturn SCHEMA; })()`, {});
  // (as API.registerSettings is called in the plugin's start, on a phone, and as plugin-loader.js gives them on)
  return schema
    .filter((o) => !o.tvOnly && !DESKTOP_ONLY_SETTINGS.has(o.key) && o.key !== "focusColour")
    .map((o) => ({ ...o, label: forDeviceText(o.label, true), description: forDeviceText(o.description || "", true), value: o.defaultValue }));
}

export async function pluginAnswers() {
  const app = moodApp({ on: true });
  app.setViewer({ id: "main", stremioId: "main", kids: 0 });
  const search = app.ctx.veraSearch;
  const get = search.get;
  search.get = (path, params) => (/^genre\/(movie|tv)\/list$/.test(path) ? Promise.resolve({ genres: GENRES[path.split("/")[1]] }) : get(path, params));
  return {
    from: "home.json",
    settings: settingsList(),
    stats: statsAnswers(),
    dx: {
      ...Object.fromEntries(await Promise.all(["movie", "series", "all"].map(async (type) => [`phone.veraSearchConfig ${type}`, await search.config(type)]))),
      "phone.veraMoodsState": await search.moodsState(),
      "phone.veraMoodRows": await search.moodRows(),
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf("--out");
  if (at < 0 || !process.argv[at + 1]) {
    console.error("node tools/android-lab-data.mjs --out <folder>");
    process.exit(2);
  }
  const folder = resolve(process.argv[at + 1]);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "plugin.json"), JSON.stringify(await pluginAnswers(), null, 1));
  process.exit(0); // (the search module keeps timers)
}
