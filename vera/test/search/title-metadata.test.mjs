import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  RECENT_THEATRICAL_DAYS,
  extractMovieRelease,
  classifyStreamState,
  classifyMovieRelease,
  formatReleaseBadge,
  comingWhen,
  comingLabel,
  normalizeBrandBase,
  normalizeCompanyBase,
  brandFamilyKey,
  dedupeBrands,
  selectBrandPills,
} from "../../core/title-metadata.js";

test("extractMovieRelease separates theatrical (2|3) and online (4|5|6) and ignores festival premiere (1)", () => {
  const info = {
    status: "Released",
    release_date: "2026-05-15",
    release_dates: {
      results: [
        {
          iso_3166_1: "FR",
          release_dates: [
            { type: 1, release_date: "2026-05-15T00:00:00.000Z" }, // Cannes premiere (ignored)
            { type: 3, release_date: "2026-11-20T00:00:00.000Z" },
          ],
        },
        {
          iso_3166_1: "US",
          release_dates: [
            { type: 3, release_date: "2026-11-25T00:00:00.000Z" },
            { type: 4, release_date: "2027-01-12T00:00:00.000Z" },
          ],
        },
      ],
    },
  };
  const rel = extractMovieRelease(info);
  assert.deepEqual(rel, {
    status: "Released",
    theatricalDate: "2026-11-20",
    theatricalConfirmed: true,
    onlineDate: "2027-01-12",
  });
});

