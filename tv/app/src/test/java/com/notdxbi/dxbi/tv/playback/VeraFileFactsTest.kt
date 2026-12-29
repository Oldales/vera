package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** C4: privacy, limits, TTL, verdict gate, generation safety, and corrupt recovery for [VeraFileFacts]. */
class VeraFileFactsTest {

    private fun tempFile(name: String = "vera-file-facts.json"): File {
        val dir = Files.createTempDirectory("vera-facts-test").toFile()
        dir.deleteOnExit()
        return File(dir, name)
    }

    private fun sampleFact(sizeBytes: Long = 100_000_000L, dayEpochSec: Long = VeraFileFacts.dayRoundSec(), rangeMode: Int = VeraFileFacts.RANGE_MULTIPART) =
        VeraFileFacts.Fact(
            durationMs = 5_412_000L,
            audio = listOf("eng:6:eac3", "fra:2:ac3"),
            dvProfile = 7,
            sizeBytes = sizeBytes,
            rangeMode = rangeMode,
            reqPerSecX100 = 55,
            dayEpochSec = dayEpochSec,
        )

    @Test
    fun `round trip stores HMAC key with no raw identifiers and UTC day timestamp`() {
        val f = tempFile()
        val infoHash = "0123456789abcdef0123456789abcdef01234567"
        val id = VeraFileFacts.idForTorrent(infoHash, 2, 100_000_000L)!!
        val nowMs = 1_766_971_234_567L // mid-day
        assertTrue(VeraFileFacts.put(f, id, sampleFact(100_000_000L), "clean", false, null, nowMs = nowMs))

        val raw = f.readText(Charsets.UTF_8)
        assertFalse("raw infoHash must never appear", infoHash in raw)
        assertFalse("no url key", "\"url\"" in raw)
        assertFalse("no host key", "\"host\"" in raw)
        assertFalse("no title key", "\"title\"" in raw)
        assertFalse("no viewer key", "\"viewer\"" in raw)
        assertFalse("no exact epoch seconds", "1766971234" in raw)

        val got = VeraFileFacts.get(f, id, 100_000_000L, nowMs)
        assertNotNull(got)
        assertEquals(5_412_000L, got!!.durationMs)
        assertEquals(listOf("eng:6:eac3", "fra:2:ac3"), got.audio)
        assertEquals(7, got.dvProfile)
        assertEquals(VeraFileFacts.RANGE_MULTIPART, got.rangeMode)
        assertEquals(0L, got.dayEpochSec % 86_400L)
    }

    @Test
    fun `two fresh stores use different random salts`() {
        val f1 = tempFile()
        val f2 = tempFile()
        val id = VeraFileFacts.idForTorrent("abcdef0123456789abcdef0123456789abcdef01", 0, 50_000L)!!
        VeraFileFacts.put(f1, id, sampleFact(50_000L), "clean", false, null)
        VeraFileFacts.put(f2, id, sampleFact(50_000L), "clean", false, null)
        val t1 = f1.readText(Charsets.UTF_8)
        val t2 = f2.readText(Charsets.UTF_8)
        assertNotEquals("salts and HMAC keys must differ across stores", t1, t2)
    }

    @Test
    fun `adult, legacy, and flagged titles are never recorded`() {
        val f = tempFile()
        val id = VeraFileFacts.idForTorrent("1111111111111111111111111111111111111111", 0, 12_345L)!!
        assertFalse(VeraFileFacts.put(f, id, sampleFact(12_345L), "adult", false, null))
        assertFalse(VeraFileFacts.put(f, id, sampleFact(12_345L), "legacy", false, null))
        assertFalse(VeraFileFacts.put(f, id, sampleFact(12_345L), null, false, null))
        assertFalse(VeraFileFacts.put(f, id, sampleFact(12_345L), "clean", true, null))
        assertFalse(VeraFileFacts.put(f, id, sampleFact(12_345L), "clean", false, "SomeAdultTitle"))
        assertFalse("file must not even be created", f.exists())
        assertTrue(VeraFileFacts.put(f, id, sampleFact(12_345L), "clean", false, ""))
        assertTrue(f.exists())
    }

    @Test
    fun `clearAll deletes file and invalidates an in-flight write holding an older generation`() {
        val f = tempFile()
        val id1 = VeraFileFacts.idForTorrent("2222222222222222222222222222222222222222", 0, 10_000L)!!
        val id2 = VeraFileFacts.idForTorrent("3333333333333333333333333333333333333333", 0, 20_000L)!!
        VeraFileFacts.put(f, id1, sampleFact(10_000L), "clean", false, null)
        val genBeforeSignOut = VeraFileFacts.captureGeneration()

        VeraFileFacts.clearAll(f)
        assertFalse(f.exists())
        assertNull(VeraFileFacts.get(f, id1, 10_000L))

        // In-flight write started before sign-out must be dropped!
        assertFalse(VeraFileFacts.put(f, id2, sampleFact(20_000L), "clean", false, null, capturedGen = genBeforeSignOut))
        assertFalse(f.exists())
        assertNull(VeraFileFacts.get(f, id2, 20_000L))

        // Idempotent clearAll
        VeraFileFacts.clearAll(f)
        assertEquals(0, VeraFileFacts.entryCount(f))
    }

