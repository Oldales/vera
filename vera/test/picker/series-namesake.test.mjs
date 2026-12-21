import test from "node:test";
import assert from "node:assert/strict";
import {
  createStreamPipeline,
  createEpisodeAliases,
  createStreamPicker,
  veraSeriesYearAllowed,
  veraYearConfirmsIdentity,
  veraSeriesYears,
  veraOnlyThisEpisode,
} from "../../picker/index.js";
import { createCatalog } from "../../reco/catalog.js";

function makeMemoryStorage() {
  const m = new Map();
  return {
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { m.set(k, String(v)); },
    removeItem(k) { m.delete(k); },
  };
}

function makeAvatarMeta() {
  return {
    id: "tt0417299",
    type: "series",
    name: "Avatar: The Last Airbender",
    releaseInfo: "2005–2008",
    released: "2005-02-21T00:00:00.000Z",
    runtime: "23 min",
    videos: [
      { id: "tt0417299:1:1", season: 1, episode: 1, title: "The Boy in the Iceberg", released: "2005-02-21T00:00:00.000Z" },
      { id: "tt0417299:1:2", season: 1, episode: 2, title: "The Avatar Returns", released: "2005-02-21T00:00:00.000Z" },
      { id: "tt0417299:1:3", season: 1, episode: 3, title: "The Southern Air Temple", released: "2005-02-25T00:00:00.000Z" },
    ],
  };
}

function makeRawStream(filename, { title = "", name = "[RD+] Addon\n1080p", idx = 1, extraD = {} } = {}) {
  return {
    st: {
      name,
      title: title || `${filename}\n1080p WEB-DL`,
      url: `https://example.invalid/stream/${idx}`,
      deepLinks: { player: `https://app.strem.io/#/player/s${idx}` },
      behaviorHints: { filename },
    },
    addon: "Torrentio",
    addonKey: "addon:1",
    _extraD: extraD,
  };
}

test("PickerSpec §8: veraSeriesYearAllowed & veraYearConfirmsIdentity match proved invariants", () => {
  // Avatar (2005–2008) vs Netflix 2024
  assert.equal(veraSeriesYearAllowed(false, [2005], [2024], [2024], 2005, 2008), false);
  assert.equal(veraSeriesYearAllowed(false, [2005], [], [2024], 2005, 2008), false);
  assert.equal(veraSeriesYearAllowed(false, [2005], [2024], [2005], 2005, 2008), true);
  assert.equal(veraSeriesYearAllowed(false, [2005], [2024], [2007], 2005, 2008), true);
  // Explicit episode title confirmation never drops on year drift
  assert.equal(veraSeriesYearAllowed(true, [2010], [], [2008], 2010, 2018), true);
  // Adventure Time 2008 pilot on 2010 show (no namesake) stays allowed even without ep title
  assert.equal(veraSeriesYearAllowed(false, [2010], [], [2008], 2010, 2018), true);
  // One Piece (1999–, ongoing) S01E02 vs Netflix 2023
  assert.equal(veraSeriesYearAllowed(false, [1999], [2023], [2023], 1999, 0), false);
  assert.equal(veraSeriesYearAllowed(false, [1999], [], [2023], 1999, 0), false);
  // Ongoing show later episode aired 2024 accepts 2024
  assert.equal(veraSeriesYearAllowed(false, [1999, 2024], [2023], [2024], 1999, 0), true);
  // The Office US (2005–2013) vs UK (2001)
  assert.equal(veraSeriesYearAllowed(false, [2005], [2001], [2001], 2005, 2013), false);
  assert.equal(veraSeriesYearAllowed(false, [2005], [2001], [2009], 2005, 2013), true);
  // Close remake (2020 vs 2022) rejects namesake year when namesake is known
  assert.equal(veraSeriesYearAllowed(false, [2020], [2022], [2022], 2020, 0), false);
  // Revival 1 year after original ended (2008–2013 vs 2014 revival): runEnd stays guarded by !hitsNamesake
  const bbYears = veraSeriesYears(
    { name: "Breaking Bad", releaseInfo: "2008–2013" },
    { id: "tt0903747:1:2", season: 1, episode: 2, released: "2008-01-27" },
    { year: 2008, namesakes: [{ id: "tt999", year: 2014 }] },
  );
  assert.deepEqual(bbYears.acceptedYears, [2008], "runEnd must not enter acceptedYears unguarded");
  assert.equal(veraSeriesYearAllowed(false, bbYears.acceptedYears, bbYears.namesakeYears, [2014], bbYears.runStart, bbYears.runEnd), false);
  assert.equal(veraSeriesYearAllowed(false, bbYears.acceptedYears, [], [2013], bbYears.runStart, bbYears.runEnd), true);
  // Identity confirmation
  assert.equal(veraYearConfirmsIdentity([2005], [2024], [2005]), true);
  assert.equal(veraYearConfirmsIdentity([2005], [2024], [2024]), false);
  assert.equal(veraYearConfirmsIdentity([2005], [2024], []), false);
  assert.equal(veraYearConfirmsIdentity([2020], [2021], [2020]), false);
});

