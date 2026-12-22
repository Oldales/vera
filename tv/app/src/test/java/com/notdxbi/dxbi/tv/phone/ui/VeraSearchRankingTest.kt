package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.text
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import com.notdxbi.dxbi.tv.phone.ui.search.searchAiKeys
import com.notdxbi.dxbi.tv.phone.ui.search.searchBest
import com.notdxbi.dxbi.tv.phone.ui.search.searchRanked
import com.notdxbi.dxbi.tv.phone.ui.search.searchTops

class VeraSearchRankingTest {

    private data class QueryEntry(
        val query: String,
        val group: String,
        val ask: Boolean,
        val wantName: String,
        val wantIds: Set<String>,
    )

    private data class QueryOutcome(
        val entry: QueryEntry,
        val result: String,
        val place: Int?,
        val firstLabel: String?,
    )

    private fun searchSetDir(): File {
        System.getProperty("vera.searchSetDir")?.let { return File(it) }
        val candidates = listOf(
            File("../../vera/test/search-set"),
            File("../vera/test/search-set"),
            File("vera/test/search-set"),
        )
        return candidates.firstOrNull { it.isDirectory } ?: candidates.first()
    }

    private fun parseWantIds(want: JSONObject): Set<String> {
        val out = LinkedHashSet<String>()
        want.text("id")?.let(out::add)
        val ids = want.optJSONArray("ids")
        if (ids != null) {
            for (i in 0 until ids.length()) {
                if (!ids.isNull(i)) {
                    ids.optString(i).takeIf { it.isNotEmpty() }?.let(out::add)
                }
            }
        }
        return out
    }

    private fun loadQueries(dir: File): List<QueryEntry> {
        val arr = JSONArray(File(dir, "queries.json").readText(Charsets.UTF_8))
        val out = ArrayList<QueryEntry>(arr.length())
        for (i in 0 until arr.length()) {
            val item = arr.getJSONObject(i)
            val want = item.getJSONObject("want")
            out.add(
                QueryEntry(
                    query = item.getString("q"),
                    group = item.optString("group"),
                    ask = item.optBoolean("ask", false),
                    wantName = want.optString("name"),
                    wantIds = parseWantIds(want),
                ),
            )
        }
        return out
    }

    private fun loadBaseline(dir: File): List<String> {
        val obj = JSONObject(File(dir, "baseline.json").readText(Charsets.UTF_8))
        val arr = obj.getJSONArray("passing")
        val out = ArrayList<String>(arr.length())
        for (i in 0 until arr.length()) {
            out.add(arr.getString(i))
        }
        return out
    }

    private fun parseDetails(detailsObj: JSONObject): HashMap<String, JSONObject?> {
        // Preserve explicit JSON null entries so VeraSearchRanking distinguishes
        // "looked up and missing from TMDB" (null value) from "never looked up" (absent key).
        val details = HashMap<String, JSONObject?>(detailsObj.length())
        val keys = detailsObj.keys()
        while (keys.hasNext()) {
            val id = keys.next()
            details[id] = if (detailsObj.isNull(id)) null else detailsObj.getJSONObject(id)
        }
        return details
    }

    private fun parseRows(rowsJson: JSONArray): List<Row> {
        val out = ArrayList<Row>(rowsJson.length())
        for (i in 0 until rowsJson.length()) {
            out.add(Row.from(rowsJson.getJSONObject(i)))
        }
        return out
    }

    private fun formatTitle(t: Title): String {
        val y = t.year?.take(4)?.takeIf { it.isNotEmpty() }
        return if (y != null) "${t.name} ($y)" else t.name
    }

    private fun flagEnabled(name: String): Boolean =
        System.getProperty(name)?.trim()?.lowercase() in setOf("true", "1", "yes")

    @Test
    fun queriesAndBaselineAreConsistent() {
        val dir = searchSetDir()
        assertTrue("Search-set directory not found: ${dir.absolutePath}", dir.isDirectory)

        val queries = loadQueries(dir)
        val answers = JSONObject(File(dir, "answers.json").readText(Charsets.UTF_8))
        val answersQueries = answers.getJSONObject("queries")
        val baseline = loadBaseline(dir)

        val seen = HashSet<String>(queries.size)
        for (entry in queries) {
            assertTrue("\"${entry.query}\" appears twice in queries.json", seen.add(entry.query))
            assertTrue("\"${entry.query}\": no id for ${entry.wantName}", entry.wantIds.isNotEmpty())
        }

        assertFalse("baseline.json passing list should not be empty", baseline.isEmpty())
        for (q in baseline) {
            assertTrue("baseline query \"$q\" is missing from queries.json", q in seen)
            assertTrue("baseline query \"$q\" is missing from answers.json", answersQueries.has(q))
            val rows = parseRows(answersQueries.getJSONObject(q).getJSONArray("rows"))
            assertTrue(
                "baseline query \"$q\" is not fully recorded",
                rows.all { it.state == Load.Ready },
            )
        }
    }

