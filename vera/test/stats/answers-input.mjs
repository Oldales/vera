// The approved mockup's sample diary (vera/test/fixtures/stats-answers.json) as the input vera/stats/summary.js names, and
// the answers the pages were approved with. Its times are local, as text, so they are the same in every time zone.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SAMPLE = JSON.parse(readFileSync(fileURLToPath(new URL("../fixtures/stats-answers.json", import.meta.url)), "utf8"));
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const ms = (text) => new Date(text).getTime();
const real = (value) => {
  if (typeof value === "string") return LOCAL.test(value) ? ms(value) : value;
  if (Array.isArray(value)) return value.map(real);
  return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, v]) => [key, real(v)])) : value;
};
const hex = (n) => n.toString(16).padStart(64, "0");

// The builds that are still empty. The stream that writes one takes it out, and from then on it is compared, here with the
// approved answers and in answers-rules.test.mjs with the rules that the sample diary can't show
export const STUBS = ["summary", "history", "story"];

// What vera/stats/api.js puts around what the builds answer
export const API_ADDS = {
  statsV3: ["v", "off", "loading", "full", "story"],
  statsHistory: ["off", "loading", "full", "watches", "since", "imported", "hidden"],
};
export const { statsV3, statsHistory, statsStory } = real(SAMPLE);

const labels = (key) => {
  const { id, type, name, year, runtime, genres, cast, directors } = SAMPLE.titles[key];
  return { titleId: id, type, name, year, runtime, genres, cast, directors };
};
const lines = SAMPLE.lines.map(([at, key, season, episode, seconds, finished, opinion], i) => {
  const start = ms(at), end = start + seconds * 1000, title = labels(key);
  return {
    id: hex(i + 1), viewer: "main", ...title, ...(season === null ? {} : { videoId: `${title.titleId}:${season}:${episode}`, season, episode }),
    day: at.slice(0, 10), start, end, seconds, duration: title.runtime * 60, finished,
    ...(opinion ? { opinion, opinionAt: start } : {}), editedAt: end, device: "phone", source: "vera", adult: "clean",
  };
});
// Before Vera: one line for a film, one for each episode seen of a show
const imports = SAMPLE.imports.flatMap(([key, count, seconds], i) => Array.from({ length: count }, (_, n) => {
  const title = labels(key);
  return {
    id: hex((i + 1) * 0x1000 + n), viewer: "main", ...title, ...(title.type === "series" ? { videoId: `${title.titleId}:1:${n + 1}`, season: 1, episode: n + 1 } : {}),
    day: "", start: 0, end: 0, seconds: seconds / count, finished: true, editedAt: ms(SAMPLE.now), device: "phone", source: "estimated", adult: "clean",
  };
}));

// Every opinion is on its line, and the newest one of a title on the title's own row too
const given = lines.filter((l) => l.opinion).map((l) => ({ id: l.titleId, type: l.type, name: l.name, opinion: l.opinion, opinionAt: l.opinionAt, adult: l.adult }));
const opinions = [...given, ...new Map(given.map((o) => [o.id, o])).values()];

export const statsInput = (year = 2026) => ({
  lines,
  imports,
  covered: [],
  legacyDays: {},
  legacy: [],
  opinions,
  aired: SAMPLE.aired,
  now: ms(SAMPLE.now),
  year,
  weekStart: SAMPLE.weekStart,
});