test("Avatar S01E02: drops 2024 year leaks & 2024 pack leaks, emits veraTitleFrag for single-word 'Warriors' (demoted by idConfirmed), and preserves release tags & mega-packs", () => {
  const meta = {
    ...makeAvatarMeta(),
    veraIdentity: { year: 2005, namesakes: [{ id: "tt9018736", year: 2024 }] },
  };
  const state = { metaItem: { content: { type: "Ready", content: meta } } };
  const items = [
    // Explicit 2024 year leaks (must be hard-dropped)
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.2024.S01E02.Warriors.2160p.NF.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.2024.S01E02.2160p.NF.WEB-DL.DDP5.1.Atmos.H.265-FLUX.mkv" } }, d: {} },
    { st: { title: "Avatar.The.Last.Airbender.2024.S01.2160p.NF.WEB-DL-FLUX\nAvatar.The.Last.Airbender.S01E02.2160p.NF.WEB-DL.mkv", behaviorHints: { filename: "Avatar.The.Last.Airbender.S01E02.2160p.NF.WEB-DL.mkv" } }, d: {} },
    // Undated single-word 'Warriors' leaks (emits veraTitleFrag for AI Check, idConfirmed=false so ranked below confirmed 2005 streams)
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.S01E02.Warriors.2160p.NF.WEB-DL.DDP5.1.Atmos.DV.H.265-NTb.mkv" } }, d: {} },
    { st: { title: "NF Best Serials 2015-2026 Vol 1\nAvatar_ The Last Airbender_S01E02_Warriors_1080p_CZ-EN dabing_by_PHDTeam.mp4", behaviorHints: { filename: "Avatar_ The Last Airbender_S01E02_Warriors_1080p_CZ-EN dabing_by_PHDTeam.mp4" } }, d: {} },
    // Good 2005 streams (all must be kept)
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.2005.S01E02.The.Avatar.Returns.1080p.BluRay.x265-QxR.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.2005.S01E02.1080p.BluRay.x265-QxR.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.S01E02.The.Avatar.Returns.1080p.BluRay.x264-CtrlHD.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.S01E02.1080p.BluRay.x265-RARBG.mp4" } }, d: {} },
    // Franchise mega-pack with 2010 Movie in top folder must NOT be false-dropped
    { st: { title: "AVATAR - The Last Airbender 2010 Movie Legend of Korra - 1080p\n1. The Last Airbender (2005-08)/Book 1a - Water (2005)/Avatar (TLA) - S01 E02 - The Avatar Returns (1080p - BluRay).mp4", behaviorHints: { filename: "Avatar (TLA) - S01 E02 - The Avatar Returns (1080p - BluRay).mp4" } }, d: {} },
    // Non-title single words, sub/remux tags, and trailing release groups after SxxEyy must NOT be false-dropped even with hasNamesake
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.S01E02.NORDiC.1080p.BluRay.x264-GRP.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.S01E02.Hardsub.1080p.BluRay.x264-GRP.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.S01E02.Swesub.1080p.BluRay.x264-GRP.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.S01E02.BDRemux.1080p.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.S01E02.Commentary.1080p.BluRay.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.S01E02-GalaxyTV.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "Avatar.The.Last.Airbender.S01E02.The.Avatar.Returns.[2020.Remaster].1080p.mkv" } }, d: {} },
  ];

  veraOnlyThisEpisode(items, state, { videoId: "tt0417299:1:2", type: "series" });
  const byFile = Object.fromEntries(items.map((x) => [x.st.behaviorHints.filename, x.d]));
  assert.equal(byFile["Avatar.The.Last.Airbender.2024.S01E02.Warriors.2160p.NF.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv"], undefined);
  assert.equal(byFile["Avatar.The.Last.Airbender.2024.S01E02.2160p.NF.WEB-DL.DDP5.1.Atmos.H.265-FLUX.mkv"], undefined);
  assert.equal(byFile["Avatar.The.Last.Airbender.S01E02.2160p.NF.WEB-DL.mkv"], undefined, "2024 pack leak dropped");
  assert.equal(byFile["Avatar.The.Last.Airbender.S01E02.Warriors.2160p.NF.WEB-DL.DDP5.1.Atmos.DV.H.265-NTb.mkv"].veraTitleFrag, "Warriors");
  assert.equal(byFile["Avatar.The.Last.Airbender.S01E02.Warriors.2160p.NF.WEB-DL.DDP5.1.Atmos.DV.H.265-NTb.mkv"].idConfirmed, false);
  assert.equal(byFile["Avatar_ The Last Airbender_S01E02_Warriors_1080p_CZ-EN dabing_by_PHDTeam.mp4"].veraTitleFrag, "Warriors");
  assert.equal(byFile["Avatar.The.Last.Airbender.S01E02.Hardsub.1080p.BluRay.x264-GRP.mkv"].veraTitleFrag, "");
  assert.equal(byFile["Avatar.The.Last.Airbender.S01E02.Swesub.1080p.BluRay.x264-GRP.mkv"].veraTitleFrag, "");
  assert.equal(byFile["Avatar.The.Last.Airbender.S01E02.BDRemux.1080p.mkv"].veraTitleFrag, "");
  assert.equal(byFile["Avatar.The.Last.Airbender.S01E02.Commentary.1080p.BluRay.mkv"].veraTitleFrag, "");
  assert.equal(byFile["Avatar.The.Last.Airbender.S01E02-GalaxyTV.mkv"].veraTitleFrag, "");
  assert.equal(byFile["Avatar (TLA) - S01 E02 - The Avatar Returns (1080p - BluRay).mp4"].idConfirmed, true);
});

