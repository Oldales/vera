package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.StreamOption
import org.junit.Assert.assertEquals
import org.junit.Test

class VeraStreamSortTest {
    private fun stream(index: Int, res: Int = 1080, instant: Boolean = true, size: Double = 1e9, seeds: Int = 0, provider: String = "A", rank: Double = 0.0, prefer: Boolean = false, langs: List<String> = emptyList()) =
        StreamOption(
            index = index, play = "", addon = "Addon", filename = "", label = "", torrent = false, provider = provider, site = "", codec = "", instant = instant,
            pending = false, lesser = false, res = res, hdr = false, dv = false, size = size, seeds = seeds, source = "", langs = langs, veraRank = rank, veraPrefer = prefer,
        )

    private fun List<StreamOption>.order(sort: StreamSort, quality: String? = null, provider: String? = null, instantOnly: Boolean = false) =
        sortedAs(sort, quality, provider, instantOnly).map { it.index }

    @Test
    fun `Best match keeps the plugin's order when it gave one`() {
        val list = listOf(stream(0, res = 2160, rank = 1.0), stream(1, res = 720, rank = 3.0), stream(2, rank = 2.0))
        assertEquals(listOf(1, 2, 0), list.order(StreamSort.Match))
    }

    @Test
    fun `without one, preferred streams come first unless only the others are ready`() {
        assertEquals(listOf(1, 0), listOf(stream(0, res = 2160), stream(1, prefer = true)).order(StreamSort.Match))
        assertEquals(listOf(0, 1), listOf(stream(0, res = 2160), stream(1, prefer = true, instant = false)).order(StreamSort.Match))
    }

    @Test
    fun `every other order, and an unknown size last among the smallest`() {
        val list = listOf(stream(0, res = 720, size = 0.0, seeds = 9), stream(1, res = 2160, size = 5e9, seeds = 1), stream(2, size = 2e9, seeds = 5))
        assertEquals(listOf(1, 2, 0), list.order(StreamSort.Best))
        assertEquals(listOf(0, 2, 1), list.order(StreamSort.Seeds))
        assertEquals(listOf(1, 2, 0), list.order(StreamSort.Largest))
        assertEquals(listOf(2, 1, 0), list.order(StreamSort.Smallest))
        assertEquals(listOf(0, 1, 2), list.order(StreamSort.Addon))
    }

    @Test
    fun `filters leave only what was asked for`() {
        val list = listOf(stream(0, res = 2160, provider = "A"), stream(1, provider = "B", instant = false), stream(2, provider = "B"))
        assertEquals(listOf("4K", "1080p"), list.qualities())
        assertEquals(listOf("A", "B"), list.providers())
        assertEquals(listOf(1, 2), list.order(StreamSort.Addon, quality = "1080p"))
        assertEquals(listOf(2), list.order(StreamSort.Addon, provider = "B", instantOnly = true))
    }

    @Test
    fun `a stream says only what is known of it`() {
        assertEquals(listOf("1.0 GB", "0 seeds", "English", "Addon"), stream(0, langs = listOf("English", "Not listed (maybe more)")).facts())
        assertEquals(listOf("Addon"), stream(0, size = 0.0, seeds = -1).facts())
    }

    @Test
    fun `for a TV its own best one comes first, whatever was filtered for the phone`() {
        val list = listOf(stream(0, res = 2160, provider = "A"), stream(1, provider = "B", instant = false), stream(2, res = 720, provider = "B"))
        assertEquals(listOf(2, 0, 1), list.forTv(StreamSort.Match, null, list[2]).map { it.index })
        assertEquals(listOf(0, 1, 2), list.forTv(StreamSort.Addon, null, null).map { it.index })
        assertEquals("not one the quality leaves out", listOf(1), list.forTv(StreamSort.Match, "1080p", list[2]).map { it.index })
    }
}
