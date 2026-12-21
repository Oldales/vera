package com.notdxbi.dxbi.tv

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog
import com.notdxbi.dxbi.tv.diagnostics.VeraNativeMore
import com.notdxbi.dxbi.tv.diagnostics.VeraNativeQueue
import com.notdxbi.dxbi.tv.diagnostics.veraLogVersion
import com.notdxbi.dxbi.tv.diagnostics.veraNativeTraits
import com.notdxbi.dxbi.tv.diagnostics.veraStats

class VeraCrashLogTest {

    private fun fixturesDir(): File {
        System.getProperty("vera.fixturesDir")?.let { return File(it) }
        val candidates = listOf(
            File("../../vera/test/fixtures"),
            File("../vera/test/fixtures"),
            File("vera/test/fixtures"),
        )
        return candidates.firstOrNull { it.isDirectory } ?: candidates.first()
    }

    @Test
    fun nativeStagingFoldsCrashLoopsPreservesInFlightCountsAndIsolatesAccounts() {
        val queue = VeraNativeQueue()
        queue.record("crash", "renderer", null, null, 2)
        repeat(100) { queue.record("crash", "native", "IllegalStateException", 123, 3L + it) }
        assertTrue(queue.claim("account-a")) // First sign-in, offline.
        assertTrue(queue.claim("account-b")) // The first account to drain is a different one.
        assertTrue(queue.pending("account-b", 149).first.isEmpty())

        val (initial, changed) = queue.pending("account-a", 150)
        assertTrue(changed && initial.size == 2)
        val sameCrash = initial.single { it.code == "native" }
        assertEquals(100, sameCrash.count)
        assertEquals(3L, sameCrash.firstAt)
        assertEquals(102L, sameCrash.at)
        assertTrue(initial.all { it.account == "account-a" && it.sealed })

        queue.record("crash", "native", "IllegalStateException", 123, 151, owner = "account-a")
        assertTrue(queue.pending("account-b", 152).first.isEmpty())
        assertFalse(queue.acknowledge("account-b", sameCrash.id))

        queue.record("update", "check", null, null, 153)
        assertEquals("update", queue.pending("account-b", 154).first.single().kind)

        val a = queue.pending("account-a", 155).first
        assertEquals(3, a.size)
        assertEquals(listOf(100, 1), a.filter { it.code == "native" }.map { it.count })

        assertTrue(queue.acknowledge("account-a", sameCrash.id))
        assertEquals(2, queue.pending("account-a", 156).first.size)
        assertEquals(1, queue.pending("account-b", 157).first.size)

        // (round 3: a player failure staged at once, with its release and kind; the same release folds)
        queue.record("player", "failed", null, 4003, 160, "2160p, dv", "http")
        queue.record("player", "failed", null, 4003, 161, "2160p, dv", "http")
        queue.record("player", "failed", null, 4003, 162, "h264", "http")
        // (round 4: two retries with the same traits, each with its own id)
        queue.record("player", "played", null, null, 163, "hevc", "torrent", "kqmpx")
        queue.record("player", "played", null, null, 164, "hevc", "torrent", "ghjkl")
        val players = queue.pending("account-b", 165).first.filter { it.kind == "player" }
        assertEquals(4, players.size)
        assertEquals(2, players.single { it.traits == "2160p, dv" }.count)
        assertEquals(2, players.count { it.code == "played" })
        assertEquals(setOf("kqmpx", "ghjkl"), players.filter { it.code == "played" }.map { it.attempt }.toSet())

        // (round 3: what's recorded belongs to the account signed in now)
        queue.account = "account-c"
        queue.record("crash", "renderer", null, null, 170)
        val cRenderer = queue.pending("account-c", 171).first.single()
        assertEquals("renderer", cRenderer.code)
        assertEquals("account-c", cRenderer.account)

        // (round 7: a failure belongs to the account signed in when it happened, written after another signed in)
        queue.account = "account-d"
        queue.record("player", "failed", null, 4003, 172, owner = "account-c")
        assertTrue(queue.pending("account-c", 173).first.any { it.code == "failed" && it.at == 172L })
        assertTrue(queue.pending("account-d", 174).first.none { it.code == "failed" && it.at == 172L })
    }