test("Ongoing show with undated episode preserves later-season air years while still blocking namesake years", () => {
  const dwMeta = {
    id: "tt0436992",
    type: "series",
    name: "Doctor Who",
    releaseInfo: "2005–",
    videos: [{ id: "tt0436992:13:2", season: 13, episode: 2, title: "War of the Sontarans" }], // no released date
  };
  const items = [
    { st: { behaviorHints: { filename: "Doctor.Who.2021.S13E02.1080p.WEB-DL.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "Doctor.Who.1963.S13E02.1080p.mkv" } }, d: {} },
  ];
  veraOnlyThisEpisode(items, { metaItem: { content: { type: "Ready", content: dwMeta } } }, { videoId: "tt0436992:13:2", type: "series" });
  assert.deepEqual(items.map((x) => x.st.behaviorHints.filename), ["Doctor.Who.2021.S13E02.1080p.WEB-DL.mkv"]);

  // With a 2023 namesake on an ongoing show with undated episode, 2023 is still rejected
  const opMeta = {
    id: "tt0388629",
    type: "series",
    name: "One Piece",
    releaseInfo: "1999–",
    veraIdentity: { year: 1999, status: "returning", namesakes: [{ id: "tt11737520", year: 2023 }] },
    videos: [{ id: "tt0388629:1:2", season: 1, episode: 2, title: "Enter the Great Swordsman!" }],
  };
  const opItems = [
    { st: { behaviorHints: { filename: "One.Piece.2023.S01E02.2160p.NF.WEB-DL.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "One.Piece.1999.S01E02.1080p.BluRay.mkv" } }, d: {} },
  ];
  veraOnlyThisEpisode(opItems, { metaItem: { content: { type: "Ready", content: opMeta } } }, { videoId: "tt0388629:1:2", type: "series" });
  assert.deepEqual(opItems.map((x) => x.st.behaviorHints.filename), ["One.Piece.1999.S01E02.1080p.BluRay.mkv"]);
});

test("Non-namesake series never false-drops trailing groups, scene fix tags, edition words, or single-word fragments", () => {
  const bbMeta = {
    id: "tt0903747",
    type: "series",
    name: "Breaking Bad",
    releaseInfo: "2008–2013",
    videos: [{ id: "tt0903747:1:2", season: 1, episode: 2, title: "Cat's in the Bag...", released: "2008-01-27" }],
  };
  const validFiles = [
    "Breaking.Bad.S01E02-GalaxyTV.mkv",
    "Breaking.Bad.S01E02.Ukrainian.1080p.WEB-DL.mkv",
    "Breaking.Bad.S01E02.DIRFIX.720p.HDTV.x264-GRP.mkv",
    "Breaking.Bad.S01E02.CONVERT.720p.HDTV.x264-GRP.mkv",
    "Breaking.Bad.S01E02.Restored.1080p.BluRay.mkv",
    "Breaking.Bad.S01E02.OPENMATTE.1080p.WEB-DL.mkv",
    "Breaking.Bad.S01E02.Mandarin.1080p.WEB-DL.mkv",
  ];
  for (const withNs of [false, true]) {
    const meta = withNs ? { ...bbMeta, veraIdentity: { year: 2008, namesakes: [{ id: "tt999", year: 2024 }] } } : bbMeta;
    const items = validFiles.map((filename) => ({ st: { behaviorHints: { filename } }, d: {} }));
    veraOnlyThisEpisode(items, { metaItem: { content: { type: "Ready", content: meta } } }, { videoId: "tt0903747:1:2", type: "series" });
    assert.deepEqual(items.map((x) => x.st.behaviorHints.filename), validFiles, `all 7 valid streams kept (hasNamesake=${withNs})`);
    assert.ok(items.every((x) => !x.d.veraTitleFrag), `none misclassified as episode title fragment (hasNamesake=${withNs})`);
  }

  // On a non-namesake show, an unknown lone word emits veraTitleFrag for AI Check instead of hard-dropping
  const noNsItems = [{ st: { behaviorHints: { filename: "Breaking.Bad.S01E02.Warriors.1080p.WEB-DL.mkv" } }, d: {} }];
  veraOnlyThisEpisode(noNsItems, { metaItem: { content: { type: "Ready", content: bbMeta } } }, { videoId: "tt0903747:1:2", type: "series" });
  assert.equal(noNsItems.length, 1, "non-namesake single word is not hard-dropped");
  assert.equal(noNsItems[0].d.veraTitleFrag, "Warriors", "emits veraTitleFrag for AI Stream Check");
});

test("Foreign single-word mismatch ('Guerrieri' with Italian show alias) is extracted as veraTitleFrag for AI Stream Check", () => {
  const meta = {
    ...makeAvatarMeta(),
    veraAliases: { shows: ["Avatar: La leggenda di Aang"], episodes: {}, aligned: true },
  };
  const items = [
    { st: { behaviorHints: { filename: "Avatar.La.Leggenda.di.Aang.S01E02.Guerrieri.1080p.ITA.ENG.NF.WEB-DL.x264-MeM.mkv" } }, d: {} },
    { st: { behaviorHints: { filename: "Avatar.La.Leggenda.di.Aang.S01E02.Guerrieri.ITA.ENG.1080p.NF.WEB-DL.x264-MeM.mkv" } }, d: {} },
  ];
  veraOnlyThisEpisode(items, { metaItem: { content: { type: "Ready", content: meta } } }, { videoId: "tt0417299:1:2", type: "series" });
  assert.equal(items.length, 2, "foreign-tagged streams are not hard-dropped without AI check");
  assert.equal(items[0].d.veraTitleFrag, "Guerrieri");
  assert.equal(items[1].d.veraTitleFrag, "Guerrieri ITA");
});

test("Catalog-informed namesake confirmation ranks confirmed 1080p SDR 2005 Avatar ahead of unlabeled 4K DV/HDR Netflix leak", async () => {
  const storage = makeMemoryStorage();
  let settingsObj = { veraStreamPrefer: "" };
  const catalog = createCatalog({
    endpoint: "https://catalog.example.test",
    fetch: async (url) => {
      assert.ok(url.includes("/v1/title/tt0417299"), `unexpected url: ${url}`);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            title: {
              id: "tt0417299",
              imdbId: "tt0417299",
              media: "tv",
              year: 2005,
              runtime: 24,
              net: "Nickelodeon",
              status: "ended",
              namesakes: [{ id: "tt9018736", catalogId: "tv:82452", title: "Avatar: The Last Airbender", year: 2024, runtime: 69, net: "Netflix", status: "returning" }],
            },
          };
        },
      };
    },
  });
  const aliases = createEpisodeAliases({
    store: storage,
    hasTmdbKey: () => false,
    catalogTitleIdentity: (media, id) => catalog.fetchTitleIdentity(media, id),
  });
  const picker = createStreamPicker({ getSettings: () => settingsObj, storage });
  const pipeline = createStreamPipeline({
    picker,
    aliasAdapter: aliases,
    describeStream: (name, all) => ({
      instant: true,
      res: /2160p/i.test(all) ? 2160 : 1080,
      dv: /\bDV\b/.test(all),
      hdr: /\bHDR\b|\bDV\b/.test(all),
      source: /BluRay/i.test(all) ? "BluRay" : "WEB",
      webRip: false,
      lesser: /Ai-Upscale/i.test(all),
      rate: 0,
      rateEst: false,
      size: /2160p/i.test(all) ? 5e9 : 3e8,
      seeds: 50,
      langs: ["English"],
      veraTraits: [],
    }),
  });

  const meta = makeAvatarMeta();
  const warmed = await pipeline.warmTitleIdentityIfNeeded({ meta, type: "series", metaId: "tt0417299" });
  assert.ok(warmed && warmed.namesakes.length === 1 && warmed.namesakes[0].year === 2024);

  const rawEntries = [
    // Unlabeled 4K DV/HDR Netflix leak (no year, no episode title)
    makeRawStream("Avatar.The.Last.Airbender.S01E02.2160p.NF.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv", { name: "[RD+] AIO\n4k", idx: 1 }),
    // Real 2005 1080p SDR stream with episode title
    makeRawStream("Avatar.The.Last.Airbender.S01E02.The.Avatar.Returns.1080p.BluRay.x264-CtrlHD.mkv", { name: "[RD+] Torrentio\n1080p", idx: 2 }),
    // Real 2005 1080p SDR stream with year only
    makeRawStream("Avatar.The.Last.Airbender.2005.S01E02.1080p.BluRay.x265-QxR.mkv", { name: "[RD+] Torrentio\n1080p", idx: 3 }),
    // Real 2005 4K AI-Upscale (lesser = true, idConfirmed = true) -> still loses to real 1080p non-lesser!
    makeRawStream("Avatar.The.Last.Airbender.2005.S01E02.The.Avatar.Returns.2160p.Ai-Upscale.x264-Primi.mkv", { name: "[RD+] Torrentio\n4k", idx: 4 }),
  ];

  const items = pipeline.prepareStreams({
    rawEntries, meta, type: "series", videoId: "tt0417299:1:2", metaId: "tt0417299", warm: false,
  });
  assert.equal(items.length, 4);
  assert.equal(items[0].d.hasNamesake, true);
  assert.equal(items[0].d.idConfirmed, false, "unlabeled 4K leak is NOT identity-confirmed");
  assert.equal(items[1].d.idConfirmed, true, "episode-titled 2005 stream IS confirmed");
  assert.equal(items[2].d.idConfirmed, true, "2005-year stream IS confirmed");
  assert.equal(items[3].d.idConfirmed, true, "2005 AI-upscale IS confirmed (still lesser)");

  const sel = pipeline.selectStreams({ items, videoId: "tt0417299:1:2", metaId: "tt0417299", isMovie: false });
  assert.equal(sel.item.hint.filename, "Avatar.The.Last.Airbender.S01E02.The.Avatar.Returns.1080p.BluRay.x264-CtrlHD.mkv");
  assert.equal(sel.ordered[sel.ordered.length - 1].hint.filename, "Avatar.The.Last.Airbender.S01E02.2160p.NF.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv");
  assert.equal(picker.veraPick.whyAhead(sel.ordered[0], sel.ordered[3], sel.options), "identity");

  // Even if the user has "Prefer streams with: FLUX", a confirmed 2005 stream STILL beats the unconfirmed FLUX leak
  settingsObj = { veraStreamPrefer: "FLUX" };
  const selPrefer = pipeline.selectStreams({ items, videoId: "tt0417299:1:2", metaId: "tt0417299", isMovie: false });
  assert.equal(selPrefer.item.hint.filename, "Avatar.The.Last.Airbender.S01E02.The.Avatar.Returns.1080p.BluRay.x264-CtrlHD.mkv");

  // quickStart refuses to jump the gun on an unconfirmed 4K stream when hasNamesake is true
  settingsObj = { veraStreamPrefer: "" };
  assert.equal(picker.veraPick.quickStart(items[0], Infinity, { hasNamesake: true }), false);
  assert.equal(picker.veraPick.quickStart(items[0], Infinity, { hasNamesake: false }), true);
});

test("Movie namesake protection: Dune (1984) prefers year-confirmed 1984 1080p over undated 4K stream", () => {
  const aliases = createEpisodeAliases({ store: makeMemoryStorage(), hasTmdbKey: () => false });
  aliases.rememberTitleIdentity("tt0087182", {
    media: "movie",
    year: 1984,
    namesakes: [{ id: "tt1160419", year: 2021 }],
  });
  const picker = createStreamPicker({ getSettings: () => ({}) });
  const pipeline = createStreamPipeline({
    picker,
    aliasAdapter: aliases,
    describeStream: (_name, all) => ({
      instant: true,
      res: /2160p/i.test(all) ? 2160 : 1080,
      dv: false,
      hdr: /2160p/i.test(all),
      source: "BluRay",
      webRip: false,
      lesser: false,
      rate: 0,
      rateEst: false,
      size: 4e9,
      seeds: 30,
      langs: ["English"],
      veraTraits: [],
    }),
  });
  const meta = { id: "tt0087182", type: "movie", name: "Dune", releaseInfo: "1984" };
  const rawEntries = [
    makeRawStream("Dune.2160p.BluRay.HDR.mkv", { name: "[RD+] Addon\n4k", idx: 1 }),
    makeRawStream("Dune.1984.1080p.BluRay.x264.mkv", { name: "[RD+] Addon\n1080p", idx: 2 }),
    makeRawStream("Dune.2021.2160p.BluRay.mkv", { name: "[RD+] Addon\n4k", idx: 3 }),
  ];
  const items = pipeline.prepareStreams({ rawEntries, meta, type: "movie", videoId: "tt0087182", metaId: "tt0087182", warm: false });
  assert.equal(items.length, 2, "explicit 2021 file dropped");
  const sel = pipeline.selectStreams({ items, videoId: "tt0087182", metaId: "tt0087182", isMovie: true });
  assert.equal(sel.item.hint.filename, "Dune.1984.1080p.BluRay.x264.mkv");
});

test("Title identity cache persists, ignores older Worker payloads missing namesakes, and clears on account switch", async () => {
  const storage = makeMemoryStorage();
  let calls = 0;
  let workerPayload = { imdbId: "tt0417299", media: "tv", year: 2005, namesakes: null }; // simulates older Worker
  const aliases = createEpisodeAliases({
    store: storage,
    hasTmdbKey: () => false,
    catalogTitleIdentity: async () => { calls++; return workerPayload; },
  });

  // Older Worker without namesakes field must NOT permanently persist empty namesakes
  const first = await aliases.warmTitleIdentity("tt0417299", "tv");
  assert.equal(first, null);
  assert.equal(storage.getItem("vera.titleIdentity"), null);
  assert.equal(calls, 1);

  // Account switch clears miss cache & persisted store
  aliases.clearEpisodeAliases();
  workerPayload = { imdbId: "tt0417299", media: "tv", year: 2005, namesakes: [{ id: "tt9018736", year: 2024 }] };
  const second = await aliases.warmTitleIdentity("tt0417299", "tv");
  assert.equal(second.namesakes.length, 1);
  assert.ok(storage.getItem("vera.titleIdentity"));

  // Subsequent lookup hits RAM cache with zero extra calls
  const third = await aliases.warmTitleIdentity("tt0417299", "tv");
  assert.equal(third.namesakes[0].year, 2024);
  assert.equal(calls, 2);

  // clearEpisodeAliases removes vera.titleIdentity
  aliases.clearEpisodeAliases();
  assert.equal(storage.getItem("vera.titleIdentity"), null);
  assert.equal(aliases.cachedTitleIdentity("tt0417299"), null);
});
