package com.notdxbi.dxbi.tv

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.abs
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.playback.VeraLineWindow
import com.notdxbi.dxbi.tv.playback.VeraNetBudget
import com.notdxbi.dxbi.tv.playback.VeraNetSpeedCore
import com.notdxbi.dxbi.tv.playback.VeraStallGate
import com.notdxbi.dxbi.tv.playback.veraAdmits
import com.notdxbi.dxbi.tv.playback.veraConnEpoch
import com.notdxbi.dxbi.tv.playback.veraEffectiveCap
import com.notdxbi.dxbi.tv.playback.veraHealthyOk
import com.notdxbi.dxbi.tv.playback.veraLimitNote
import com.notdxbi.dxbi.tv.playback.veraMadeHere

/**
 * vera/proofs/NetBudgetSpec.lean against the shipped learner. The fixture (`lean --run vera/proofs/NetBudgetSpec.lean`)
 * holds deterministic traces with two expected outputs per event: `smart`, the shipped rule (REV 143: a stall the
 * playback's own measured connection speed contradicts is ignored, and one that counts sinks toward that speed, never
 * below the lower of the prior and it), and `doc`, the rule before it. Each trace is replayed through a fresh
 * VeraNetSpeedCore as VeraPlayback feeds it: a stall with its speed, the file's rate and the playback's
 * `throughput.lineMbps(now)` (the fixture's `line`). Replayed with no connection measurement, the learner must still
 * give the old results (smart_refines_doc_without_line). The learner computes in whole tenths with the spec's own
 * formulas, so every value must match exactly, rounding ties included (the fixture keeps them: `ties`).
 * The fixture's `gate` and `line` traces check VeraStallGate and VeraLineWindow (sections 13 and 14).
 *
 * `-Dvera.netBudgetReport=true` prints the report (also written to build/reports/vera-netbudget-spec.txt).
 */
class VeraNetBudgetSpecTest {

    private fun fixturesDir(): File {
        System.getProperty("vera.fixturesDir")?.let { return File(it) }
        val candidates = listOf(File("../../vera/test/fixtures"), File("../vera/test/fixtures"), File("vera/test/fixtures"))
        return candidates.firstOrNull { it.isDirectory } ?: candidates.first()
    }

    private val fixture by lazy {
        val f = File(fixturesDir(), "netbudget-spec.json")
        assertTrue("Fixture not found: ${f.absolutePath}", f.isFile)
        JSONObject(f.readText(Charsets.UTF_8))
    }

    private data class Seen(val sample: Double?, val cap: Double?, val mbps: Double?)

    private fun handle(e: JSONObject): Long? = if (e.isNull("handle")) null else e.getLong("handle")

    /**
     * One trace through the real learner: what it stored for the event's bucket, and a query's budget. With [peeks],
     * Settings' read-only `peek` runs before every event, on every bucket and handle, and before a query must give
     * exactly that query's budget (NetBudgetSpec.lean's peek): it must never change what follows.
     */
    private fun replay(events: org.json.JSONArray, withLine: Boolean, peeks: Boolean = false): List<Seen> {
        val core = VeraNetSpeedCore()
        val out = ArrayList<Seen>()
        for (i in 0 until events.length()) {
            val e = events.getJSONObject(i)
            val bucket = e.getString("bucket")
            val t = e.getLong("t")
            var peeked: VeraNetBudget? = null
            if (peeks) {
                for (b in VeraNetSpeedCore.BUCKETS) for (h in listOf(null, 1L, 2L, 9L)) core.peek(b, h, t)
                peeked = core.peek(bucket, handle(e), t)
            }
            var budget: VeraNetBudget? = null
            when (e.getString("op")) {
                "healthy" -> core.recordHealthy(bucket, handle(e), e.getDouble("mbps"), t)
                "stall" -> core.recordStall(bucket, handle(e), e.getDouble("stall"), e.getDouble("file"), t,
                    if (withLine && !e.isNull("line")) e.getDouble("line") else null)
                "played" -> core.recordPlayed(bucket, handle(e), e.getDouble("file"), t)
                "query" -> {
                    budget = core.budget(bucket, handle(e), t)
                    if (peeks) assertEquals("peek before the query at step $i", budget, peeked)
                }
            }
            out += Seen(core.sample(bucket)?.mbps, budget?.cap, budget?.mbps)
        }
        return out
    }

