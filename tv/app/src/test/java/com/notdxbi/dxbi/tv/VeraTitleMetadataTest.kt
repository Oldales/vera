package com.notdxbi.dxbi.tv

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata

class VeraTitleMetadataTest {

    @Test
    fun movieReleaseExtractionAndClassificationMatchSpec() {
        val tmdb = JSONObject(
            """{
              "status": "Released",
              "release_date": "2026-05-15",
              "release_dates": {
                "results": [
                  {
                    "iso_3166_1": "FR",
                    "release_dates": [
                      {"type": 1, "release_date": "2026-05-15T00:00:00.000Z"},
                      {"type": 3, "release_date": "2026-11-20T00:00:00.000Z"}
                    ]
                  },
                  {
                    "iso_3166_1": "US",
                    "release_dates": [
                      {"type": 3, "release_date": "2026-11-25T00:00:00.000Z"},
                      {"type": 4, "release_date": "2027-01-12T00:00:00.000Z"}
                    ]
                  }
                ]
              }
            }""",
        )
        val rel = VeraTitleMetadata.extractMovieRelease(tmdb)!!
        assertEquals("Released", rel.status)
        assertEquals("2026-11-20", rel.theatricalDate)
        assertEquals("2027-01-12", rel.onlineDate)

        val today = "2026-12-10"
        // Real non-CAM stream always suppresses badge
        val withStream = VeraTitleMetadata.classifyMovieRelease(rel, today, VeraTitleMetadata.StreamState.HAS_USABLE)
        assertEquals(VeraTitleMetadata.ReleaseKind.ONLINE, withStream.kind)
        assertNull(VeraTitleMetadata.formatReleaseBadge(withStream, today))

        // Scheduled future digital release
        val scheduled = VeraTitleMetadata.classifyMovieRelease(rel, today, VeraTitleMetadata.StreamState.PENDING)
        assertEquals(VeraTitleMetadata.ReleaseKind.DIGITAL_SCHEDULED, scheduled.kind)
        assertEquals("In theaters · Digital Jan 12, 2027", VeraTitleMetadata.formatReleaseBadge(scheduled, today)!!.label)

        val scheduledCam = VeraTitleMetadata.classifyMovieRelease(rel, today, VeraTitleMetadata.StreamState.CAM_ONLY)
        assertEquals("Digital Jan 12, 2027 · CAM only", VeraTitleMetadata.formatReleaseBadge(scheduledCam, today)!!.label)

        // Past digital release -> online
        val past = VeraTitleMetadata.ReleaseInfo("Released", "2026-10-01", "2026-12-01", theatricalConfirmed = true)
        assertEquals(VeraTitleMetadata.ReleaseKind.ONLINE, VeraTitleMetadata.classifyMovieRelease(past, today, VeraTitleMetadata.StreamState.NO_STREAMS).kind)

        // Old movie with future 4K/physical re-release -> NEVER tagged "In theaters"
        val oldReissue = VeraTitleMetadata.ReleaseInfo("Released", "1995-07-14", "2027-02-10", theatricalConfirmed = true)
        assertEquals(VeraTitleMetadata.ReleaseKind.ONLINE, VeraTitleMetadata.classifyMovieRelease(oldReissue, today, VeraTitleMetadata.StreamState.NO_STREAMS).kind)

        // Festival premiere (type 1 only) + future digital date -> UPCOMING ("Coming Dec 30"), NOT "In theaters"
        val festTmdb = JSONObject(
            """{"status":"Released","release_date":"2026-10-31","release_dates":{"results":[{"iso_3166_1":"US","release_dates":[{"type":1,"release_date":"2026-10-31T00:00:00.000Z"},{"type":4,"release_date":"2026-12-30T00:00:00.000Z"}]}]}}""",
        )
        val festRel = VeraTitleMetadata.extractMovieRelease(festTmdb)!!
        assertFalse(festRel.theatricalConfirmed)
        val festVerdict = VeraTitleMetadata.classifyMovieRelease(festRel, today, VeraTitleMetadata.StreamState.NO_STREAMS)
        assertEquals(VeraTitleMetadata.ReleaseKind.UPCOMING, festVerdict.kind)
        assertEquals("Coming Dec 30", VeraTitleMetadata.formatReleaseBadge(festVerdict, today)!!.label)

        // Classic film whose release_dates only lists a 2027 theatrical re-release keeps original 1985 release_date
        val classicReissueTmdb = JSONObject(
            """{"status":"Released","release_date":"1985-07-03","release_dates":{"results":[{"iso_3166_1":"US","release_dates":[{"type":3,"release_date":"2027-03-01T00:00:00.000Z"}]}]}}""",
        )
        val classicReissue = VeraTitleMetadata.extractMovieRelease(classicReissueTmdb)!!
        assertEquals("1985-07-03", classicReissue.theatricalDate)
        assertEquals(VeraTitleMetadata.ReleaseKind.ONLINE, VeraTitleMetadata.classifyMovieRelease(classicReissue, today, VeraTitleMetadata.StreamState.NO_STREAMS).kind)

        // Older movie (>90 days) missing TMDB digital date -> never false-tagged
        val classic = VeraTitleMetadata.ReleaseInfo("Released", "1999-03-31", null, theatricalConfirmed = true)
        assertEquals(VeraTitleMetadata.ReleaseKind.ONLINE, VeraTitleMetadata.classifyMovieRelease(classic, today, VeraTitleMetadata.StreamState.NO_STREAMS).kind)

        // Recent confirmed theatrical (<=90 days) with no digital date -> In theaters
        val recent = VeraTitleMetadata.ReleaseInfo("Released", "2026-11-20", null, theatricalConfirmed = true)
        val inTh = VeraTitleMetadata.classifyMovieRelease(recent, today, VeraTitleMetadata.StreamState.NO_STREAMS)
        assertEquals(VeraTitleMetadata.ReleaseKind.IN_THEATERS, inTh.kind)
        assertEquals("In theaters · No digital release", VeraTitleMetadata.formatReleaseBadge(inTh, today)!!.label)

        // Unconfirmed fallback released date (no TMDB theatrical type 2/3) -> never claims "In theaters"
        val unconfirmedRecent = VeraTitleMetadata.extractMovieRelease(null, "2026-11-25")!!
        assertFalse(unconfirmedRecent.theatricalConfirmed)
        assertEquals(VeraTitleMetadata.ReleaseKind.ONLINE, VeraTitleMetadata.classifyMovieRelease(unconfirmedRecent, today, VeraTitleMetadata.StreamState.NO_STREAMS).kind)

        // Future theatrical -> Coming
        val future = VeraTitleMetadata.ReleaseInfo("Post Production", "2027-03-05", null)
        val upcoming = VeraTitleMetadata.classifyMovieRelease(future, today, VeraTitleMetadata.StreamState.NO_STREAMS)
        assertEquals(VeraTitleMetadata.ReleaseKind.UPCOMING, upcoming.kind)
        assertEquals("Coming Mar 5, 2027", VeraTitleMetadata.formatReleaseBadge(upcoming, today)!!.label)

        // CAM-only works without TMDB dates
        val camNoTmdb = VeraTitleMetadata.classifyMovieRelease(null, today, VeraTitleMetadata.StreamState.CAM_ONLY)
        assertEquals(VeraTitleMetadata.ReleaseKind.CAM_ONLY, camNoTmdb.kind)
        assertEquals("CAM only · No digital release", VeraTitleMetadata.formatReleaseBadge(camNoTmdb, today)!!.label)
    }