    @Test
    fun crashEvictionCapProtectsCrashesOverOrdinaryEntries() {
        // (round 6: 24 crashes: a new crash takes the oldest one's place, an ordinary entry isn't kept)
        val full = VeraNativeQueue("acct")
        repeat(24) { full.record("crash", "native", "E$it", it, 1000L + it) }
        assertTrue(full.record("crash", "native", "E-new", 99, 2000))
        assertEquals(24, full.entries.size)
        assertTrue(full.entries.none { it.error == "E0" })
        assertTrue(full.entries.any { it.error == "E-new" })
        assertFalse(full.record("update", "check", null, null, 2001))
        assertEquals(24, full.entries.size)
    }

    @Test
    fun dailyCountsAggregateAndRollOverIndependentlyOfProblemCap() {
        val q = VeraNativeQueue("a")
        // (a day's playbacks add up in one entry, which waits until the day is over)
        assertTrue(q.tally("a", "2026-11-26", 600, 1000))
        assertTrue(q.tally("a", "2026-11-26", 125, 1001))
        assertEquals(1, q.entries.size)
        val day = q.entries.single()
        assertEquals(2, day.more.stats["playbacks"])
        assertEquals(12, day.more.stats["minutes"])
        assertEquals(725, day.more.stats["playedSeconds"])
        assertTrue(q.pending("a", 1002, "2026-11-26").first.isEmpty())

        val (out, _) = q.pending("a", 1003, "2026-11-27")
        assertEquals("daily", out.single().code)
        assertTrue(out.single().sealed)

        // (once handed over, a new playback that day starts a new entry rather than changing what was sent)
        q.tally("a", "2026-11-26", 60, 1004)
        assertEquals(2, q.entries.count { it.code == "daily" })

        // (another account's playbacks are its own)
        q.tally("b", "2026-11-27", 60, 1005)
        assertEquals(1, q.pending("b", 1006, "2026-11-28").first.single().more.stats["playbacks"])

        // (REV 104: the day's play times go in its entry, the newest medians, and stay when a close has none)
        val t = VeraNativeQueue("a")
        t.tally("a", "2026-11-26", 60, 1, mapOf("playMs" to 3000, "timedPlays" to 1, "bogus" to 5))
        t.tally("a", "2026-11-26", 60, 2)
        assertEquals(3000, t.entries.single().more.stats["playMs"])
        assertEquals(null, t.entries.single().more.stats["bogus"])
        t.tally("a", "2026-11-26", 60, 3, mapOf("playMs" to 2500, "timedPlays" to 2, "frameMs" to 900))
        val tStats = t.entries.single().more.stats
        assertEquals(2500, tStats["playMs"])
        assertEquals(2, tStats["timedPlays"])
        assertEquals(900, tStats["frameMs"])
        assertEquals(3, tStats["playbacks"])

        // (the days don't take the 24 places kept for problems, and a week of them is kept)
        val full = VeraNativeQueue("a")
        repeat(10) { full.tally("a", "2026-11-" + (10 + it), 60, 2000L + it) }
        assertEquals(7, full.entries.size)
        assertTrue(full.entries.none { it.more.stats["day"] == "2026-11-10" })
        repeat(24) { full.record("update", "check", "E$it", it, 3000L + it) }
        assertEquals(31, full.entries.size)
        assertEquals(7, full.entries.count { it.code == "daily" })
        assertTrue(full.record("update", "check", "E-new", 99, 4000))
        assertEquals(7, full.entries.count { it.code == "daily" })
        assertTrue(full.entries.none { it.error == "E0" })
    }

    @Test
    fun veraStatsSanitizesAndDistinctMoreEntriesDoNotFold() {
        // (a playback's numbers: whole numbers and short plain words only)
        val stats = veraStats(
            mapOf(
                "stalls" to 3,
                "outcome" to "gave up",
                "cause" to "HTTP 5xx",
                "bad key!" to 1,
                "link" to "https://x.example/a?b=c",
                "ratio" to 1.5,
                "nothing" to null,
            ),
        )
        assertEquals(
            mapOf<String, Any>("cause" to "HTTP 5xx", "outcome" to "gave up", "stalls" to 3),
            stats,
        )

        // (two playbacks with different numbers stay two entries)
        val p = VeraNativeQueue("a")
        p.record("player", "trouble", null, null, 1, more = VeraNativeMore(stats = veraStats(mapOf("stalls" to 1))))
        p.record("player", "trouble", null, null, 2, more = VeraNativeMore(stats = veraStats(mapOf("stalls" to 2))))
        assertEquals(2, p.entries.size)
    }

