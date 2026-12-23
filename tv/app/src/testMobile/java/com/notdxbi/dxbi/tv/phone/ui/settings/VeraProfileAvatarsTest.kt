package com.notdxbi.dxbi.tv.phone.ui.settings

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.file.Files

class VeraProfileAvatarsTest {
    @After
    fun tearDown() {
        VeraPics.clearMemForTest()
    }

    @Test
    fun readBoundedBytesAcceptsUpToLimitAndRejectsOversizedStreams() {
        val exact = ByteArray(16) { it.toByte() }
        assertArrayEquals(exact, VeraPics.readBoundedBytes(ByteArrayInputStream(exact), maxBytes = 16))
        assertNull(VeraPics.readBoundedBytes(ByteArrayInputStream(ByteArray(17)), maxBytes = 16))
    }

    @Test
    fun pruneDeletesOldestFilesAndEvictsStaleMemoryHandles() {
        val dir = Files.createTempDirectory("vera-pics-test").toFile()
        try {
            val oldFile = File(dir, "old-100x100.jpg").apply { writeBytes(byteArrayOf(1, 2, 3)); setLastModified(1_000L) }
            val midFile = File(dir, "mid-100x100.jpg").apply { writeBytes(byteArrayOf(4, 5, 6)); setLastModified(2_000L) }
            val newFile = File(dir, "new-100x100.jpg").apply { writeBytes(byteArrayOf(7, 8, 9)); setLastModified(3_000L) }
            VeraPics.rememberForTest("https://example.com/old.jpg", 100, 100, oldFile)
            VeraPics.rememberForTest("https://example.com/mid.jpg", 100, 100, midFile)
            VeraPics.rememberForTest("https://example.com/new.jpg", 100, 100, newFile)

            VeraPics.prune(dir, keepCount = 2)

            assertFalse(oldFile.exists())
            assertTrue(midFile.exists())
            assertTrue(newFile.exists())
            assertNull(VeraPics.cached("https://example.com/old.jpg", 100, 100))
            assertEquals(midFile, VeraPics.cached("https://example.com/mid.jpg", 100, 100))
            assertNotNull(VeraPics.cached("https://example.com/new.jpg", 100, 100))
        } finally {
            dir.deleteRecursively()
        }
    }
}