    @Test
    fun `size mismatch and TTL expiry drop stored facts`() {
        val f = tempFile()
        val nowMs = 1_766_966_400_000L
        val id = VeraFileFacts.idForOsHash("0123456789abcdef", 99_000L)!!
        VeraFileFacts.put(f, id, sampleFact(99_000L), "clean", false, null, nowMs = nowMs)

        // Size mismatch drops the entry
        assertNull(VeraFileFacts.get(f, id, 88_000L, nowMs))
        assertNull(VeraFileFacts.get(f, id, 99_000L, nowMs))

        // TTL expiry (31 days later) drops the entry
        VeraFileFacts.put(f, id, sampleFact(99_000L), "clean", false, null, nowMs = nowMs)
        assertNull(VeraFileFacts.get(f, id, 99_000L, nowMs + 31L * 86_400_000L))
    }

    @Test
    fun `LRU cap at 500 entries and 128 KB disk cap`() {
        val f = tempFile()
        val baseMs = 1_766_966_400_000L
        for (i in 0 until 540) {
            val hash = i.toString(16).padStart(40, '0')
            val id = VeraFileFacts.idForTorrent(hash, 0, 1000L + i)!!
            VeraFileFacts.put(f, id, sampleFact(1000L + i), "clean", false, null, nowMs = baseMs + (i / 100) * 86_400_000L)
        }
        assertTrue("entries must be <= 500", VeraFileFacts.entryCount(f) <= VeraFileFacts.MAX_ENTRIES)
        assertTrue("disk size must be <= 128 KB", f.length() <= VeraFileFacts.MAX_DISK_BYTES)
    }

    @Test
    fun `corrupt JSON file recovers empty without throwing`() {
        val f = tempFile()
        f.writeText("{not valid json!!!")
        val id = VeraFileFacts.idForOsHash("fedcba9876543210", 10_000L)!!
        assertNull(VeraFileFacts.get(f, id, 10_000L))
        assertFalse("corrupt file should be removed", f.exists())
        assertTrue(VeraFileFacts.put(f, id, sampleFact(10_000L), "clean", false, null))
        assertNotNull(VeraFileFacts.get(f, id, 10_000L))
    }

    @Test
    fun `dvProfileOf and audioSummaryOf parse expected values`() {
        assertEquals(5, VeraFileFacts.dvProfileOf("dvhe.05.06"))
        assertEquals(7, VeraFileFacts.dvProfileOf("dvhe.07.06"))
        assertEquals(8, VeraFileFacts.dvProfileOf("dvh1.08.06"))
        assertEquals(9, VeraFileFacts.dvProfileOf("dvav.09.01"))
        assertEquals(10, VeraFileFacts.dvProfileOf("dav1.10.01"))
        assertEquals(0, VeraFileFacts.dvProfileOf("hev1.2.4.L150.B0"))
        assertEquals(0, VeraFileFacts.dvProfileOf(null))

        val summary = VeraFileFacts.audioSummaryOf(
            listOf(
                Format.Builder().setLanguage("en").setChannelCount(6).setSampleMimeType(MimeTypes.AUDIO_E_AC3).build(),
                Format.Builder().setLanguage("fr").setChannelCount(2).setSampleMimeType(MimeTypes.AUDIO_AC3).build(),
                Format.Builder().setChannelCount(2).setSampleMimeType(MimeTypes.AUDIO_OPUS).build(),
            ),
        )
        assertEquals(listOf("eng:6:eac3", "fra:2:ac3", "und:2:opus"), summary)
    }

    @Test
    fun `one server's answer says nothing about the same file at another`() {
        val f = tempFile()
        val hash = "4444444444444444444444444444444444444444"
        val here = VeraFileFacts.idForTorrent(hash, 1, 70_000L, "one.example")!!
        val there = VeraFileFacts.idForTorrent(hash, 1, 70_000L, "two.example")!!
        VeraFileFacts.put(f, here, sampleFact(70_000L, rangeMode = VeraFileFacts.RANGE_SINGLE), "clean", false, null)
        assertEquals(VeraFileFacts.RANGE_SINGLE, VeraFileFacts.get(f, here, 70_000L)!!.rangeMode)
        assertNull(VeraFileFacts.get(f, there, 70_000L))
        assertFalse("example" in f.readText())
    }

    @Test
    fun `what a playback from before a sign-out learns later isn't kept`() {
        val f = tempFile()
        val began = VeraFileFacts.captureGeneration()
        assertFalse("nothing is read for it", f.exists())
        VeraFileFacts.clearAll(f)
        val id = VeraFileFacts.idForOsHash("0123456789abcdef", 5_000L)!!
        assertFalse(VeraFileFacts.put(f, id, sampleFact(5_000L), "clean", false, null, capturedGen = began))
        assertFalse(f.exists())
        assertTrue(VeraFileFacts.put(f, id, sampleFact(5_000L), "clean", false, null, capturedGen = VeraFileFacts.captureGeneration()))
    }

    @Test
    fun `a huge file isn't read, and a day that is still to come isn't believed`() {
        val huge = tempFile()
        huge.writeBytes(ByteArray(VeraFileFacts.MAX_DISK_BYTES * 2 + 1) { ' '.code.toByte() })
        assertEquals(0, VeraFileFacts.entryCount(huge))
        assertFalse(huge.exists())

        val f = tempFile()
        val id = VeraFileFacts.idForOsHash("0123456789abcdef", 5_000L)!!
        VeraFileFacts.put(f, id, sampleFact(5_000L), "clean", false, null, nowMs = System.currentTimeMillis() + 400L * 86_400_000L)
        VeraFileFacts.entryCount(huge) // (the next look reads it from the file)
        assertEquals(0, VeraFileFacts.entryCount(f))
    }
}
