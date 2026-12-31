package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** [sameTongue] with Android's own list of languages */
class SyncTongueTest {
    @Test
    fun brazilsSubtitlesArentSwappedForPortugals() {
        for ((a, b) in listOf("eng" to "en", "pob" to "POB", "fre" to "fra")) assertTrue("$a $b", sameTongue(a, b))
        for ((a, b) in listOf("pob" to "por", "pt-br" to "pt", "zht" to "zho", "eng" to "fre", null to "eng", "" to "")) assertFalse("$a $b", sameTongue(a, b))
    }
}