test("classifyMovieRelease enforces Lean-proved invariants", () => {
  const today = "2026-12-10";

  // 1. Real usable stream always overrides and suppresses badge
  const inTheatersRel = { status: "Released", theatricalDate: "2026-11-25", theatricalConfirmed: true, onlineDate: "2027-01-15" };
  assert.equal(classifyMovieRelease(inTheatersRel, { todayIso: today, streamState: "hasUsable" }).kind, "online");
  assert.equal(formatReleaseBadge(classifyMovieRelease(inTheatersRel, { todayIso: today, streamState: "hasUsable" }), today), null);

  // 2. Past online/digital/physical release -> online (no badge)
  const pastDig = { status: "Released", theatricalDate: "2026-10-01", theatricalConfirmed: true, onlineDate: "2026-12-01" };
  assert.equal(classifyMovieRelease(pastDig, { todayIso: today, streamState: "noStreams" }).kind, "online");

  // 3. Future digital release scheduled while in theaters
  const scheduled = classifyMovieRelease(inTheatersRel, { todayIso: today, streamState: "pending" });
  assert.deepEqual(scheduled, { kind: "digitalScheduled", date: "2027-01-15", camOnly: false });
  assert.equal(formatReleaseBadge(scheduled, today).label, "In theaters · Digital Jan 15, 2027");

  const scheduledCam = classifyMovieRelease(inTheatersRel, { todayIso: today, streamState: "camOnly" });
  assert.deepEqual(scheduledCam, { kind: "digitalScheduled", date: "2027-01-15", camOnly: true });
  assert.equal(formatReleaseBadge(scheduledCam, today).label, "Digital Jan 15, 2027 · CAM only");

  // 3b. Old movie with a future physical/digital re-release (e.g., 1995 film getting a 2027 4K Blu-ray) -> NEVER "In theaters"
  const oldReissue = { status: "Released", theatricalDate: "1995-07-14", theatricalConfirmed: true, onlineDate: "2027-02-10" };
  assert.equal(classifyMovieRelease(oldReissue, { todayIso: today, streamState: "noStreams" }).kind, "online");
  assert.equal(formatReleaseBadge(classifyMovieRelease(oldReissue, { todayIso: today, streamState: "pending" }), today), null);

  // 3c. Festival premiere (type 1 only, no theatrical type 2/3) + future digital date -> "Coming <date>", NOT "In theaters"
  const festStreaming = extractMovieRelease({
    status: "Released",
    release_date: "2026-10-31",
    release_dates: {
      results: [
        { iso_3166_1: "US", release_dates: [{ type: 1, release_date: "2026-10-31T00:00:00.000Z" }, { type: 4, release_date: "2026-12-30T00:00:00.000Z" }] },
      ],
    },
  });
  assert.equal(festStreaming.theatricalConfirmed, false);
  const festVerdict = classifyMovieRelease(festStreaming, { todayIso: today, streamState: "noStreams" });
  assert.deepEqual(festVerdict, { kind: "upcoming", date: "2026-12-30", camOnly: false });
  assert.equal(formatReleaseBadge(festVerdict, today).label, "Coming Dec 30");

  // 3d. Classic film whose release_dates only lists a future theatrical re-release keeps original release_date (>365 days older)
  const classicReissue = extractMovieRelease({
    status: "Released",
    release_date: "1985-07-03",
    release_dates: {
      results: [{ iso_3166_1: "US", release_dates: [{ type: 3, release_date: "2027-03-01T00:00:00.000Z" }] }],
    },
  });
  assert.equal(classicReissue.theatricalDate, "1985-07-03");
  assert.equal(classifyMovieRelease(classicReissue, { todayIso: today, streamState: "noStreams" }).kind, "online");

  // 4. Recent confirmed theatrical (<= 90 days) with no digital date yet -> In theaters
  const recentNoDig = { status: "Released", theatricalDate: "2026-11-20", theatricalConfirmed: true, onlineDate: null };
  const inTh = classifyMovieRelease(recentNoDig, { todayIso: today, streamState: "noStreams" });
  assert.deepEqual(inTh, { kind: "inTheaters", date: null, camOnly: false });
  assert.equal(formatReleaseBadge(inTh, today).label, "In theaters · No digital release");

  const inThCam = classifyMovieRelease(recentNoDig, { todayIso: today, streamState: "camOnly" });
  assert.equal(formatReleaseBadge(inThCam, today).label, "In theaters · CAM only");

  // 4b. Unconfirmed fallback released date (no TMDB theatrical type 2/3) -> NEVER claims "In theaters"
  const unconfirmedRecent = extractMovieRelease(null, "2026-11-25");
  assert.equal(unconfirmedRecent.theatricalConfirmed, false);
  assert.equal(classifyMovieRelease(unconfirmedRecent, { todayIso: today, streamState: "noStreams" }).kind, "online");
  // Unconfirmed future date STILL reports Coming <date>
  const unconfirmedFuture = extractMovieRelease(null, "2027-06-01");
  assert.equal(classifyMovieRelease(unconfirmedFuture, { todayIso: today, streamState: "noStreams" }).kind, "upcoming");

  // 5. Older theatrical movie (>90 days) missing TMDB type 4/5 -> NEVER false-tagged
  const classic = { status: "Released", theatricalDate: "1999-03-31", theatricalConfirmed: true, onlineDate: null };
  assert.equal(classifyMovieRelease(classic, { todayIso: today, streamState: "noStreams" }).kind, "online");
  assert.equal(RECENT_THEATRICAL_DAYS, 90);

  // 6. Future theatrical -> Coming <date>
  const future = { status: "Post Production", theatricalDate: "2027-03-05", onlineDate: null };
  const up = classifyMovieRelease(future, { todayIso: today, streamState: "noStreams" });
  assert.deepEqual(up, { kind: "upcoming", date: "2027-03-05", camOnly: false });
  assert.equal(formatReleaseBadge(up, today).label, "Coming Mar 5, 2027");

  // 7. CAM-only works even with no TMDB dates at all
  const camOnly = classifyMovieRelease(null, { todayIso: today, streamState: "camOnly" });
  assert.deepEqual(camOnly, { kind: "camOnly", date: null, camOnly: true });
  assert.equal(formatReleaseBadge(camOnly, today).label, "CAM only · No digital release");

  // 8. Canceled movie
  const canceled = classifyMovieRelease({ status: "Canceled", theatricalDate: null, onlineDate: null }, { todayIso: today, streamState: "noStreams" });
  assert.equal(canceled.kind, "canceled");
  assert.equal(formatReleaseBadge(canceled, today).label, "Canceled");
});