    private fun expected(o: JSONObject): Seen {
        val b = o.optJSONObject("budget")
        return Seen(if (o.isNull("sample")) null else o.getDouble("sample"), b?.getDouble("cap"), b?.getDouble("mbps"))
    }

    // (exact: both sides are whole tenths over 10.0)
    private fun same(a: Double?, b: Double?) = a == b
    private fun same(a: Seen, b: Seen) = same(a.sample, b.sample) && same(a.cap, b.cap) && same(a.mbps, b.mbps)

    private class Diff(val trace: String, val step: Int, val event: String, val want: Seen, val got: Seen)

    private fun compare(model: String, withLine: Boolean, peeks: Boolean = false): Pair<Int, List<Diff>> {
        val traces = fixture.getJSONArray("traces")
        val diffs = ArrayList<Diff>()
        var events = 0
        for (i in 0 until traces.length()) {
            val tr = traces.getJSONObject(i)
            val evs = tr.getJSONArray("events")
            val want = tr.getJSONArray(model)
            val got = replay(evs, withLine, peeks)
            events += evs.length()
            for (k in 0 until evs.length()) {
                val w = expected(want.getJSONObject(k))
                if (!same(w, got[k])) {
                    diffs += Diff(tr.get("id").toString(), k, evs.getJSONObject(k).toString(), w, got[k])
                    break // later steps of the same trace follow from the first difference
                }
            }
        }
        return events to diffs
    }

    private fun report(text: String) {
        File("build/reports").mkdirs()
        File("build/reports/vera-netbudget-spec.txt").appendText(text + "\n")
        if (System.getProperty("vera.netBudgetReport") == "true") println(text)
    }

    /** Every stored speed and budget the learner gives, fed as VeraPlayback feeds it, is what the shipped model says. */
    @Test
    fun learnerMatchesShippedModel() {
        val (events, diffs) = compare("smart", withLine = true)
        val traces = fixture.getJSONArray("traces").length()
        report("shipped model (REV 143): $traces traces, $events events, ${diffs.size} traces differ" +
            diffs.take(10).joinToString("") { "\n  trace ${it.trace} step ${it.step} ${it.event}\n    want ${it.want}\n    got  ${it.got}" })
        assertTrue("VeraNetSpeedCore differs from NetBudgetSpec.lean's smartRule in ${diffs.size} traces: " +
            diffs.take(3).joinToString { "trace ${it.trace} step ${it.step}: want ${it.want}, got ${it.got}" }, diffs.isEmpty())
    }

    /** The fixture keeps traces with rounding ties and exact threshold ratios, and the learner matches those too. */
    @Test
    fun tiesAreInTheFixture() {
        val traces = fixture.getJSONArray("traces")
        val ties = (0 until traces.length()).count { traces.getJSONObject(it).getBoolean("ties") }
        report("traces with a rounding tie or an exact threshold: $ties of ${traces.length()}")
        assertTrue("expected the fixture to exercise ties, got $ties", ties >= 50)
    }

    /** Settings' peek, run before every event, changes nothing and gives what the next pick's query gives. */
    @Test
    fun peekChangesNothing() {
        val (events, diffs) = compare("smart", withLine = true, peeks = true)
        report("with Settings peeking before every event: $events events, ${diffs.size} traces differ")
        assertTrue("peek changed the learner in ${diffs.size} traces: " +
            diffs.take(3).joinToString { "trace ${it.trace} step ${it.step}: want ${it.want}, got ${it.got}" }, diffs.isEmpty())
    }

