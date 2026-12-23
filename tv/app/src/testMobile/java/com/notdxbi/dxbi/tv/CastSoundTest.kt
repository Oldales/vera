package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.playback.CastSound
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CastSoundTest {

    @Test fun theSoundThePlayerIsPlaying() {
        for (mime in listOf("audio/vnd.dts", "audio/vnd.dts.hd", "audio/vnd.dts.hd;profile=lbr", "audio/true-hd")) assertEquals(mime, CastSound.DTS, CastSound.ofMime(mime))
        for (mime in listOf("audio/ac3", "audio/eac3", "audio/eac3-joc", "audio/ac4")) assertEquals(mime, CastSound.DOLBY, CastSound.ofMime(mime))
        for (mime in listOf("audio/mp4a-latm", "audio/opus", "audio/mpeg", "audio/flac")) assertEquals(mime, CastSound.PLAIN, CastSound.ofMime(mime))
        assertEquals("", CastSound.ofMime(null))
    }

    @Test fun onlyASoundTheTvMayNotPlayIsMentioned() {
        for (kind in listOf(CastSound.DTS, CastSound.DOLBY)) {
            assertTrue(CastSound.risky(kind))
            assertTrue(CastSound.starting(kind).contains("may not play"))
            assertNotNull(CastSound.note(kind))
        }
        for (kind in listOf(CastSound.PLAIN, "")) {
            assertFalse(CastSound.risky(kind))
            assertEquals("Starting on the TV…", CastSound.starting(kind))
            assertNull(CastSound.note(kind))
        }
    }

    @Test fun theStreamListKnowsEachStreamsSound() {
        assertEquals("dolby", StreamOption.from(0, JSONObject().put("sound", "dolby")).sound)
        assertEquals("", StreamOption.from(0, JSONObject()).sound)
    }
}