test("classifyStreamState only lets verified digital sources override TMDB and ignores clips/untagged Other", () => {
  // Untagged "Other" torrent (e.g., misindexed PirateBay SD file on an upcoming movie) never suppresses TMDB badge
  assert.equal(classifyStreamState([{ source: "Other", clip: false, pending: false }], false), "pending");
  assert.equal(classifyStreamState([{ source: "Other", clip: false, pending: false }], true), "noStreams");

  // Verified digital/disc/HDTV ready overrides immediately even before settled
  for (const src of ["WEB", "BluRay", "Remux", "HDTV"]) {
    assert.equal(classifyStreamState([{ source: src, clip: false, pending: false }], false), "hasUsable");
    assert.equal(classifyStreamState([{ source: src, clip: false, pending: true }], false), "pending");
    assert.equal(classifyStreamState([{ source: src, clip: false, pending: true }], true), "hasUsable");
  }

  // All non-clip CAM streams once settled -> camOnly
  assert.equal(
    classifyStreamState([{ source: "CAM", clip: false, pending: false }, { source: "WEB", clip: true, pending: false }], true),
    "camOnly"
  );

  // Mixed CAM + untagged Other never falsely triggers camOnly (avoids false tags on old movies) and never overrides TMDB
  assert.equal(
    classifyStreamState([{ source: "CAM", clip: false, pending: false }, { source: "Other", clip: false, pending: false }], true),
    "noStreams"
  );

  // describeStream CAM regex catches real-world theatrical rips (TELECINE, SemiClean, HDTC, workprint, screener)
  const pluginSrc = fs.readFileSync(path.resolve("dxbi.plugin.js"), "utf8");
  const camReMatch = pluginSrc.match(/else if \((\/[^/]+\/[a-z]*)\)\.test\(all\)\) source = "CAM";|else if \((\/[^/]+\/[a-z]*)\.test\(all\)\) source = "CAM";/);
  assert.ok(camReMatch, "describeStream CAM regex found in dxbi.plugin.js");
  const reLit = camReMatch[1] || camReMatch[2];
  const lastSlash = reLit.lastIndexOf("/");
  const camRe = new RegExp(reLit.slice(1, lastSlash), reLit.slice(lastSlash + 1));
  for (const sample of [
    "The.Hunger.Games.Sunrise.on.the.Reaping.2026.D.TELECINE.1080p.mkv",
    "The.Hunger.Games.L'Alba.Sulla.Mietitura.(2026).1080p.(SemiClean).x265.MD-DDP5.1.ITA-ENG.MTRx.mkv",
    "Movie.2026.1080p.HDTC.x264.mkv",
    "Movie.2026.1080p.HD-CAM.mkv",
    "Movie.2026.WORKPRINT.mkv",
    "Movie.2026.DVDSCR.x264.mkv",
  ]) {
    assert.equal(camRe.test(sample), true, `expected CAM match for ${sample}`);
  }
  assert.equal(camRe.test("The.Odyssey.2026.2160p.WEB-DL.DDP5.1.Atmos.H.265.mkv"), false);
});