    @Test
    fun streamStateRequiresVerifiedDigitalToOverrideTmdb() {
        val otherOnly = listOf(VeraTitleMetadata.StreamSignal(source = "Other", clip = false, pending = false))
        assertEquals(VeraTitleMetadata.StreamState.PENDING, VeraTitleMetadata.classifyStreamState(otherOnly, settled = false))
        assertEquals(VeraTitleMetadata.StreamState.NO_STREAMS, VeraTitleMetadata.classifyStreamState(otherOnly, settled = true))

        for (src in listOf("WEB", "BluRay", "Remux", "HDTV")) {
            assertEquals(
                VeraTitleMetadata.StreamState.HAS_USABLE,
                VeraTitleMetadata.classifyStreamState(listOf(VeraTitleMetadata.StreamSignal(src)), settled = false),
            )
            assertEquals(
                VeraTitleMetadata.StreamState.PENDING,
                VeraTitleMetadata.classifyStreamState(listOf(VeraTitleMetadata.StreamSignal(src, pending = true)), settled = false),
            )
            assertEquals(
                VeraTitleMetadata.StreamState.HAS_USABLE,
                VeraTitleMetadata.classifyStreamState(listOf(VeraTitleMetadata.StreamSignal(src, pending = true)), settled = true),
            )
        }

        // All non-clip CAM streams once settled -> CAM_ONLY
        val camAndClip = listOf(
            VeraTitleMetadata.StreamSignal(source = "CAM"),
            VeraTitleMetadata.StreamSignal(source = "WEB", clip = true),
        )
        assertEquals(VeraTitleMetadata.StreamState.CAM_ONLY, VeraTitleMetadata.classifyStreamState(camAndClip, settled = true))

        // Mixed CAM + untagged Other -> NO_STREAMS (keeps TMDB badge without false-tagging old movies)
        val mixed = listOf(
            VeraTitleMetadata.StreamSignal(source = "CAM"),
            VeraTitleMetadata.StreamSignal(source = "Other"),
        )
        assertEquals(VeraTitleMetadata.StreamState.NO_STREAMS, VeraTitleMetadata.classifyStreamState(mixed, settled = true))
    }