    @Test
    fun stagedProblemsFoldOnlyWithinTheirVersionAndKeepItInTheFile() {
        // (REV 189: a beta's or preview's base version, as log-redact.js's veraLogVersion takes it)
        assertEquals("2.38.18900", veraLogVersion("2.38.18900"))
        assertEquals("2.38.587", veraLogVersion("2.38.587.12"))
        assertEquals("2.38.587", veraLogVersion("2.38.587-preview"))
        assertEquals(null, veraLogVersion("abc"))
        assertEquals(null, veraLogVersion("2.38"))
        assertEquals(null, veraLogVersion(""))
        assertEquals(null, veraLogVersion(null))

        val q = VeraNativeQueue("a")
        q.record("crash", "native", "IllegalStateException", 1, 10, version = "2.38.18800")
        q.record("crash", "native", "IllegalStateException", 1, 11, version = "2.38.18800")
        q.record("crash", "native", "IllegalStateException", 1, 12, version = "2.38.18900")
        assertEquals(2, q.entries.size)
        assertEquals(mapOf("2.38.18800" to 2, "2.38.18900" to 1), q.entries.associate { it.version to it.count })

        // (the staging file keeps each entry's version; a file from before REV 189 reads as none)
        val text = org.json.JSONObject().put("account", "a").put("entries", JSONArray(q.entries.map(VeraCrashLog::json))).toString()
        assertEquals(listOf("2.38.18800", "2.38.18900"), VeraCrashLog.parse(text).entries.map { it.version })
        val old = """{"account":"a","entries":[{"id":"x","kind":"crash","code":"native","at":5}]}"""
        assertEquals(null, VeraCrashLog.parse(old).entries.single().version)
        val bad = """{"account":"a","entries":[{"id":"x","kind":"crash","code":"native","at":5,"version":"secret words"}]}"""
        assertEquals(null, VeraCrashLog.parse(bad).entries.single().version)
    }

    @Test
    fun dailyCountsFoldOnlyWithinTheirVersionAndKeepItInTheFile() {
        val day = "2026-11-26"
        val oldVersion = "2.38.587"
        val newVersion = "2.38.589"
        val q = VeraNativeQueue("a")
        q.tally("a", day, 60, 1000)
        q.tally("a", day, 120, 1001, version = oldVersion)
        q.tally("a", day, 180, 1002, version = oldVersion)

        val text = org.json.JSONObject().put("account", "a").put("entries", JSONArray(q.entries.map(VeraCrashLog::json))).toString()
        val restored = VeraCrashLog.parse(text)
        restored.tally("a", day, 240, 1003, version = newVersion)
        assertTrue(restored.pending("a", 1004, day).first.isEmpty())

        val (sent, _) = restored.pending("a", 1005, "2026-11-27")
        assertEquals(3, sent.size)
        assertEquals(mapOf(null to 1, oldVersion to 2, newVersion to 1), sent.associate { it.version to it.more.stats["playbacks"] })
        assertEquals(mapOf(null to 60, oldVersion to 300, newVersion to 240), sent.associate { it.version to it.more.stats["playedSeconds"] })
    }

    @Test
    fun nativeTraitsMatchSharedParityFixture() {
        val fixture = File(fixturesDir(), "native-traits.json")
        assertTrue("Fixture not found: ${fixture.absolutePath}", fixture.isFile)
        val cases = JSONArray(fixture.readText(Charsets.UTF_8))
        assertTrue("Expected at least 8 fixture cases", cases.length() >= 8)
        for (i in 0 until cases.length()) {
            val item = cases.getJSONObject(i)
            val sample = item.getString("sample")
            val expected = item.getString("traits")
            assertEquals(sample, expected, veraNativeTraits(sample))
        }
    }

    @Test
    fun nativeTraitsDetectVc1AndMpeg2InCanonicalOrder() {
        assertEquals("vc1, truehd", veraNativeTraits("Classic.1999.1080p.BluRay.REMUX.VC-1.TrueHD.5.1"))
        assertEquals("vc1, dts", veraNativeTraits("Movie.1080p.VC1.DTS-MA"))
        assertEquals("mpeg2, dts", veraNativeTraits("OldShow.S01E01.480p.DVD.REMUX.MPEG-2.DTS"))
        assertEquals("mpeg2", veraNativeTraits("Clip.MPG2.Stereo"))
        assertEquals("h264, vc1, mpeg2, 10bit", veraNativeTraits("Test x264 VC_1 MPEG2 10bit"))
    }
}
