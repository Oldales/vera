package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.phone.Details
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.VeraTitle
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraAddonUrlAndRestrictTest {

    // -------------------------------------------------------------------------
    // buildResourceUrl / discoverLink / catalogKey
    // -------------------------------------------------------------------------

    @Test
    fun buildResourceUrlStripsManifestPreservesConfigPathAndQueryDropsFragment() {
        val base = "https://addon.example.com/providers=yts/manifest.json?token=SECRET&mode=1#section"
        assertEquals(
            "https://addon.example.com/providers=yts/catalog/movie/top.json?token=SECRET&mode=1",
            buildResourceUrl(base, "catalog", "movie", "top"),
        )
        assertEquals(
            "https://addon.example.com/providers=yts/catalog/movie/top/search=hello%20world.json?token=SECRET&mode=1",
            buildResourceUrl(base, "catalog", "movie", "top", listOf("search" to "hello world")),
        )
    }

    @Test
    fun buildResourceUrlEncodesMultipleExtrasAndPathSegmentsWithPercent20And3A() {
        assertEquals(
            "https://cinemeta.example.com/catalog/movie/top/genre=Action&skip=20.json",
            buildResourceUrl("https://cinemeta.example.com/manifest.json", "catalog", "movie", "top", listOf("genre" to "Action", "skip" to "20")),
        )
        assertEquals(
            "https://cinemeta.example.com/catalog/movie/top/genre=Sci-Fi%20%26%20Fantasy.json",
            buildResourceUrl("https://cinemeta.example.com/manifest.json", "catalog", "movie", "top", listOf("genre" to "Sci-Fi & Fantasy")),
        )
        assertEquals(
            "https://torrentio.example.com/stream/series/tt123%3A1%3A1.json",
            buildResourceUrl("  https://torrentio.example.com/MANIFEST.JSON  ", "stream", "series", "tt123:1:1"),
        )
    }

    @Test
    fun buildResourceUrlHandlesTrailingSlashNonManifestJsonAndRejectsUnsafeSchemes() {
        assertEquals(
            "https://addon.example.com/custom/meta/movie/tt0133093.json",
            buildResourceUrl("https://addon.example.com/custom/", "meta", "movie", "tt0133093"),
        )
        assertEquals(
            "http://127.0.0.1:11470/not-manifest.json/catalog/movie/top.json",
            buildResourceUrl("http://127.0.0.1:11470/not-manifest.json", "catalog", "movie", "top"),
        )
        assertNull(buildResourceUrl("javascript:alert(1)", "meta", "movie", "tt1"))
        assertNull(buildResourceUrl("file:///etc/passwd", "meta", "movie", "tt1"))
        assertNull(buildResourceUrl("stremio://addon.example.com/manifest.json", "meta", "movie", "tt1"))
        assertNull(buildResourceUrl("not a url", "meta", "movie", "tt1"))
    }

    @Test
    fun buildResourceUrlRejectsLegacyStremioV1TransportCaseInsensitively() {
        assertNull(buildResourceUrl("https://legacy.example.com/stremio/v1", "meta", "movie", "tt0133093"))
        assertNull(buildResourceUrl("https://legacy.example.com/STREMIO/V1", "meta", "movie", "tt0133093"))
        assertNull(buildResourceUrl("https://legacy.example.com/prefix/Stremio/V1/?token=1#frag", "catalog", "movie", "top"))
        assertEquals(
            "https://addon.example.com/stremio/v1/meta/movie/tt0133093.json",
            buildResourceUrl("https://addon.example.com/stremio/v1/manifest.json", "meta", "movie", "tt0133093"),
        )
    }

    @Test
    fun discoverLinkAndCatalogKeyFormat() {
        assertEquals(
            "#/discover/https%3A%2F%2Fv3-cinemeta.strem.io%2Fmanifest.json/movie/top%20picks",
            discoverLink("https://v3-cinemeta.strem.io/manifest.json", "movie", "top picks"),
        )
        assertEquals("com.linvo.cinemeta/movie/top", catalogKey("com.linvo.cinemeta", "movie", "top"))
    }

    // -------------------------------------------------------------------------
    // parseAddons / parseAddonBundle / addonServes / catalog filters
    // -------------------------------------------------------------------------

    @Test
    fun parseAddonBundleAndLegacyExtrasAndNullVsEmptyIdPrefixes() {
        val raw = JSONObject(
            """
            {
              "viewer": "v1",
              "stremioProfileId": "p1",
              "settled": true,
              "addons": [
                {
                  "transportUrl": "https://a.example/manifest.json",
                  "manifest": {
                    "id": "a.id",
                    "name": "Addon A",
                    "types": ["movie", "series"],
                    "idPrefixes": ["tt"],
                    "resources": [
                      "catalog",
                      { "name": "meta", "types": ["series"], "idPrefixes": [] },
                      { "name": "stream", "types": ["movie"] }
                    ],
                    "catalogs": [
                      { "id": "board", "type": "movie", "name": "Board", "extra": [{ "name": "genre", "isRequired": false, "options": ["Action", "Comedy"] }] },
                      { "id": "searchOnly", "type": "movie", "extraSupported": ["search"], "extraRequired": ["search"] },
                      { "id": "needRegion", "type": "movie", "extraSupported": ["search", "region"], "extraRequired": ["search", "region"] },
                      { "id": "genreReq", "type": "series", "extra": [{ "name": "genre", "isRequired": true }] }
                    ]
                  }
                },
                {
                  "transportUrl": "https://b.example/manifest.json",
                  "manifest": {
                    "id": "b.id",
                    "name": "Addon B",
                    "types": ["movie"],
                    "idPrefixes": null,
                    "resources": ["meta"]
                  }
                },
                {
                  "transportUrl": "https://c.example/manifest.json",
                  "manifest": {
                    "id": "c.id",
                    "name": "Addon C",
                    "types": ["movie"],
                    "idPrefixes": [],
                    "resources": ["meta"]
                  }
                }
              ]
            }
            """.trimIndent(),
        )

        val bundle = parseAddonBundle(raw)
        assertNotNull(bundle)
        assertEquals("v1", bundle!!.viewer)
        assertEquals("p1", bundle.stremioProfileId)
        assertTrue(bundle.settled)
        assertEquals(3, bundle.addons.size)

        val addonA = bundle.addons[0]
        val addonB = bundle.addons[1]
        val addonC = bundle.addons[2]

        // Full resource with empty [] idPrefixes matches all IDs for its declared types (Core parity).
        assertTrue(addonA.resources[1].full)
        assertTrue(addonServes(addonA, "meta", "series", "tt123"))
        assertTrue(addonServes(addonA, "meta", "series", "kitsu:1"))
        assertFalse(addonServes(addonA, "meta", "movie", "tt123"))
        // Full resource omitting idPrefixes matches all IDs (does NOT fall back to manifest ["tt"]).
        assertTrue(addonA.resources[2].full)
        assertTrue(addonServes(addonA, "stream", "movie", "tt123"))
        assertTrue(addonServes(addonA, "stream", "movie", "kitsu:1"))
        assertFalse(addonServes(addonA, "stream", "series", "tt123"))
        // Short resource inherits manifest types/idPrefixes; null idPrefixes matches any id.
        assertFalse(addonB.resources[0].full)
        assertNull(addonB.idPrefixes)
        assertTrue(addonServes(addonB, "meta", "movie", "anything"))
        // Short resource with empty [] manifest idPrefixes matches all IDs (Core parity).
        assertEquals(emptyList<String>(), addonC.idPrefixes)
        assertTrue(addonServes(addonC, "meta", "movie", "tt123"))
        assertTrue(addonServes(addonC, "meta", "movie", "kitsu:1"))

        // Catalog filters.
        assertEquals(listOf("board"), boardCatalogs(bundle.addons).map { it.catalog.id })
        assertEquals(listOf("searchOnly"), searchCatalogs(bundle.addons).map { it.catalog.id })
        // (genreReq requires a genre but offers none to start from: the core can't open it either)
        assertEquals(listOf("board"), discoverCatalogs(bundle.addons).map { it.catalog.id })
        assertEquals(listOf("Action", "Comedy"), addonA.catalogs[0].extra[0].options)
    }

    @Test
    fun boardAndSearchCatalogsRespectLimits() {
        val catalogs = (1..35).map { i ->
            AddonCatalog(
                id = "c$i",
                type = "movie",
                name = "Cat $i",
                extra = listOf(CatalogExtra("search", isRequired = false)),
            )
        }
        val addon = AddonDescriptor(
            transportUrl = "https://x.example/manifest.json",
            id = "x",
            name = "X",
            types = listOf("movie"),
            idPrefixes = null,
            resources = listOf(AddonResource("catalog", null, null)),
            catalogs = catalogs,
        )
        assertEquals(30, boardCatalogs(listOf(addon)).size)
        assertEquals(20, searchCatalogs(listOf(addon)).size)
        assertEquals(5, boardCatalogs(listOf(addon), limit = 5).size)
        assertEquals(0, searchCatalogs(listOf(addon), limit = 0).size)

        assertNull(parseAddonBundle(null))
        assertEquals(emptyList<AddonDescriptor>(), parseAddons(null))
        assertEquals(emptyList<AddonDescriptor>(), parseAddons(JSONArray()))
    }

    @Test
    fun addonServesMatchesCoreManifestIsResourceSupported() {
        val raw = JSONArray(
            """
            [
              {
                "transportUrl": "https://short.example/manifest.json",
                "manifest": {
                  "id": "short.id",
                  "types": ["movie"],
                  "idPrefixes": ["tt"],
                  "resources": ["meta"]
                }
              },
              {
                "transportUrl": "https://full-no-types.example/manifest.json",
                "manifest": {
                  "id": "full.no.types",
                  "types": ["movie", "series"],
                  "idPrefixes": ["tt"],
                  "resources": [
                    { "name": "meta", "idPrefixes": ["tt"] }
                  ]
                }
              },
              {
                "transportUrl": "https://full-no-prefixes.example/manifest.json",
                "manifest": {
                  "id": "full.no.prefixes",
                  "types": ["series"],
                  "idPrefixes": ["tt"],
                  "resources": [
                    { "name": "meta", "types": ["movie"] }
                  ]
                }
              },
              {
                "transportUrl": "https://full-explicit.example/manifest.json",
                "manifest": {
                  "id": "full.explicit",
                  "types": ["movie"],
                  "idPrefixes": ["tt"],
                  "resources": [
                    { "name": "meta", "types": ["movie"], "idPrefixes": ["kitsu:"] },
                    { "name": "stream", "types": ["movie"], "idPrefixes": [] }
                  ]
                }
              },
              {
                "transportUrl": "https://dup.example/manifest.json",
                "manifest": {
                  "id": "dup.id",
                  "types": ["movie", "series"],
                  "idPrefixes": ["tt"],
                  "resources": [
                    { "name": "meta", "types": ["movie"], "idPrefixes": ["tt"] },
                    { "name": "meta", "types": ["series"], "idPrefixes": ["kitsu:"] },
                    "stream",
                    { "name": "stream", "types": ["anime"], "idPrefixes": ["kitsu:"] }
                  ]
                }
              }
            ]
            """.trimIndent(),
        )
        val addons = parseAddons(raw)
        val shortAddon = addons[0]
        val fullNoTypes = addons[1]
        val fullNoPrefixes = addons[2]
        val fullExplicit = addons[3]
        val dupAddon = addons[4]

        // Short resource inherits top-level types and idPrefixes.
        assertTrue(addonServes(shortAddon, "meta", "movie", "tt1"))
        assertFalse(addonServes(shortAddon, "meta", "movie", "kitsu:1"))
        assertFalse(addonServes(shortAddon, "meta", "series", "tt1"))

        // Full resource with missing types matches NOTHING (no fallback to top-level types).
        assertFalse(addonServes(fullNoTypes, "meta", "movie", "tt1"))
        assertFalse(addonServes(fullNoTypes, "meta", "series", "tt1"))

        // Full resource with missing idPrefixes matches ALL IDs (no fallback to top-level idPrefixes).
        assertTrue(addonServes(fullNoPrefixes, "meta", "movie", "tt1"))
        assertTrue(addonServes(fullNoPrefixes, "meta", "movie", "kitsu:99"))
        assertFalse(addonServes(fullNoPrefixes, "meta", "series", "tt1"))

        // Full resource explicit idPrefixes restricts; empty [] matches ALL IDs.
        assertTrue(addonServes(fullExplicit, "meta", "movie", "kitsu:1"))
        assertFalse(addonServes(fullExplicit, "meta", "movie", "tt1"))
        assertTrue(addonServes(fullExplicit, "stream", "movie", "tt1"))
        assertTrue(addonServes(fullExplicit, "stream", "movie", "anything:1"))

        // Duplicate resource names: only the FIRST matching entry is inspected (.firstOrNull).
        assertTrue(addonServes(dupAddon, "meta", "movie", "tt1"))
        assertFalse(addonServes(dupAddon, "meta", "series", "kitsu:1"))
        assertFalse(addonServes(dupAddon, "meta", "movie", "kitsu:1"))
        assertTrue(addonServes(dupAddon, "stream", "movie", "tt1"))
        assertFalse(addonServes(dupAddon, "stream", "anime", "kitsu:1"))
    }

    @Test
    fun boardCatalogsRequiresCatalogOrMetaResourceAndExcludesSpecialExtras() {
        val raw = JSONArray(
            """
            [
              {
                "transportUrl": "https://cat.example/manifest.json",
                "manifest": {
                  "id": "cat.addon",
                  "resources": ["catalog"],
                  "catalogs": [
                    { "id": "ok-optional", "type": "movie", "extra": [{ "name": "genre", "isRequired": false }, { "name": "skip", "isRequired": false }] },
                    { "id": "skip-last-opt", "type": "series", "extra": [{ "name": "lastVideosIds", "isRequired": false }] },
                    { "id": "skip-cal-opt", "type": "series", "extra": [{ "name": "calendarVideosIds", "isRequired": false }] },
                    { "id": "skip-last-legacy", "type": "series", "extraSupported": ["lastVideosIds"] },
                    { "id": "skip-cal-legacy", "type": "series", "extraSupported": ["calendarVideosIds"], "extraRequired": ["calendarVideosIds"] },
                    { "id": "skip-search-req", "type": "movie", "extra": [{ "name": "search", "isRequired": true }] }
                  ]
                }
              },
              {
                "transportUrl": "https://meta-only.example/manifest.json",
                "manifest": {
                  "id": "meta.addon",
                  "resources": [{ "name": "meta", "types": ["movie"] }],
                  "catalogs": [
                    { "id": "ok-meta-resource", "type": "movie" }
                  ]
                }
              },
              {
                "transportUrl": "https://stream-only.example/manifest.json",
                "manifest": {
                  "id": "stream.addon",
                  "resources": ["stream", "subtitles"],
                  "catalogs": [
                    { "id": "excluded-no-cat-or-meta", "type": "movie" }
                  ]
                }
              },
              {
                "transportUrl": "https://empty-res.example/manifest.json",
                "manifest": {
                  "id": "empty.addon",
                  "resources": [],
                  "catalogs": [
                    { "id": "excluded-empty-res", "type": "movie" }
                  ]
                }
              }
            ]
            """.trimIndent(),
        )
        val addons = parseAddons(raw)
        assertEquals(
            listOf("ok-optional", "ok-meta-resource"),
            boardCatalogs(addons).map { it.catalog.id },
        )
    }

    // -------------------------------------------------------------------------
    // decodeHtmlEntities / epNum / sanitizeAddonName / previewJson / metaJsonToDetailsJson
    // -------------------------------------------------------------------------

    @Test
    fun decodeHtmlEntitiesMatchesVeraTextIncludingSurrogatesAndUnknowns() {
        assertNull(decodeHtmlEntities(null))
        assertEquals("plain text", decodeHtmlEntities("plain text"))
        assertEquals(
            "A'zion & <tag> \"hi\" \u00a0 !",
            decodeHtmlEntities("A&apos;zion &amp; &lt;tag&gt; &quot;hi&quot; &nbsp; &#33;"),
        )
        assertEquals("\uD83D\uDE00", decodeHtmlEntities("&#x1F600;"))
        assertEquals("&#0; &#x110000; &unknown;", decodeHtmlEntities("&#0; &#x110000; &unknown;"))
    }

    @Test
    fun epNumHandlesIntsLongsDoublesAndStrings() {
        assertEquals(0, epNum(null, 0))
        assertEquals(5, epNum(-1, "  ", "abc", 1.5, " 5 ", 9))
        assertEquals(12, epNum(12L))
        assertEquals(7, epNum(7.0))
        assertNull(epNum(null, "", " -3 ", Double.NaN, Double.POSITIVE_INFINITY, "1d", false))
    }

    @Test
    fun sanitizeAddonNameEnforcesLengthAndCharset() {
        assertEquals("Cinemeta", sanitizeAddonName("Cinemeta"))
        assertEquals("A+B: (v1.2) & 'Kids' | Test-1", sanitizeAddonName("A+B: (v1.2) & 'Kids' | Test-1"))
        assertEquals("a".repeat(40), sanitizeAddonName("a".repeat(40)))
        assertEquals("an addon", sanitizeAddonName("a".repeat(41)))
        assertEquals("an addon", sanitizeAddonName(null))
        assertEquals("an addon", sanitizeAddonName("   "))
        assertEquals("an addon", sanitizeAddonName("Bad/Name"))
        assertEquals("an addon", sanitizeAddonName("Evil<script>"))
    }

    @Test
    fun previewJsonAndMetaJsonToDetailsJsonRoundTripIntoDetails() {
        val rawMeta = JSONObject(
            """
            {
              "id": "tt0944947",
              "type": "series",
              "name": "Game of Thrones",
              "poster": "https://img/p.jpg",
              "releaseInfo": "2011-2019",
              "description": "Kings &amp; Queens",
              "links": [
                { "category": "Genres", "name": "Sci-Fi &amp; Fantasy" },
                { "category": "Genres", "name": "Drama" },
                { "category": "imdb", "name": "9.2" },
                { "category": "Cast", "name": "Peter Dinklage" },
                { "category": "Directors", "name": "Tim Van Patten" }
              ],
              "trailerStreams": [{ "ytId": "KPLWWIOCOOQ" }],
              "videos": [
                { "id": "tt0944947:0:1", "name": "Special", "number": "0", "seriesInfo": { "season": 0 }, "description": "Special ep", "watched": true },
                { "id": "tt0944947:2:5", "title": "Ghost", "progress": 45.0, "upcoming": false }
              ]
            }
            """.trimIndent(),
        )

        val preview = previewJson(rawMeta)
        assertEquals("tt0944947", preview.getString("id"))
        assertEquals("poster", preview.getString("shape"))
        assertEquals("9.2", preview.getString("imdb"))
        assertEquals("Kings & Queens", preview.getString("description"))
        assertEquals("KPLWWIOCOOQ", preview.getString("trailer"))
        assertEquals("Sci-Fi & Fantasy", preview.getJSONArray("genres").getString(0))

        val vera = VeraTitle(block = "no", viewer = "Kid", hidden = false, allowed = true, canAllow = false)
        val details = Details.from(metaJsonToDetailsJson(rawMeta, vera))
        assertNotNull(details)
        assertEquals(Load.Ready, details!!.state)
        assertEquals("tt0944947", details.metaId)
        assertEquals(vera, details.vera)
        assertEquals(listOf("Peter Dinklage"), details.cast)
        assertEquals(listOf("Tim Van Patten"), details.directors)
        assertEquals(2, details.videos.size)
        assertEquals(0, details.videos[0].season)
        assertEquals(0, details.videos[0].episode)
        assertTrue(details.videos[0].watched)
        assertEquals(2, details.videos[1].season)
        assertEquals(5, details.videos[1].episode)
        assertEquals(0.45f, details.videos[1].progress!!, 0.001f)

        // Raw addon meta using top-level genres/cast/director/trailers without links or vera.
        val rawFallbackMeta = JSONObject(
            """
            {
              "id": "tt0133093",
              "type": "movie",
              "name": "The Matrix",
              "genres": ["Action &amp; Adventure", "Sci-Fi"],
              "cast": ["Keanu Reeves"],
              "director": ["Lana Wachowski"],
              "trailers": [{ "source": "vKQi3bBA1y8", "type": "Trailer" }]
            }
            """.trimIndent(),
        )
        val fallbackDetails = Details.from(metaJsonToDetailsJson(rawFallbackMeta))!!
        assertNull(fallbackDetails.vera)
        assertEquals(listOf("Action & Adventure", "Sci-Fi"), fallbackDetails.title!!.genres)
        assertEquals(listOf("Keanu Reeves"), fallbackDetails.cast)
        assertEquals(listOf("Lana Wachowski"), fallbackDetails.directors)
        assertEquals("vKQi3bBA1y8", fallbackDetails.title!!.trailer)
    }

    // -------------------------------------------------------------------------
    // VeraRestrict
    // -------------------------------------------------------------------------

    @Test
    fun ratingAgeMatchesUsUkKitsuAndOther() {
        assertEquals(0, ratingAge("us", "G"))
        assertEquals(8, ratingAge("us", "pg"))
        assertEquals(13, ratingAge("us", "PG-13"))
        assertEquals(17, ratingAge("us", "TV-MA"))
        assertNull(ratingAge("us", "NR"))
        assertNull(ratingAge("us", "X"))

        assertEquals(0, ratingAge("uk", "uc"))
        assertEquals(12, ratingAge("uk", "12a"))
        assertEquals(18, ratingAge("uk", "R18+"))
        assertNull(ratingAge("uk", "NC-17"))

        assertEquals(0, ratingAge("kitsu", "G"))
        assertEquals(10, ratingAge("kitsu", "PG"))
        assertEquals(17, ratingAge("kitsu", "R"))
        assertEquals(18, ratingAge("kitsu", "R18"))
        assertNull(ratingAge("kitsu", "PG-13"))

        assertEquals(0, ratingAge("other", "L"))
        assertEquals(0, ratingAge("other", "FSK 0"))
        assertEquals(12, ratingAge("other", "FSK 12"))
        assertEquals(14, ratingAge("other", "14"))
        assertNull(ratingAge("other", "  "))
        assertNull(ratingAge("other", null))
    }

    @Test
    fun rulesSnapshotFromJsonRequiresViewerIdAndParsesHiddenAndAllowed() {
        assertNull(RulesSnapshot.fromJson(null))
        assertNull(RulesSnapshot.fromJson(JSONObject("{}")))
        assertNull(RulesSnapshot.fromJson(JSONObject("""{"viewerId":""}""")))

        val snap = RulesSnapshot.fromJson(
            JSONObject(
                """
                {
                  "viewerId": "v2",
                  "viewerName": "Sam",
                  "stremioId": "s2",
                  "kidsAge": 7,
                  "unlocked": false,
                  "canAllow": false,
                  "hidden": ["movie:tt1", { "key": "series:tt2" }],
                  "allowed": ["movie:tt3"]
                }
                """.trimIndent(),
            ),
        )
        assertNotNull(snap)
        assertEquals("v2", snap!!.viewerId)
        assertEquals(7, snap.kidsAge)
        assertEquals(setOf("movie:tt1", "series:tt2"), snap.hidden)
        assertEquals(setOf("movie:tt3"), snap.allowed)
    }

    @Test
    fun verdictFailsClosedAndAppliesOverridesCorrectly() {
        val kidRules = RulesSnapshot(
            viewerId = "kid1",
            viewerName = "Mia",
            stremioId = "p1",
            kidsAge = 12,
            unlocked = false,
            canAllow = false,
            hidden = setOf("movie:ttHidden", "movie:ttBoth"),
            allowed = setOf("movie:ttAllowed", "movie:ttBoth"),
        )
        val adultRules = kidRules.copy(viewerId = "adult", viewerName = "Alex", kidsAge = 0, canAllow = true)

        // Fail closed on null rules or viewer mismatch.
        assertNull(verdict(null, "kid1", "movie", "tt1", AgeState.Rated(0), listOf("Family")))
        assertNull(verdict(kidRules, "other", "movie", "tt1", AgeState.Rated(0), listOf("Family")))

        // Hidden always beats allowed and adult profile.
        assertEquals(false, verdict(kidRules, "kid1", "movie", "ttHidden", AgeState.Rated(0), listOf("Family")))
        assertEquals(false, verdict(kidRules, "kid1", "movie", "ttBoth", AgeState.Rated(0), listOf("Family")))
        assertEquals(false, verdict(adultRules, null, "movie", "ttHidden", AgeState.Rated(0), listOf("Family")))

        // Allowed overrides kidsAge even with unknown age or grown rating.
        assertEquals(true, verdict(kidRules, "kid1", "movie", "ttAllowed", AgeState.Unknown, null))
        assertEquals(true, verdict(adultRules, "adult", "movie", "tt9", AgeState.Unknown, null))

        // AgeState.Unknown -> null (fail closed).
        assertNull(verdict(kidRules, "kid1", "movie", "tt9", AgeState.Unknown, listOf("Family")))

        // AgeState.Rated.
        assertEquals(true, verdict(kidRules, "kid1", "movie", "tt9", AgeState.Rated(12), null))
        assertEquals(false, verdict(kidRules, "kid1", "movie", "tt9", AgeState.Rated(13), listOf("Family")))

        // AgeState.Unrated genre rules.
        assertNull(verdict(kidRules, "kid1", "movie", "tt9", AgeState.Unrated, null))
        assertEquals(false, verdict(kidRules, "kid1", "movie", "tt9", AgeState.Unrated, emptyList()))
        assertEquals(false, verdict(kidRules, "kid1", "movie", "tt9", AgeState.Unrated, listOf("Animation")))
        assertEquals(true, verdict(kidRules, "kid1", "movie", "tt9", AgeState.Unrated, listOf("Animation", "Family")))
        assertEquals(false, verdict(kidRules, "kid1", "movie", "tt9", AgeState.Unrated, listOf("Family", "Horror")))
        assertEquals(false, verdict(kidRules, "kid1", "movie", "tt9", AgeState.Unrated, listOf("Kids", "Reality-TV")))
    }

    @Test
    fun titleStateHandlesUnlockedCanAllowAndPending() {
        val kidRules = RulesSnapshot("k1", "Mia", "s1", kidsAge = 7, unlocked = false, canAllow = false, hidden = emptySet(), allowed = emptySet())
        assertEquals(VeraTitle("pending", "", hidden = false, allowed = false, canAllow = false), titleState(null, "k1", "movie", "tt1", AgeState.Rated(0), null))
        assertEquals(VeraTitle("pending", "", hidden = false, allowed = false, canAllow = false), titleState(kidRules, "wrong", "movie", "tt1", AgeState.Rated(0), null))

        assertEquals(VeraTitle("pending", "Mia", hidden = false, allowed = false, canAllow = false), titleState(kidRules, "k1", "movie", "tt1", AgeState.Unknown, null))
        assertEquals(VeraTitle("yes", "Mia", hidden = false, allowed = false, canAllow = false), titleState(kidRules, "k1", "movie", "tt1", AgeState.Rated(13), null))
        assertEquals(VeraTitle("no", "Mia", hidden = false, allowed = false, canAllow = false), titleState(kidRules, "k1", "movie", "tt1", AgeState.Rated(7), null))

        // Hidden by the kids profile itself: "hidden" (Unhide), even when it's rated for them or let through.
        val hiding = kidRules.copy(hidden = setOf("movie:tt1"), allowed = setOf("movie:tt1"))
        assertEquals(VeraTitle("hidden", "Mia", hidden = true, allowed = true, canAllow = false), titleState(hiding, "k1", "movie", "tt1", AgeState.Rated(0), null))
        assertEquals(VeraTitle("hidden", "Mia", hidden = true, allowed = true, canAllow = false), titleState(hiding, "k1", "movie", "tt1", AgeState.Unknown, null))

        val unlocked = kidRules.copy(unlocked = true, hidden = setOf("movie:tt1"), allowed = setOf("movie:tt1"))
        assertEquals(VeraTitle("no", "Mia", hidden = true, allowed = true, canAllow = false), titleState(unlocked, "k1", "movie", "tt1", AgeState.Rated(18), null))

        val adult = kidRules.copy(viewerId = "a1", viewerName = "Parent", kidsAge = 0, canAllow = true, allowed = setOf("movie:tt2"))
        assertEquals(VeraTitle("no", "Parent", hidden = false, allowed = true, canAllow = true), titleState(adult, "a1", "movie", "tt2", AgeState.Rated(18), null))
    }

    @Test
    fun filterItemsFailsClosedKeepsBlankIdsAndCollectsPending() {
        val rules = RulesSnapshot(
            viewerId = "k1",
            viewerName = "Mia",
            stremioId = "s1",
            kidsAge = 12,
            unlocked = false,
            canAllow = false,
            hidden = setOf("movie:ttHidden"),
            allowed = setOf("movie:ttAllowed"),
        )
        val blank = JSONObject("""{"name":"Header"}""")
        val safe = JSONObject("""{"type":"movie","id":"ttSafe"}""")
        val hidden = JSONObject("""{"type":"movie","id":"ttHidden"}""")
        val allowed = JSONObject("""{"type":"movie","id":"ttAllowed"}""")
        val adult = JSONObject("""{"type":"movie","id":"ttAdult"}""")
        val pendingUnknown = JSONObject("""{"type":"series","id":"ttPending","genres":["Family"]}""")
        val pendingUnrated = JSONObject("""{"type":"movie","id":"ttUnrated"}""")

        val items = listOf(blank, safe, hidden, allowed, adult, pendingUnknown, pendingUnrated)

        // Mismatched viewer fails closed with empty lists.
        val mismatch = filterItems(rules, "other", items, { _, _ -> AgeState.Rated(0) }, { null })
        assertTrue(mismatch.kept.isEmpty())
        assertTrue(mismatch.pending.isEmpty())

        val result = filterItems(
            rules = rules,
            expectedViewer = "k1",
            items = items,
            ageLookup = { _, id ->
                when (id) {
                    "ttSafe" -> AgeState.Rated(8)
                    "ttAdult" -> AgeState.Rated(17)
                    "ttUnrated" -> AgeState.Unrated
                    else -> AgeState.Unknown
                }
            },
            genreLookup = { obj ->
                obj.optJSONArray("genres")?.let { arr ->
                    (0 until arr.length()).map { arr.getString(it) }
                }
            },
        )

        assertEquals(listOf(blank, safe, allowed), result.kept)
        assertEquals(
            listOf(
                Triple("series", "ttPending", listOf("Family")),
                Triple("movie", "ttUnrated", null),
            ),
            result.pending,
        )
    }

    // ---- Titles their addon marks adult (AdultSafetySpec.lean section 13) ----

    private val marked = listOf(
        """{"id":"flag","type":"movie","name":"A","adult":true}""",
        """{"id":"is","type":"movie","name":"A","isAdult":true}""",
        """{"id":"hint","type":"movie","name":"A","behaviorHints":{"adult":true}}""",
        """{"id":"cert","type":"movie","name":"A","certification":"XXX"}""",
        """{"id":"rated","type":"movie","name":"A","rated":" rx "}""",
        """{"id":"both","type":"movie","name":"A","certification":"NR","rated":"XXX"}""",
        """{"id":"genre","type":"movie","name":"A","genres":["Drama","Adult"]}""",
        """{"id":"one","type":"movie","name":"A","genre":["hentai"]}""",
        """{"id":"object","type":"movie","name":"A","genres":[{"id":1,"name":"Porn"}]}""",
        """{"id":"link","type":"movie","name":"A","links":[{"category":"Genres","name":"Adult"}]}""",
        """{"id":"scalar","type":"movie","name":"A","genre":"Adult"}""",
        """{"id":"text","type":"movie","name":"A","genres":"Pornography"}""",
        """{"id":"scalarObject","type":"movie","name":"A","genre":{"name":"NSFW"}}""",
        """{"id":"beside","type":"movie","name":"A","genres":["Adult"],"links":[{"category":"Genres","name":"Drama"}]}""",
    ).map(::JSONObject)

    private val clean = listOf(
        """{"id":"plain","type":"movie","name":"Adult Beginners"}""",
        """{"id":"false","type":"movie","name":"B","adult":false,"behaviorHints":{"adult":false}}""",
        """{"id":"word","type":"movie","name":"B","genres":["Adult Animation","Young Adult","Adult Swim"],"certification":"R"}""",
        """{"id":"cast","type":"movie","name":"B","links":[{"category":"Cast","name":"Adult"}]}""",
        """{"id":"null","type":"movie","name":"B","genres":null,"rated":null,"links":[null]}""",
    ).map(::JSONObject)

    @Test
    fun aCardKeepsTheAdultMarkOfItsAddonsAnswer() {
        for (m in marked) {
            assertTrue(m.toString(), titleMarkedAdult(m))
            assertTrue(m.toString(), titleMarkedAdult(previewJson(m)))
        }
        for (m in clean) {
            assertFalse(m.toString(), titleMarkedAdult(m))
            assertFalse(m.toString(), previewJson(m).has("adult"))
        }
    }

    @Test
    fun markedTitlesAreCardsOnlyWithAdultOn() {
        val off = RulesSnapshot("a", "A", "", 0, unlocked = false, canAllow = true, hidden = emptySet(), allowed = emptySet())
        val on = off.copy(adultContent = true)
        val cards = (marked + clean).map(::previewJson)
        fun ids(rules: RulesSnapshot, age: AgeState) =
            filterItems(rules, "a", cards, { _, _ -> age }, { null }).kept.map { it.optString("id") }

        val cleanIds = clean.map { it.optString("id") }
        assertEquals(cleanIds, ids(off, AgeState.Rated(0)))
        assertEquals(cards.map { it.optString("id") }, ids(on, AgeState.Unknown))

        // Kids: a low rating doesn't bring one back, nor does a parent's Allow, nor an opt-in from before
        val kids = RulesSnapshot.fromJson(JSONObject("""{"viewerId":"a","kidsAge":12,"adultContent":true,"allowed":["movie:flag"]}"""))!!
        assertEquals(cleanIds, ids(kids, AgeState.Rated(7)))
        // (and none waits for its rating to be looked up)
        val asked = filterItems(kids, "a", cards, { _, _ -> AgeState.Unknown }, { null }).pending.map { it.second }
        assertEquals(cleanIds, asked)
    }
}
