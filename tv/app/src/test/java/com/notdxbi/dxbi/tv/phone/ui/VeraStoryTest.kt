package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.objects
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The December story: the words of the approved mockup (round 6) from its own sample diary, and the rules of StorySpec.lean */
class VeraStoryTest {
    private val sample = JSONObject(
        java.io.File(System.getProperty("vera.fixturesDir") ?: java.io.File("../../vera/test/fixtures").canonicalPath, "stats-answers.json").readText(),
    )
    private val clock = StatsClock("2026-12-21", hours24 = true) { ((it / 60_000) % 1440).toInt() }
    private val clock12 = StatsClock("2026-12-21", hours24 = false, minuteOfDay = clock.minuteOfDay)

    private fun ms(text: String): Long {
        val time = text.substringAfter('T').split(':').map { it.toLong() }
        return StatsDate.of(text.take(10))!!.number * 86_400_000L + (time[0] * 3600 + time[1] * 60 + time[2]) * 1000
    }

    private fun times(o: JSONObject) {
        for (key in listOf("start", "end")) if (o.has(key)) o.put(key, ms(o.getString(key)))
    }

    private fun answer() = JSONObject(sample.getJSONObject("statsStory").toString()).also { o ->
        o.optJSONArray("plays").objects().forEach(::times)
        o.optJSONArray("slides").objects().forEach { slide ->
            times(slide)
            slide.optJSONObject("latest")?.let(::times)
            slide.optJSONArray("episodes").objects().forEach(::times)
        }
    }

    private val story = StoryAnswer.of(answer().toString())!!
    private fun film(id: String) = StatsTitle(id, "movie", "Film $id")
    private fun play(id: String, seconds: Long = 60) = StoryPlay(id, 0, seconds, finished = true, season = null, episode = null)
    private fun year(plays: Int) = List(plays) { play("tt$it", 60L + it) }
    private fun say(slide: StorySlide, of: Story = story, at: StatsClock = clock) = StoryWords.of(slide, of, at)

    @Test
    fun `the slides read as the mockup`() {
        assertEquals(
            listOf(
                "Your year, block by block. 130 things watched, one block each.",
                "129 hours without a break. Press play on 1 January and you'd be done on 6 January at 09:00.",
                "Saturday is film night. 21 of your 22 films. Wonka couldn't wait and got a Friday.",
                "You press play at 21:00. The latest you finished was 00:43, with Heat.",
                "24 episodes of Andor 18h\u00A014m of your year.",
                "“One more episode.” 6 times.",
                "Drama is your thing. 113 of your 129 hours, in 25 titles.",
                "Your oldest film was Seven. From 1995, 31 years before you pressed play.",
                "You changed your mind about Blade Runner 2049",
                "Dark is still waiting. You stopped at 10 of 26 episodes, on 4 October.",
                "You kept seeing Rebecca Ferguson. 3 titles, 10h\u00A015m together.",
                "6 films by Denis Villeneuve. Nobody else got you back that often.",
                "That was your 2026. 129 hours, 22 films, 106 episodes",
            ),
            story.slides.map { say(it).spoken },
        )
        assertEquals("You press play at 9\u00A0pm. The latest you finished was 12:43\u00A0am, with Heat.", say(story.slides[3], at = clock12).spoken)
        assertEquals("Your 2026" to "Slides about your year, here until 15 January.", StoryWords.card(2026))
    }

    @Test
    fun `the answer is read whole`() {
        assertEquals(listOf(130, 29, 13), listOf(story.plays.size, story.titles.size, story.slides.size))
        assertEquals(464_419L, story.seconds)
        assertEquals(1995, story.title("tt0114369")!!.year)
        assertEquals(StoryPlay("tt11280740", ms("2026-01-10T19:30:00"), 2793, true, 1, 1), story.plays[1])
        assertTrue((story.slides[8] as StorySlide.Changed).liked)
        assertEquals(StoryEpisode(1, 8, ms("2026-01-17T15:20:00")), (story.slides[5] as StorySlide.Binge).episodes[0])
    }

    @Test
    fun `a title kept from this viewer has no slide and no name`() {
        val kept = listOf("Severance", "Blade Runner 2049", "Andor", "Dark", "Wonka", "Heat", "Seven")
        val less = answer().apply { put("titles", JSONArray(optJSONArray("titles").objects().filter { it.optString("name") !in kept })) }
        val left = StoryAnswer.of(less.toString())!!
        assertEquals(
            listOf("Year", "Hours", "Week", "Clock", "Genres", "Actor", "Director", "End"), left.slides.map { it::class.simpleName },
        )
        val read = left.slides.joinToString { say(it, left).spoken }
        assertEquals("the numbers stay", "129 hours", read.substringAfter("one block each., ").take(9))
        assertTrue(kept.none { it in read })
    }

