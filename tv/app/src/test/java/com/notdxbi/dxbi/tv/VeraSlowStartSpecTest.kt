package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.VeraQualityChoice
import com.notdxbi.dxbi.tv.playback.VeraSlowStart
import com.notdxbi.dxbi.tv.playback.VeraStartFlow
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * vera/proofs/SlowStartSpec.lean against the shipped rules: every case of its fixture
 * (`lean --run vera/proofs/SlowStartSpec.lean`) must come out the same. The list the page sends (`sent`) is checked
 * against the page's own code in vera/test/picker/slow-start-spec.test.mjs.
 */
class VeraSlowStartSpecTest {
    private val fixture by lazy {
        val dir = System.getProperty("vera.fixturesDir")?.let(::File)
            ?: listOf("../../vera/test/fixtures", "../vera/test/fixtures", "vera/test/fixtures").map(::File).first { it.isDirectory }
        JSONObject(File(dir, "slow-start-spec.json").readText(Charsets.UTF_8))
    }

    private fun JSONArray.objects() = (0 until length()).map(::getJSONObject)

    @Test
    fun theLoadingScreenSpeaksUpExactlyWhenTheSpecDoes() {
        val cases = fixture.getJSONArray("moments").objects()
        for (c in cases) {
            val flow = VeraStartFlow(c.getLong("flow"), c.getInt("best") / 10.0, c.getLong("steadyMs"), c.getInt("steady") / 10.0)
            assertEquals("$c", c.getInt("measured") / 10.0, VeraSlowStart.measuredMbps(flow), 0.0)
            assertEquals("$c", c.getBoolean("slow"), VeraSlowStart.tooSlow(
                c.getLong("age"), c.getBoolean("started"), c.getBoolean("online"), c.getBoolean("waiting"), c.getBoolean("dismissed"),
                c.getInt("file") / 10.0, flow,
            ))
        }
        assertTrue("both answers are in the cases", cases.any { it.getBoolean("slow") } && cases.any { !it.getBoolean("slow") })
    }

    @Test
    fun theOfferIsTheSpecs() {
        for (c in fixture.getJSONArray("offers").objects()) {
            val rates = c.getJSONArray("rates")
            val sent = c.getJSONArray("sent").let { s -> (0 until s.length()).map(s::getInt) }
                .map { VeraQualityChoice("#/player/$it", "1080p", 1080, rates.getInt(it) / 10.0, false) }
            val got = VeraSlowStart.offer(sent, c.getInt("file") / 10.0, c.getInt("speed") / 10.0, c.getString("net"))
            assertEquals("$c", if (c.isNull("offer")) null else "#/player/${c.getInt("offer")}", got?.link)
        }
    }

    @Test
    fun waitsAndTheSecondsKeptBehindAreTheSpecs() {
        for (c in fixture.getJSONArray("waits").objects()) assertEquals("$c", c.getBoolean("go"), VeraSlowStart.goesOn(
            c.getBoolean("ready"), c.getBoolean("stopped"), c.getBoolean("fresh"), c.getBoolean("slow"), c.getBoolean("full"),
            c.getLong("ahead"), c.getLong("waited"),
        ))
        for (c in fixture.getJSONArray("back").objects()) {
            // (unknown memory reaches the code as Media3's C.LENGTH_UNSET, -1)
            val budget = c.getLong("budget").let { if (it == 0L) -1L else it }
            assertEquals("$c", c.getInt("back"), VeraSlowStart.backMs(budget, c.getInt("file") / 10.0, c.getBoolean("heavy")))
        }
    }
}
