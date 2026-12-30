package com.notdxbi.dxbi.tv.playback

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** What stays on the phone of what someone watched */
class SeekPreviewCacheTest {
    @get:Rule val folder = TemporaryFolder()

    private fun cache(viewer: String = "one", title: String = "film", copy: String = "a", adult: Boolean = false, most: Long = SeekPreviewRules.MAX_DISK_BYTES) =
        SeekPreviewCache(SeekPreviewCache.rootDir(folder.root), viewer, title, copy, diskEnabled = !adult, diskMaxBytes = most)

    private fun saved(): List<File> = folder.root.walk().filter { it.isFile }.toList()

    @Test fun signingOutTakesThePicturesAndAnOpenPlayerWritesNoMore() {
        val open = cache()
        open.write(1, ByteArray(10), stillAllowed = true)
        assertEquals(1, saved().size)
        SeekPreviewCache.clearAll(folder.root)
        assertEquals(0, saved().size)
        open.write(2, ByteArray(10), stillAllowed = true)
        assertEquals("a player open meanwhile", 0, saved().size)
        cache().write(3, ByteArray(10), stillAllowed = true)
        assertEquals("the next one", 1, saved().size)
    }

    @Test fun removingAProfileLeavesTheOthersAlone() {
        cache("one").write(1, ByteArray(10), stillAllowed = true)
        cache("two").write(1, ByteArray(10), stillAllowed = true)
        SeekPreviewCache.clearViewer(folder.root, "one")
        assertEquals(1, saved().size)
        assertTrue(saved().single().path.contains(SeekPreviewCache.sha256Short("two")))
    }

    @Test fun anAdultTitleSavesNothingAndLosesWhatWasSavedBeforeItWasMarked() {
        cache().write(1, ByteArray(10), stillAllowed = true)
        cache(title = "another").write(1, ByteArray(10), stillAllowed = true)
        val adult = cache(adult = true, copy = "b")
        assertEquals(1, saved().size)
        adult.write(2, ByteArray(10), stillAllowed = true)
        assertEquals(1, saved().size)
    }

    @Test fun nothingWithoutAViewerOrAfterTheVerdictChanged() {
        assertFalse(cache(viewer = "").maySave(stillAllowed = true))
        cache().write(1, ByteArray(10), stillAllowed = false)
        assertEquals(0, saved().size)
    }

    @Test fun oldPicturesMakeRoomAndEmptyFoldersGo() {
        val old = cache(title = "old", most = 100)
        old.write(1, ByteArray(60), stillAllowed = true)
        saved().single().setLastModified(1_000)
        val new = cache(title = "new", most = 100)
        new.write(1, ByteArray(60), stillAllowed = true)
        new.trimDisk()
        assertEquals(listOf(60L), saved().map { it.length() })
        assertTrue(saved().single().parentFile!!.name.startsWith(SeekPreviewCache.sha256Short("new")))
        assertEquals(1, saved().single().parentFile!!.parentFile!!.list()!!.size)
    }
}