    @Test
    fun brandDedupeCollapsesRegionalFeedsAndSuppressesStudioEchoes() {
        val rawNets = listOf(
            VeraTitleMetadata.BrandEntry(901, "network", "Cartoon Network East", null, "US"),
            VeraTitleMetadata.BrandEntry(56, "network", "Cartoon Network", "https://img/cn.png", "US"),
            VeraTitleMetadata.BrandEntry(902, "network", "Cartoon Network UK", "https://img/cnuk.png", "GB"),
            VeraTitleMetadata.BrandEntry(903, "network", "Cartoon Network (Latin America)", null, "MX"),
        )
        val rawCos = listOf(
            VeraTitleMetadata.BrandEntry(7899, "company", "Cartoon Network Studios", "https://img/cns.png", "US"),
            VeraTitleMetadata.BrandEntry(4444, "company", "Frederator Studios", "https://img/fred.png", "US"),
        )
        val pills = VeraTitleMetadata.selectSeriesBrandPills(
            networks = rawNets,
            companies = rawCos,
            originCountries = listOf("US"),
            nameOf = { it.name },
            idOf = { it.id },
            logoOf = { it.logo },
            countryOf = { it.country },
        )
        assertEquals(listOf(56 to "Cartoon Network", 4444 to "Frederator Studios"), pills.map { it.id to it.name })

        // Distinct channels stay distinct
        val bbcAndDisney = VeraTitleMetadata.dedupeBrands(
            items = listOf(
                VeraTitleMetadata.BrandEntry(4, "network", "BBC One", "/1.png", "GB"),
                VeraTitleMetadata.BrandEntry(99, "network", "BBC One Scotland", null, "GB"),
                VeraTitleMetadata.BrandEntry(332, "network", "BBC Two", "/2.png", "GB"),
                VeraTitleMetadata.BrandEntry(54, "network", "Disney Channel", "/dc.png", "US"),
                VeraTitleMetadata.BrandEntry(44, "network", "Disney XD", "/dxd.png", "US"),
                VeraTitleMetadata.BrandEntry(2739, "network", "Disney+", "/dp.png", "US"),
            ),
            originCountries = listOf("GB", "US"),
            isCompany = false,
            nameOf = { it.name },
            idOf = { it.id },
            logoOf = { it.logo },
            countryOf = { it.country },
        )
        assertEquals(
            listOf("BBC One", "BBC Two", "Disney Channel", "Disney XD", "Disney+"),
            bbcAndDisney.map { it.name },
        )
    }

