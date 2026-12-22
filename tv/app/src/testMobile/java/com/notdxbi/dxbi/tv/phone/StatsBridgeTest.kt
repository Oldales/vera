package com.notdxbi.dxbi.tv.phone

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class StatsBridgeTest {
    private val asked = mutableListOf<Triple<String, String, String?>>()
    private var answer: Any? = null
    private val ask: StatsAsk = { method, args, viewer -> asked += Triple(method, args.toString(), viewer); answer }

    @Test fun everyCallHandsOnItsTextAndViewer() = runBlocking {
        val stats = StatsBridge(ask)
        val story = StoryBridge(ask)
        answer = JSONObject().put("ok", true)
        val calls: List<suspend (String, String?) -> String?> = listOf(
            stats::stats, stats::history, stats::actorTitles, stats::decadeTitles, stats::deleteLine, stats::setOpinion,
            stats::hide, stats::deleteAll, stats::removeImport, story::story,
        )
        for (call in calls) assertEquals("""{"ok":true}""", call("""{"v":3}""", "main"))
        assertEquals(
            listOf(
                "V3", "History", "ActorTitles", "DecadeTitles", "DeleteLine", "SetOpinion", "Hide", "DeleteAll",
                "RemoveImport", "Story",
            ).map { Triple("phone.stats$it", """{"v":3}""", "main") },
            asked,
        )
    }

    @Test fun noAnswerIsNull() = runBlocking {
        val stats = StatsBridge(ask)
        assertNull(stats.stats("{}", null))
        answer = JSONObject.NULL
        assertNull(stats.stats("{}", null))
        assertEquals(2, asked.size)
        assertNull(stats.stats("not json", null))
        assertEquals("nothing was asked", 2, asked.size)
    }
}