    @Test
    fun `no story without a ready answer`() {
        assertNull(StoryAnswer.of(null))
        assertNull(StoryAnswer.of("not json"))
        assertNull(StoryAnswer.of("""{"year":2026,"ready":false,"titles":[],"plays":[],"slides":[]}"""))
        assertNull(StoryAnswer.of("""{"year":2026,"ready":true,"titles":[],"plays":[],"slides":[{"kind":"year","watches":0}]}"""))
        assertNull(StoryAnswer.of("""{"year":2026,"ready":true,"titles":[],"plays":[{"id":"tt1"}],"slides":[{"kind":"top","id":"tt1"},{"kind":"new in a later version"}]}"""))
    }

    @Test
    fun `other years read right too`() {
        val a = film("tt1")
        assertEquals("1 thing watched.", say(StorySlide.Year(1)).sub.joinToString("") { it.text })
        assertEquals("437 things watched.", say(StorySlide.Year(437)).sub.joinToString("") { it.text })
        assertEquals("52 minutes without a break. Press play on 1 January and you'd be done on 1 January at 00:51.", say(StorySlide.Hours(3_110)).spoken)
        assertTrue(say(StorySlide.Hours(40L * 86_400)).spoken.endsWith("10 February at 00:00."))
        assertEquals("All 6 of your films.", say(StorySlide.Week(1, 6, 6, null, 0)).sub.joinToString("") { it.text })
        assertEquals("5 of your 9 films.", say(StorySlide.Week(1, 5, 9, null, 0)).sub.joinToString("") { it.text })
        assertTrue(say(StorySlide.Top(a, 1, 7200)).spoken.startsWith("Number one was Film tt1"))
        assertTrue(say(StorySlide.Top(a, 2, 7200)).spoken.startsWith("Twice: Film tt1"))
        assertTrue(say(StorySlide.Top(a, 4, 7200)).spoken.startsWith("4 times: Film tt1"))
        assertTrue(say(StorySlide.Binge(a, List(2) { StoryEpisode(1, it, 0) })).spoken.endsWith("Once."))
        assertEquals("44\u00A0min of your 129h, in 1 title.", say(StorySlide.Genres(listOf(StoryGenre("Drama", 2640, 1)))).sub.joinToString("") { it.text })
        assertEquals("3 hours, 1 film", say(StorySlide.End(10_000, 1, 0)).sub.joinToString("") { it.text })
    }

    @Test
    fun `every block has a play and every play has a block or a place in one`() {
        for (plays in listOf(1, 12, 79, 80, 81, 130, 160, 161, 437, 3000)) {
            val all = year(plays)
            val blocks = StoryBlocks(all)
            assertEquals("$plays plays", plays.coerceIn(80, 160), blocks.count)
            val first = List(blocks.count, blocks::first)
            if (plays <= blocks.count) assertEquals("$plays plays", all.indices.toSet(), first.toSet())
            else assertEquals("$plays plays: one after the other, none empty", first.sorted().distinct(), first)
            assertEquals("$plays plays: all of the time", all.sumOf { it.seconds }.toDouble(), List(blocks.count, blocks::seconds).sum(), 1e-3)
        }
    }

    @Test
    fun `a slide's own things get their own blocks`() {
        val all = year(300) + play("again", 1) + play("again", 2)
        val blocks = StoryBlocks(all)
        val wanted = listOf(blocks.play(7), all[1], play("again", 3), play("tt0", 60))
        val given = blocks.give(wanted)
        assertEquals("a block of that play", 7, given[0])
        assertEquals("each its own", given.size, given.toSet().size)
        assertEquals(0, given[3])
        assertEquals("no more than there are", 140, blocks.give(List(300) { play("x") }).count { it < 0 })
    }

    @Test
    fun `a tap moves one slide and past the last one closes`() {
        val first = StoryPlace()
        assertEquals(first, first.back())
        assertEquals(1, first.next(3).at)
        val last = StoryPlace(2)
        assertEquals(StoryPlace(2, closed = true), last.next(3))
        assertEquals(1, last.back().at)
        assertEquals("fewer slides in a newer answer", 1, last.slides(2).at)
    }

    @Test
    fun `a held slide stays until its picture is made`() {
        val held = StoryPlace(1).hold()
        assertEquals(listOf(held, held, held), listOf(held.next(5), held.back(), held.hold()))
        assertEquals(StoryPlace(1), held.shut())
        val making = held.pick()
        assertEquals(StoryPlace(1, making = 1), making)
        assertEquals(listOf(making, making), listOf(making.next(5), making.hold()))
        assertEquals(2, making.made().next(5).at)
        assertEquals("nothing was open", StoryPlace(1), StoryPlace(1).pick())
    }
}
