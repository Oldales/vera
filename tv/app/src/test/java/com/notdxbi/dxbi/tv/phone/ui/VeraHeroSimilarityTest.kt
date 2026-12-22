package com.notdxbi.dxbi.tv.phone.ui

import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import kotlin.math.PI
import kotlin.math.sin
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraHeroSimilarity

/** VeraHeroSimilarity: the same artwork recoloured, recropped or with its title printed on still counts as the same */
class VeraHeroSimilarityTest {
    // (a stand-in poster: a few big shapes on a gradient, as artwork is; [shiftX] moves them, [tint] recolours)
    private fun poster(seed: Int, w: Int = 120, h: Int = 180, shiftX: Int = 0, tint: Int = 0, title: Boolean = false): IntArray {
        val rnd = java.util.Random(seed.toLong())
        val shapes = List(5) { Triple(rnd.nextInt(120).toFloat(), rnd.nextInt(180).toFloat(), 15f + rnd.nextInt(30)) to rnd.nextInt(200) + 30 }
        val out = IntArray(w * h)
        for (y in 0 until h) for (x in 0 until w) {
            val sx = x * 120f / w - shiftX
            val sy = y * 180f / h
            var g = (40 + sy * (seed % 4 + 1) / 4).toInt()
            for ((c, v) in shapes) {
                val (cx, cy, r) = c
                if ((sx - cx) * (sx - cx) + (sy - cy) * (sy - cy) < r * r) g = v
            }
            g = g.coerceIn(0, 255)
            var r = (g + tint).coerceIn(0, 255)
            var gg = g
            var b = (g - tint).coerceIn(0, 255)
            // (a title printed across the bottom fifth)
            if (title && y > h * 4 / 5 && (x / 6) % 2 == 0) { r = 255; gg = 255; b = 255 }
            out[y * w + x] = (255 shl 24) or (r shl 16) or (gg shl 8) or b
        }
        return out
    }

    private fun sig(px: IntArray, w: Int = 120, h: Int = 180) = VeraHeroSimilarity.signature(px, w, h)!!

    @Test
    fun theSameArtWithItsTitleRecolouredOrShiftedIsTheSame() {
        val card = sig(poster(3, title = true))
        assertTrue(VeraHeroSimilarity.similarity(card, sig(poster(3))) >= VeraHeroSimilarity.SAME_ART)
        assertTrue(VeraHeroSimilarity.similarity(card, sig(poster(3, tint = 40))) >= VeraHeroSimilarity.SAME_ART)
        assertTrue(VeraHeroSimilarity.similarity(card, sig(poster(3, shiftX = 6))) >= VeraHeroSimilarity.SAME_ART)
        // ...and at another size
        val small = VeraHeroSimilarity.similarity(card, sig(poster(3, w = 60, h = 90), 60, 90))
        assertTrue("at half size: $small", small >= VeraHeroSimilarity.SAME_ART)
    }

    @Test
    fun differentArtIsNot() {
        val card = sig(poster(3, title = true))
        for (other in listOf(1, 4, 8, 11)) {
            val s = VeraHeroSimilarity.similarity(card, sig(poster(other)))
            assertTrue("poster $other: $s", s < VeraHeroSimilarity.SAME_ART)
        }
    }

    /**
     * Real posters (not in the repo): -Dvera.heroSimDir=<dir> with one folder per title holding metahub.ppm (the card)
     * and c0.ppm… (TMDB's textless posters), labelled in same.txt ("tt…/c1" per line). Prints every score.
     */
    @Test
    fun realPostersWhenGiven() {
        val dir = System.getProperty("vera.heroSimDir")?.let(::File)
        assumeTrue(dir != null && dir.isDirectory)
        val same = File(dir, "same.txt").readLines().map { it.trim() }.filter { it.isNotEmpty() }.toSet()
        // (binary PPM: "P6 w h 255" then RGB bytes; android.jar has no ImageIO)
        fun load(f: File): Pair<IntArray, Pair<Int, Int>> {
            val bytes = f.readBytes()
            var at = 0
            fun token(): String {
                while (bytes[at].toInt().toChar().isWhitespace()) at++
                val start = at
                while (!bytes[at].toInt().toChar().isWhitespace()) at++
                return String(bytes, start, at - start)
            }
            check(token() == "P6")
            val w = token().toInt()
            val h = token().toInt()
            token()
            at++
            val px = IntArray(w * h) { i ->
                val o = at + i * 3
                (255 shl 24) or ((bytes[o].toInt() and 255) shl 16) or ((bytes[o + 1].toInt() and 255) shl 8) or (bytes[o + 2].toInt() and 255)
            }
            return px to (w to h)
        }
        val wrong = ArrayList<String>()
        for (t in dir!!.listFiles()!!.filter { it.isDirectory }.sortedBy { it.name }) {
            fun poster(f: File) = load(f).let { (px, wh) -> VeraHeroSimilarity.signature(px, wh.first, wh.second)!! }
            val card = poster(File(t, "metahub.ppm"))
            for (c in t.listFiles()!!.filter { it.name.matches(Regex("c\\d\\.ppm")) }.sortedBy { it.name }) {
                val key = "${t.name}/${c.nameWithoutExtension}"
                val s = VeraHeroSimilarity.similarity(card, poster(c))
                val isSame = key in same
                println("hero-sim $key ${if (isSame) "SAME" else "    "} ${"%.2f".format(s)}")
                if ((s >= VeraHeroSimilarity.SAME_ART) != isSame) wrong += "$key $s"
            }
        }
        println("hero-sim wrong: $wrong")
        assertTrue("misjudged: $wrong", wrong.isEmpty())
    }
}