    /** VeraStallGate = NetBudgetSpec.lean's gateStep: the same writes for every fixture trace. */
    @Test
    fun stallGateMatchesSpec() {
        val gates = fixture.getJSONArray("gate")
        assertTrue(gates.length() >= 100)
        for (i in 0 until gates.length()) {
            val g = gates.getJSONObject(i)
            val evs = g.getJSONArray("events")
            val want = g.getJSONArray("writes")
            val gate = VeraStallGate()
            for (k in 0 until evs.length()) {
                val wrote = when (val e = evs.getString(k)) {
                    "begin" -> { gate.begin(); false }
                    "finish" -> { gate.finish(); false }
                    // (the learner's answer is the fixture's: "taken" or "refused")
                    else -> gate.attempt { e == "taken" }
                }
                assertEquals("gate trace $i step $k", want.getBoolean(k), wrote)
            }
        }
        report("stall gate: ${gates.length()} traces")
    }

    /** VeraLineWindow = NetBudgetSpec.lean's lineSamples: the same bursts at every query of every fixture trace. */
    @Test
    fun lineWindowMatchesSpec() {
        val lines = fixture.getJSONArray("line")
        assertTrue(lines.length() >= 100)
        var queries = 0
        var evenMedians = 0
        var extraQueries = 0
        for (i in 0 until lines.length()) {
            val evs = lines.getJSONArray(i)
            val w = VeraLineWindow()
            for (k in 0 until evs.length()) {
                val e = evs.getJSONObject(k)
                when (e.getString("op")) {
                    "network" -> w.networkChanged()
                    "burst" -> w.add(e.getLong("t"), e.getDouble("mbps"))
                    "query" -> {
                        queries++
                        val want = e.getJSONArray("want").let { a -> (0 until a.length()).map { a.getDouble(it) } }
                        val t = e.getLong("t")
                        // (the burst in progress, when the query has one: VeraThroughput.lineMbps hands it over)
                        val extra = e.optJSONArray("extra")?.let { it.getLong(0) to it.getDouble(1) }
                        assertEquals("line trace $i step $k", want, w.samples(t, extra))
                        val median = w.mbps(t, extra)
                        if (e.isNull("median")) assertEquals("line trace $i step $k median", null, median)
                        else {
                            assertTrue("line trace $i step $k median", median != null)
                            assertEquals("line trace $i step $k median", e.getDouble("median"), median!!, 1e-9)
                            if (want.size % 2 == 0) evenMedians++
                            if (extra != null) extraQueries++
                        }
                    }
                }
            }
        }
        report("line window: ${lines.length()} traces, $queries queries ($evenMedians even medians, $extraQueries with the burst in progress)")
        assertTrue(queries >= 100)
        assertTrue(evenMedians >= 20)
        assertTrue(extraQueries >= 20)
    }