    @Test
    fun baselineQueriesRankWantedTitleFirst() {
        val dir = searchSetDir()
        assertTrue("Search-set directory not found: ${dir.absolutePath}", dir.isDirectory)

        val queries = loadQueries(dir)
        val answers = JSONObject(File(dir, "answers.json").readText(Charsets.UTF_8))
        val answersQueries = answers.getJSONObject("queries")
        val details = parseDetails(answers.getJSONObject("details"))
        val baseline = loadBaseline(dir)

        val outcomes = ArrayList<QueryOutcome>(queries.size)
        for (entry in queries) {
            if (!answersQueries.has(entry.query)) {
                outcomes.add(QueryOutcome(entry, "unrecorded", null, null))
                continue
            }
            val allRows = parseRows(answersQueries.getJSONObject(entry.query).getJSONArray("rows"))
            if (allRows.any { it.state != Load.Ready }) {
                outcomes.add(QueryOutcome(entry, "incomplete", null, null))
                continue
            }
            // The phone loads the first 20 lists of a search (Stremio.search's loadRange 0..20)
            val rows = allRows.take(20)
            val ranked = searchRanked(rows, entry.query)
            val kept = searchBest(ranked, entry.query, details, searchAiKeys(rows))
            val hero = searchTops(kept, entry.query, details).firstOrNull()
            val first = hero ?: kept.firstOrNull()
            val ordered = if (hero != null) listOf(hero) + kept.filter { it !== hero } else kept
            val at = ordered.indexOfFirst { it.id in entry.wantIds }
            val result = when {
                first != null && first.id in entry.wantIds -> "pass"
                at > 0 -> "ranked"
                else -> "missing"
            }
            outcomes.add(
                QueryOutcome(
                    entry = entry,
                    result = result,
                    place = if (at >= 0) at + 1 else null,
                    firstLabel = first?.let(::formatTitle),
                ),
            )
        }

        val pass = outcomes.filter { it.result == "pass" }
        val outcomesByQuery = outcomes.associateBy { it.entry.query }
        val baselineSet = baseline.toHashSet()
        val lost = baseline.filter { q -> outcomesByQuery[q]?.result != "pass" }
        val gained = pass.map { it.entry.query }.filter { it !in baselineSet }

        val report = flagEnabled("vera.searchSetReport")
        val save = flagEnabled("vera.searchSetSave")

        if (report) {
            val recorded = answers.optString("recorded").take(10)
            println("Search set: ${pass.size}/${outcomes.size} first (answers recorded $recorded)")
            for (group in outcomes.map { it.entry.group }.distinct()) {
                val gs = outcomes.filter { it.entry.group == group }
                println("  ${group.padEnd(8)} ${gs.count { it.result == "pass" }}/${gs.size}")
            }
            val misses = outcomes.filter { it.result != "pass" }
            if (misses.isNotEmpty()) {
                println("\nMisses (place of the wanted title; \"not in answers\": no addon returned it):")
                for (m in misses) {
                    val mark = if (m.entry.ask) "?" else " "
                    val reason = when (m.result) {
                        "unrecorded" -> "not recorded (record.mjs)"
                        "incomplete" -> "a list failed while recording (record.mjs --failed)"
                        "missing" -> "not in answers, first was ${m.firstLabel ?: "nothing"}"
                        else -> "#${m.place}, first was ${m.firstLabel ?: "nothing"}"
                    }
                    println("  $mark \"${m.entry.query}\": $reason (wanted ${m.entry.wantName})")
                }
            }
            if (gained.isNotEmpty()) {
                println("\nNow passing, not in the baseline (run with -Dvera.searchSetSave=true): ${gained.joinToString(", ")}")
            }
        }

        if (save) {
            val passingSorted = pass.map { it.entry.query }.sorted()
            assertTrue("Refusing to write empty baseline.json", passingSorted.isNotEmpty())
            val formatted = buildString {
                append("{\n  \"passing\": [\n")
                passingSorted.forEachIndexed { idx, q ->
                    append("    ").append(JSONObject.quote(q))
                    if (idx < passingSorted.lastIndex) append(',')
                    append('\n')
                }
                append("  ]\n}\n")
            }
            File(dir, "baseline.json").writeText(formatted, Charsets.UTF_8)
            println("baseline.json: ${passingSorted.size} passing")
        } else {
            assertEquals(
                "No longer first: " + lost.joinToString(", ") { q ->
                    val o = outcomesByQuery[q]
                    "\"$q\" (${o?.result}, first: ${o?.firstLabel})"
                },
                emptyList<String>(),
                lost,
            )
        }
    }
}