    @Test
    fun datesAreReadAndWrittenWithoutJavaTime() {
        assertEquals("2026-12-23", VeraTitleMetadata.todayIsoUtc(20_810L * 86_400_000L + 86_399_999L))
        assertEquals(20_810L, VeraTitleMetadata.parseIsoDays("2026-12-23T10:00:00.000Z"))
        assertNull(VeraTitleMetadata.parseIsoDays("2026-02-30"))
        assertNull(VeraTitleMetadata.parseIsoDays("2026-1-3"))
        assertNull(VeraTitleMetadata.parseIsoDays(null))
        // Android 7 has no java.time and the app isn't desugared: a film's page closed the app there
        val file = java.io.File("src/main/java/com/notdxbi/dxbi/tv/ranking/VeraTitleMetadata.kt")
        assertTrue(file.absolutePath, file.isFile)
        assertFalse(Regex("(?m)^import java\\.time|LocalDate\\.").containsMatchIn(file.readText()))
    }

    @Test
    fun pageFetchAllowsImdbSuggestionsWithoutQueryParamsOnly() {
        assertTrue(VeraHttp.pageFetchAllowed("https://v3.sg.media-imdb.com/suggestion/i/interstellar.json"))
        assertFalse(VeraHttp.pageFetchAllowed("https://v3.sg.media-imdb.com/suggestion/i/interstellar.json?foo=bar"))
        assertFalse(VeraHttp.pageFetchAllowed("https://v3.sg.media-imdb.com/other/path.json"))
    }