    /** veraAdmits = NetBudgetSpec.lean's admits (section 15): which opens' bytes count, for every fixture case. */
    @Test
    fun connectionAdmissionMatchesSpec() {
        val cases = fixture.getJSONArray("admit")
        assertTrue(cases.length() >= 64)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            assertEquals("admit case $i", c.getBoolean("admits"), veraAdmits(c.getInt("epoch"), c.getInt("asked"), c.getInt("conn")))
        }
        report("connection admission: ${cases.length()} cases")
    }

    /**
     * veraConnEpoch = NetBudgetSpec.lean's connEpoch (section 15): the epoch a socket was made on, a playback's own note
     * or another client's stamp on the shared pool (-1, the spec's none, when it can't be known).
     */
    @Test
    fun connectionEpochMatchesSpec() {
        val cases = fixture.getJSONArray("conn")
        assertTrue(cases.length() >= 300)
        fun handle(a: org.json.JSONArray, i: Int): Long? = if (a.isNull(i)) null else a.getLong(i)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val own = if (c.isNull("own")) null else c.getInt("own")
            val netsJson = c.getJSONArray("nets")
            val nets = (0 until netsJson.length()).map { j -> netsJson.getJSONArray(j).let { it.getLong(0) to handle(it, 1) } }
            val stamp = c.optJSONArray("stamp")?.let { VeraHttp.VeraConnStamp(it.getLong(0), handle(it, 1)) }
            val want = if (c.isNull("epoch")) -1 else c.getInt("epoch")
            assertEquals("conn case $i", want, veraConnEpoch(own, nets, stamp))
        }
        report("connection epochs: ${cases.length()} cases")
    }

    /**
     * veraMadeHere = NetBudgetSpec.lean's madeHere (section 15): whether the socket a call acquired is the one it just
     * connected. The spec's handshake ids become distinct objects (equal ids, the same object), as OkHttp's are.
     */
    @Test
    fun madeHereMatchesSpec() {
        val cases = fixture.getJSONArray("made")
        assertTrue(cases.length() >= 30)
        val handshakes = HashMap<Int, Any>()
        fun hs(c: org.json.JSONObject, key: String): Any? = if (c.isNull(key)) null else handshakes.getOrPut(c.getInt(key)) { Any() }
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            assertEquals("made case $i", c.getBoolean("made"),
                veraMadeHere(c.getBoolean("connected"), hs(c, "tls"), hs(c, "got"), c.getBoolean("multiplexed")))
        }
        report("socket claims: ${cases.length()} cases")
    }

    /** veraHealthyOk = NetBudgetSpec.lean's healthyOk (section 16): no healthy write straight after a stall. */
    @Test
    fun healthyAfterStallMatchesSpec() {
        val cases = fixture.getJSONArray("healthy")
        assertTrue(cases.length() >= 100)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val stall = c.optJSONArray("stall")
            val ok = veraHealthyOk(c.getInt("epoch"), c.getLong("played"), stall?.getInt(0) ?: -1, stall?.getLong(1) ?: 0L)
            assertEquals("healthy case $i", c.getBoolean("ok"), ok)
        }
        report("healthy after a stall: ${cases.length()} cases")
    }

    /** With no connection measurement (a stall before any burst), it is exactly the rule before REV 143. */
    @Test
    fun learnerWithoutLineMatchesDocumentedModel() {
        val (events, diffs) = compare("doc", withLine = false)
        report("without a connection measurement = REV 142's documented model: $events events, ${diffs.size} traces differ")
        assertTrue("Without lineMbps the learner differs from the documented model in ${diffs.size} traces: " +
            diffs.take(3).joinToString { "trace ${it.trace} step ${it.step}: want ${it.want}, got ${it.got}" }, diffs.isEmpty())
    }

    /** The fixture itself: the two models part only after a stall that came with a connection measurement. */
    @Test
    fun modelsDifferOnlyWhereALineWasMeasured() {
        val traces = fixture.getJSONArray("traces")
        var differ = 0
        for (i in 0 until traces.length()) {
            val tr = traces.getJSONObject(i)
            val evs = tr.getJSONArray("events")
            val doc = tr.getJSONArray("doc")
            val smart = tr.getJSONArray("smart")
            val first = (0 until evs.length()).firstOrNull { !same(expected(doc.getJSONObject(it)), expected(smart.getJSONObject(it))) } ?: continue
            differ++
            assertTrue("trace ${tr.get("id")} parts at step $first with no measured stall before it",
                (0..first).any { evs.getJSONObject(it).optBoolean("lineCounts", false) })
        }
        report("the models part in $differ of ${traces.length()} traces, each after a stall with a measured connection")
    }

    /** The limit Settings shows is the one the picker applies: NetBudgetSpec.lean's effectiveCap, every fixture case. */
    @Test
    fun shownLimitIsEffectiveCap() {
        val caps = fixture.getJSONArray("caps")
        for (i in 0 until caps.length()) {
            val c = caps.getJSONObject(i)
            val budget = if (c.isNull("budget")) null else c.getDouble("budget")
            val got = veraEffectiveCap(c.getDouble("manual"), c.getBoolean("adaptive"), budget)
            assertTrue("case $c: got $got", abs(got - c.getDouble("cap")) < 1e-9)
        }
        report("shown limit = effectiveCap: ${caps.length()} cases")
    }

    /**
     * (REV 144, fix 3) The network's limit is a soft one after resolution (PickerSpec.lean's netTier): it never lowers
     * Biggest stream to pick, which has no "Now N" note; Adapt to connection speed says which files come first.
     */
    @Test
    fun limitNoteSaysTheNetworkOrdersOnly() {
        val caps = fixture.getJSONArray("caps")
        for (i in 0 until caps.length()) {
            val c = caps.getJSONObject(i)
            val manual = c.getDouble("manual")
            val on = c.getBoolean("adaptive")
            val budget = if (c.isNull("budget")) null else VeraNetBudget(c.getDouble("budget"), "vpn", c.getDouble("budget") / 0.6)
            assertEquals("case $c", null, veraLimitNote("veraMaxRate", manual, on, budget))
            val note = veraLimitNote("veraAdaptiveRate", manual, on, budget)
            if (!on) assertEquals("case $c", null, note)
            else if (budget == null) assertEquals("case $c", "Nothing learned on this network yet", note)
            else assertTrue("case $c: $note", note!!.startsWith("VPN: about ") && (note.contains("come first at each quality") || note.contains("carries anything up to Biggest stream to pick")))
        }
        assertEquals("VPN: about 15.8 Mbit/s, so files up to 9.5 come first at each quality",
            veraLimitNote("veraAdaptiveRate", 25.0, true, VeraNetBudget(9.5, "vpn", 15.8)))
        assertEquals("Wi-Fi: about 57 Mbit/s, carries anything up to Biggest stream to pick",
            veraLimitNote("veraAdaptiveRate", 25.0, true, VeraNetBudget(40.0, "wifi", 57.0)))
    }

    /** After forgetting (NetBudgetSpec.lean's forget): no budget anywhere, then the first measurement is the estimate. */
    @Test
    fun forgetStartsFresh() {
        val traces = fixture.getJSONArray("traces")
        val fresh = fixture.getJSONArray("fresh")
        assertTrue(fresh.length() >= 30)
        for (i in 0 until minOf(traces.length(), 60)) {
            val evs = traces.getJSONObject(i).getJSONArray("events")
            for (k in 0 until fresh.length()) {
                val f = fresh.getJSONObject(k)
                val core = VeraNetSpeedCore()
                replayInto(core, evs)
                core.clear()
                for (b in listOf("wifi", "mobile data", "vpn", "ethernet")) {
                    assertEquals("after forget, $b", null, core.budget(b, null, 1000L))
                    assertEquals("after forget, $b with a handle", null, core.budget(b, 9L, 1000L))
                }
                val core2 = VeraNetSpeedCore()
                replayInto(core2, evs)
                core2.clear()
                core2.recordHealthy(f.getString("bucket"), null, f.getDouble("mbps"), 1000L)
                val b = core2.budget(f.getString("bucket"), null, 1000L)
                val want = f.getJSONObject("budget")
                assertTrue("fresh $f: got $b", b != null && b.cap == want.getDouble("cap") && b.mbps == want.getDouble("mbps"))
            }
        }
    }

    private fun replayInto(core: VeraNetSpeedCore, events: org.json.JSONArray) {
        for (i in 0 until events.length()) {
            val e = events.getJSONObject(i)
            val bucket = e.getString("bucket")
            val t = e.getLong("t")
            when (e.getString("op")) {
                "healthy" -> core.recordHealthy(bucket, handle(e), e.getDouble("mbps"), t)
                "stall" -> core.recordStall(bucket, handle(e), e.getDouble("stall"), e.getDouble("file"), t, if (e.isNull("line")) null else e.getDouble("line"))
                "played" -> core.recordPlayed(bucket, handle(e), e.getDouble("file"), t)
                "query" -> core.budget(bucket, handle(e), t)
            }
        }
    }
}