test("dedupeBrands collapses regional/feed duplicates and picks canonical main network", () => {
  assert.equal(normalizeBrandBase("Cartoon Network East"), "cartoon network");
  assert.equal(normalizeBrandBase("Cartoon Network West"), "cartoon network");
  assert.equal(normalizeBrandBase("Cartoon Network UK"), "cartoon network");
  assert.equal(normalizeBrandBase("Cartoon Network (US)"), "cartoon network");
  assert.equal(normalizeBrandBase("Cartoon Network - Asia HD"), "cartoon network");
  assert.equal(normalizeBrandBase("BBC One Scotland"), "bbc one");
  assert.equal(normalizeBrandBase("BBC Two"), "bbc two");
  assert.equal(normalizeBrandBase("USA Network"), "usa network");
  assert.equal(normalizeCompanyBase("Madhouse Inc."), "madhouse");
  assert.equal(brandFamilyKey("Cartoon Network Studios"), "cartoon");
  assert.equal(brandFamilyKey("Cartoon Network"), "cartoon");
  assert.equal(brandFamilyKey("Apple TV+"), "apple");
  assert.equal(brandFamilyKey("Apple Studios"), "apple");

  const messyNetworks = [
    { id: 901, kind: "network", name: "Cartoon Network East", logo: null, country: "US" },
    { id: 56, kind: "network", name: "Cartoon Network", logo: "https://image.tmdb.org/t/p/w300/cn.png", country: "US" },
    { id: 902, kind: "network", name: "Cartoon Network UK", logo: "https://image.tmdb.org/t/p/w300/cnuk.png", country: "GB" },
    { id: 80, kind: "network", name: "Adult Swim", logo: "https://image.tmdb.org/t/p/w300/as.png", country: "US" },
  ];
  const deduped = dedupeBrands(messyNetworks, { originCountries: ["US"], kind: "network" });
  assert.deepEqual(deduped.map((x) => [x.id, x.name]), [
    [56, "Cartoon Network"],
    [80, "Adult Swim"],
  ]);
  // Idempotent
  assert.deepEqual(dedupeBrands(deduped, { originCountries: ["US"], kind: "network" }), deduped);

  // Distinct channels stay separate
  const distinct = dedupeBrands([
    { id: 4, name: "BBC One", logo: "/1.png", country: "GB" },
    { id: 99, name: "BBC One Wales", logo: null, country: "GB" },
    { id: 332, name: "BBC Two", logo: "/2.png", country: "GB" },
    { id: 54, name: "Disney Channel", logo: "/dc.png", country: "US" },
    { id: 44, name: "Disney XD", logo: "/dxd.png", country: "US" },
    { id: 2739, name: "Disney+", logo: "/dp.png", country: "US" },
  ], { originCountries: ["GB", "US"] });
  assert.deepEqual(distinct.map((x) => x.name), ["BBC One", "BBC Two", "Disney Channel", "Disney XD", "Disney+"]);
});

test("selectBrandPills suppresses same-brand studio echoes on series Network row", () => {
  const res = selectBrandPills(
    "series",
    [
      { id: 901, kind: "network", name: "Cartoon Network East", logo: null, country: "US" },
      { id: 56, kind: "network", name: "Cartoon Network", logo: "/cn.png", country: "US" },
      { id: 902, kind: "network", name: "Cartoon Network Latin America", logo: null, country: "MX" },
    ],
    [
      { id: 7899, kind: "company", name: "Cartoon Network Studios", logo: "/cns.png", country: "US" },
      { id: 4444, kind: "company", name: "Frederator Studios", logo: "/fred.png", country: "US" },
    ],
    { originCountries: ["US"] }
  );
  assert.equal(res.heading, "Network");
  assert.deepEqual(res.pills.map((x) => x.name), ["Cartoon Network", "Frederator Studios"]);

  // Movies still show Production companies normally
  const film = selectBrandPills("movie", [], [
    { id: 7899, kind: "company", name: "Cartoon Network Studios", logo: "/cns.png", country: "US" },
    { id: 174, kind: "company", name: "Warner Bros. Pictures", logo: "/wb.png", country: "US" },
  ]);
  assert.equal(film.heading, "Production");
  assert.deepEqual(film.pills.map((x) => x.name), ["Cartoon Network Studios", "Warner Bros. Pictures"]);
});