    // (the same cases as `comingWhen` in vera/test/search/title-metadata.test.mjs)
    @Test
    fun aTitleThatIsntOutSaysWhenItComes() {
        val now = "2027-01-01"
        fun ep(released: String?, upcoming: Boolean = false, season: Int? = 1) = VeraTitleMetadata.EpisodeFact(season, released, upcoming)
        fun film(
            status: String? = null, released: String? = null, year: String? = null, release: VeraTitleMetadata.ReleaseInfo? = null,
            streams: VeraTitleMetadata.StreamState = VeraTitleMetadata.StreamState.PENDING, started: Boolean = false,
        ) = VeraTitleMetadata.comingWhen("movie", status, released, year, release = release, streamState = streams, started = started, todayIso = now)
        fun show(status: String? = null, released: String? = null, year: String? = null, vararg episodes: VeraTitleMetadata.EpisodeFact) =
            VeraTitleMetadata.comingWhen("series", status, released, year, episodes.toList(), todayIso = now)
        fun unsure(date: String?) = VeraTitleMetadata.ReleaseInfo(theatricalDate = date)

        // Kaiju No. 8: The Final Mission, as its addon has it: January 1st stands for "2027"
        val kaiju = "2027-01-01T00:00:00.000Z"
        assertEquals("2027", film("Not yet aired", kaiju, "2027", unsure("2027-01-01")))
        assertEquals("2027", film("Not yet aired", kaiju, "2027"))
        assertEquals("2028", film("Not yet aired", "2028-01-01", null, unsure("2028-01-01")))
        assertEquals("", film("Not yet aired", "2026-01-01", "2026", unsure("2026-01-01")))
        assertNull("something to play was found", film("Not yet aired", kaiju, "2027", unsure("2027-01-01"), VeraTitleMetadata.StreamState.HAS_USABLE))
        assertNull("it's on the phone", film("Not yet aired", kaiju, "2027", unsure("2027-01-01"), started = true))

        assertEquals("2027-03-05", film(release = VeraTitleMetadata.ReleaseInfo("Post Production", "2027-03-05", null, true)))
        assertEquals("2027-03-05", film(released = "2027-03-05T00:00:00.000Z", release = unsure("2027-03-05")))
        assertEquals("a January 1st from a list of releases is one", "2028-01-01", film(release = VeraTitleMetadata.ReleaseInfo(null, "2028-01-01", null, true)))
        assertNull("in theaters", film("Upcoming", release = VeraTitleMetadata.ReleaseInfo("Released", "2026-12-20", "2027-01-14", true)))
        assertNull("out, and an addon that's behind", film("Upcoming", release = VeraTitleMetadata.ReleaseInfo("Released", "2026-05-01", "2026-08-01", true)))
        assertNull("in theaters, and a status that's behind", film(release = VeraTitleMetadata.ReleaseInfo("Post Production", "2026-12-29", null, true)))
        assertNull(film("Released", "2008-07-18", "2008", unsure("2008-07-18")))
        assertNull("nothing known", film())

        assertEquals("2027-01-09", show("Not yet aired", null, "2027-", ep("2027-01-16T15:00:00.000Z", true), ep("2027-01-09T15:00:00.000Z", true)))
        assertEquals("2027-01-09", show(episodes = arrayOf(ep("2027-01-09", true), ep(null, true))))
        assertEquals("a recap that's out isn't the show", "2027-01-09", show(episodes = arrayOf(ep("2026-12-20", season = 0), ep("2027-01-09", true))))
        assertNull("in the middle of a season", show("Upcoming", episodes = arrayOf(ep("2026-12-25"), ep("2027-01-08", true))))
        assertNull("out today", show(episodes = arrayOf(ep("2027-01-01T18:00:00.000Z", true))))
        assertNull("the 2nd in Japan, out already", show(episodes = arrayOf(ep("2027-01-02T00:05:00+09:00", true))))
        assertEquals("2027-01-02", show(episodes = arrayOf(ep("2027-01-01T20:00:00-05:00", true))))
        assertEquals("2028", show(released = "2028-01-01T00:00:00+09:00"))
        assertNull("no such time: the day as it's written", show(episodes = arrayOf(ep("2027-01-01T99:99:00-99:99", true))))
        val japan = "2027-01-02T00:05:00+09:00"
        assertNull(film(released = japan, release = VeraTitleMetadata.extractMovieRelease(null, japan)))
        val newYear = "2028-01-01T00:00:00+09:00"
        assertEquals("2028", film(released = newYear, release = VeraTitleMetadata.extractMovieRelease(null, newYear)))
        val behind = VeraTitleMetadata.ReleaseInfo("Post Production", "2026-12-29", null, true)
        assertEquals(VeraTitleMetadata.ReleaseKind.IN_THEATERS, VeraTitleMetadata.classifyMovieRelease(behind, now).kind)
        assertNull("no dates at all", show(episodes = arrayOf(ep(null), ep(null))))
        assertNull("no dates for one of them", show(episodes = arrayOf(ep(null), ep("2027-02-01", true))))
        assertEquals("", show("Upcoming", episodes = arrayOf(ep(null), ep(null))))
        assertEquals("2028", show(year = "2028-"))
        assertEquals("2027-07-04", show(released = "2027-07-04T00:00:00.000Z"))
        assertEquals("2027", show("Planned", null, "2027"))
        assertNull(show("Continuing", "2025-01-10", "2025-"))

        assertEquals("Coming Jan 9", VeraTitleMetadata.comingLabel("2027-01-09", now))
        assertEquals("Coming Mar 5, 2028", VeraTitleMetadata.comingLabel("2028-03-05", now))
        assertEquals("Coming 2027", VeraTitleMetadata.comingLabel("2027", now))
        assertEquals("Coming soon", VeraTitleMetadata.comingLabel("", now))
    }
}
