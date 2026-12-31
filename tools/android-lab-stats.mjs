// Your stats in the Android app's made-up account (tv/app/src/lab, LabStats.kt): the approved mockup's own numbers
// (vera/test/fixtures/stats-answers.json) with made-up titles and people in place of the real ones.
import { readFileSync } from "node:fs";

const SAMPLE = new URL("../vera/test/fixtures/stats-answers.json", import.meta.url);

// The sample's title -> the lab's: its number (tt999999xx) and name. Up to 15, and 98, they're the account's own films and shows
const TITLES = {
  oppenheimer: [1, "Harbour Lights"], dune: [2, "The Long Orbit"], knives: [3, "Paper Tigers"], barbie: [4, "Saltwater"],
  prisoners: [5, "Midnight at the Museum of Clocks"], br2049: [6, "Red Line"], holdovers: [7, "A Quiet Harvest"], glass: [8, "Glasshouse"],
  slow: [11, "North Station"], arcane: [12, "Little Robots"], severance: [13, "The Cartographers"], bear: [14, "Second Kitchen"], dark: [15, "Cold Water Bay"],
  zodiac: [98, "The Short Way Down"], lalaland: [20, "Two Left Shoes"], sicario: [21, "Dust Road"], dune2: [22, "The Long Orbit: Return"],
  shogun: [23, "The Salt Court"], arrival: [24, "Nine Words"], parasite: [25, "The Upstairs Room"], andor: [26, "Far Signal"], heat: [27, "Cold Harbour"],
  spirited: [28, "The Paper Fox"], silo: [29, "Underline"], tenet: [30, "Backwards Rain"], gonegirl: [31, "Missing Weekend"], interstellar: [32, "Slow Light"],
  king: [33, "The Younger Crown"], pastlives: [34, "Letters to June"], whiplash: [35, "Double Time"], seven: [36, "Rainy Tuesday"],
  budapest: [37, "Hotel Meridian"], wonka: [38, "The Sugar Works"], got: [39, "The Winter Houses"], bb: [52, "Second Ledger"], chernobyl: [53, "The Long Shift"],
  inception: [54, "Borrowed Sleep"], prestige: [55, "The Vanishing Act"],
};
// (the first four have a photo in the account; the others show their initials)
const PEOPLE = {
  "Rebecca Ferguson": "Ada Moreau", "Timothée Chalamet": "Tom Okafor", Zendaya: "Lena Fisk", "Denis Villeneuve": "Marta Lind", "Christopher Nolan": "Oskar Brandt",
  "David Fincher": "Priya Raman", "Ryan Gosling": "Joe Abara", "Ana de Armas": "Nell Quinn", "Daniel Craig": "Hugo Falk", "Rian Johnson": "Sanna Weiss", "Alexander Payne": "Cal Whitlock",
};
// What a decade's bar opens: best rated first, none of them seen
const DECADE = [
  [40, "The Glass Mile"], [56, "Second Sun"], [57, "Low Tide"], [58, "Every Other Sunday"], [59, "The Lamplighter"], [60, "Northbound"], [64, "A Map of Rain"],
  [65, "The Quiet Engine"], [66, "Orchard Street"],
];

const id = (number) => `tt999999${String(number).padStart(2, "0")}`;
const film = ([number, name]) => ({ id: id(number), type: "movie", name, poster: `drawn:poster:${name}` });

export function statsAnswers() {
  const sample = JSON.parse(readFileSync(SAMPLE, "utf8"));
  const made = new Map(Object.entries(sample.titles).map(([key, title]) => {
    if (!TITLES[key]) throw new Error(`tools/android-lab-stats.mjs: no made-up name for ${key}`);
    const [number, name] = TITLES[key];
    return [title.id, { id: id(number), name, poster: `drawn:poster:${name}` }];
  }));
  const person = (one) => {
    if (!PEOPLE[one.name]) throw new Error("tools/android-lab-stats.mjs: a person of the sample without a made-up name");
    return { ...one, name: PEOPLE[one.name], titles: remade(one.titles) };
  };
  let story = false;
  const remade = (value, key = "") => {
    // (LabData reads it as that moment on the phone's own clock)
    if (typeof value === "string") return made.get(value)?.id ?? (/^\d{4}-\d{2}-\d{2}T/.test(value) ? `at:${value}` : value);
    if (Array.isArray(value)) {
      if (key === "actors" || key === "directors") return value.map(person);
      // (a title's own genres are only words, and the story's open nothing)
      if (key === "genres") return value.map((genre) => (typeof genre === "string" || story ? genre : { ...genre, browse: { type: "movie", genre: genre.name } }));
      return value.map((one) => remade(one));
    }
    if (!value || typeof value !== "object") return value;
    if (value.kind === "actor" || value.kind === "director") return person(value);
    const title = made.get(value.id);
    const all = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, remade(v, k)]));
    // (a title's own name; a run of episodes is only an id)
    return title && "name" in value ? { ...all, ...title } : all;
  };
  const of = (key) => ({ ...made.get(sample.titles[key].id), type: sample.titles[key].type });
  const seen = Object.entries(sample.titles).filter(([key, t]) => t.type === "movie" && Math.floor(t.year / 10) === 201 && sample.lines.some((line) => line[1] === key)).map(([key]) => of(key));
  const storyOf = () => {
    story = true;
    return remade(sample.statsStory);
  };
  return {
    now: `at:${sample.now}`,
    pages: remade(sample.statsV3),
    history: { ...remade(sample.statsHistory), hidden: [of("barbie"), of("glass")] },
    decade: { items: DECADE.map(film), seen },
    // (last: what it sets is for the story alone)
    story: storyOf(),
  };
}