// (the same cases as `aTitleThatIsntOutSaysWhenItComes` in VeraTitleMetadataTest.kt)
test("a title that isn't out says when it comes", () => {
  const now = "2027-01-01";
  const ep = (released, upcoming = false, season = 1) => ({ season, released, upcoming });
  const film = (o = {}) => comingWhen({ type: "movie", ...o }, now);
  const show = (o = {}) => comingWhen({ type: "series", ...o }, now);
  const unsure = (d) => ({ status: null, theatricalDate: d, onlineDate: null, theatricalConfirmed: false });

  // Kaiju No. 8: The Final Mission, as its addon has it: January 1st stands for "2027"
  const kaiju = { status: "Not yet aired", released: "2027-01-01T00:00:00.000Z", year: "2027", release: unsure("2027-01-01") };
  assert.equal(film(kaiju), "2027");
  assert.equal(film({ ...kaiju, release: null }), "2027");
  assert.equal(film({ status: "Not yet aired", released: "2028-01-01", release: unsure("2028-01-01") }), "2028");
  assert.equal(film({ status: "Not yet aired", released: "2026-01-01", year: "2026", release: unsure("2026-01-01") }), "");
  assert.equal(film({ ...kaiju, streamState: "hasUsable" }), null);
  assert.equal(film({ ...kaiju, started: true }), null);

  assert.equal(film({ release: { status: "Post Production", theatricalDate: "2027-03-05", onlineDate: null, theatricalConfirmed: true } }), "2027-03-05");
  assert.equal(film({ released: "2027-03-05T00:00:00.000Z", release: unsure("2027-03-05") }), "2027-03-05");
  assert.equal(film({ release: { theatricalDate: "2028-01-01", onlineDate: null, theatricalConfirmed: true } }), "2028-01-01");
  assert.equal(film({ status: "Upcoming", release: { status: "Released", theatricalDate: "2026-12-20", onlineDate: "2027-01-14", theatricalConfirmed: true } }), null);
  assert.equal(film({ status: "Upcoming", release: { status: "Released", theatricalDate: "2026-05-01", onlineDate: "2026-08-01", theatricalConfirmed: true } }), null);
  assert.equal(film({ release: { status: "Post Production", theatricalDate: "2026-12-29", onlineDate: null, theatricalConfirmed: true } }), null);
  assert.equal(film({ status: "Released", released: "2008-07-18", year: "2008", release: unsure("2008-07-18") }), null);
  assert.equal(film(), null);

  assert.equal(show({ status: "Not yet aired", year: "2027-", episodes: [ep("2027-01-16T15:00:00.000Z", true), ep("2027-01-09T15:00:00.000Z", true)] }), "2027-01-09");
  assert.equal(show({ episodes: [ep("2027-01-09", true), ep(null, true)] }), "2027-01-09");
  assert.equal(show({ episodes: [ep("2026-12-20", false, 0), ep("2027-01-09", true)] }), "2027-01-09");
  assert.equal(show({ status: "Upcoming", episodes: [ep("2026-12-25"), ep("2027-01-08", true)] }), null);
  assert.equal(show({ episodes: [ep("2027-01-01T18:00:00.000Z", true)] }), null);
  assert.equal(show({ episodes: [ep("2027-01-02T00:05:00+09:00", true)] }), null);
  assert.equal(show({ episodes: [ep("2027-01-01T20:00:00-05:00", true)] }), "2027-01-02");
  assert.equal(show({ released: "2028-01-01T00:00:00+09:00" }), "2028");
  assert.equal(show({ episodes: [ep("2027-01-01T99:99:00-99:99", true)] }), null);
  const japan = "2027-01-02T00:05:00+09:00", newYear = "2028-01-01T00:00:00+09:00";
  assert.equal(film({ released: japan, release: extractMovieRelease(null, japan) }), null);
  assert.equal(film({ released: newYear, release: extractMovieRelease(null, newYear) }), "2028");
  const behind = { status: "Post Production", theatricalDate: "2026-12-29", onlineDate: null, theatricalConfirmed: true };
  assert.equal(classifyMovieRelease(behind, { todayIso: now }).kind, "inTheaters");
  assert.equal(show({ episodes: [ep(null), ep(null)] }), null);
  assert.equal(show({ episodes: [ep(null), ep("2027-02-01", true)] }), null);
  assert.equal(show({ status: "Upcoming", episodes: [ep(null), ep(null)] }), "");
  assert.equal(show({ episodes: [ep("2026-12-20", false, null)] }), null, "episodes without a season count");
  assert.equal(show({ year: "2028-" }), "2028");
  assert.equal(show({ released: "2027-07-04T00:00:00.000Z" }), "2027-07-04");
  assert.equal(show({ status: "Planned", year: "2027" }), "2027");
  assert.equal(show({ status: "Continuing", released: "2025-01-10", year: "2025-" }), null);

  assert.equal(comingLabel("2027-01-09", now), "Coming Jan 9");
  assert.equal(comingLabel("2028-03-05", now), "Coming Mar 5, 2028");
  assert.equal(comingLabel("2027", now), "Coming 2027");
  assert.equal(comingLabel("", now), "Coming soon");
});
