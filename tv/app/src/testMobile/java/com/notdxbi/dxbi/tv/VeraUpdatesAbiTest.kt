package com.notdxbi.dxbi.tv

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class VeraUpdatesAbiTest {

    private fun asset(name: String, state: String? = "uploaded"): JSONObject = JSONObject().apply {
        put("name", name)
        put("url", "https://api.github.com/repos/Oldales/vera/releases/assets/${name.hashCode() and 0x7fffffff}")
        put("size", 12_345_678L)
        if (state != null) put("state", state)
    }

    private fun assets(vararg items: JSONObject): JSONArray = JSONArray().apply {
        items.forEach { put(it) }
    }

    @Test
    fun arm64FirstDeviceSelectsArm64Apk() {
        val list = assets(
            asset("Vera-Android.apk"),
            asset("Vera-Android-armeabi-v7a.apk"),
            asset("Vera-Android-arm64-v8a.apk"),
        )
        val picked = Updates.pickAsset(list, "Vera-Android.apk", arrayOf("arm64-v8a", "armeabi-v7a", "armeabi"))
        assertNotNull(picked)
        assertEquals("Vera-Android-arm64-v8a.apk", picked!!.getString("name"))
    }

    @Test
    fun armeabiV7aOnlyDeviceSelectsArmeabiV7aApk() {
        val list = assets(
            asset("Vera-Android.apk"),
            asset("Vera-Android-arm64-v8a.apk"),
            asset("Vera-Android-armeabi-v7a.apk"),
        )
        val picked = Updates.pickAsset(list, "Vera-Android.apk", arrayOf("armeabi-v7a", "armeabi"))
        assertNotNull(picked)
        assertEquals("Vera-Android-armeabi-v7a.apk", picked!!.getString("name"))
    }

    @Test
    fun emulatorSkipsUnsupportedX8664AndSelectsArm64() {
        val list = assets(
            asset("Vera-Android.apk"),
            asset("Vera-Android-x86_64.apk"),
            asset("Vera-Android-arm64-v8a.apk"),
            asset("Vera-Android-armeabi-v7a.apk"),
        )
        val picked = Updates.pickAsset(list, "Vera-Android.apk", arrayOf("x86_64", "arm64-v8a", "arm64-v8a"))
        assertNotNull(picked)
        assertEquals("Vera-Android-arm64-v8a.apk", picked!!.getString("name"))

        // Device with only x86_64/x86 falls back to universal APK
        val x86Only = Updates.pickAsset(list, "Vera-Android.apk", arrayOf("x86_64", "x86"))
        assertNotNull(x86Only)
        assertEquals("Vera-Android.apk", x86Only!!.getString("name"))
    }

    @Test
    fun legacyReleaseFallsBackToUniversalApk() {
        val legacy = assets(
            asset("Vera-Setup-x64.exe"),
            asset("Vera-Android.apk"),
            asset("Vera-TV.apk"),
        )
        val arm64 = Updates.pickAsset(legacy, "Vera-Android.apk", arrayOf("arm64-v8a", "armeabi-v7a"))
        assertNotNull(arm64)
        assertEquals("Vera-Android.apk", arm64!!.getString("name"))

        val arm32 = Updates.pickAsset(legacy, "Vera-Android.apk", arrayOf("armeabi-v7a"))
        assertNotNull(arm32)
        assertEquals("Vera-Android.apk", arm32!!.getString("name"))
    }

    @Test
    fun nonUploadedPerAbiAssetIsSkippedCleanly() {
        // Primary ABI still uploading -> falls back to next uploaded ABI
        val uploadingPrimary = assets(
            asset("Vera-Android.apk"),
            asset("Vera-Android-arm64-v8a.apk", state = "starter"),
            asset("Vera-Android-armeabi-v7a.apk", state = "uploaded"),
        )
        val nextAbi = Updates.pickAsset(uploadingPrimary, "Vera-Android.apk", arrayOf("arm64-v8a", "armeabi-v7a"))
        assertNotNull(nextAbi)
        assertEquals("Vera-Android-armeabi-v7a.apk", nextAbi!!.getString("name"))

        // All matching per-ABI assets non-uploaded -> falls back to uploaded universal APK
        val onlyUniversalUploaded = assets(
            asset("Vera-Android-arm64-v8a.apk", state = "starter"),
            asset("Vera-Android-armeabi-v7a.apk", state = "new"),
            asset("Vera-Android.apk", state = null),
        )
        val universal = Updates.pickAsset(onlyUniversalUploaded, "Vera-Android.apk", arrayOf("arm64-v8a", "armeabi-v7a"))
        assertNotNull(universal)
        assertEquals("Vera-Android.apk", universal!!.getString("name"))

        // Nothing uploaded -> returns null
        val noneUploaded = assets(
            asset("Vera-Android-arm64-v8a.apk", state = "starter"),
            asset("Vera-Android.apk", state = "starter"),
        )
        assertNull(Updates.pickAsset(noneUploaded, "Vera-Android.apk", arrayOf("arm64-v8a", "armeabi-v7a")))
    }

    @Test
    fun worksForTvAndBetaBaseNames() {
        val tvAssets = assets(
            asset("Vera-TV.apk"),
            asset("Vera-TV-arm64-v8a.apk"),
            asset("Vera-TV-armeabi-v7a.apk"),
        )
        assertEquals(
            "Vera-TV-arm64-v8a.apk",
            Updates.pickAsset(tvAssets, "Vera-TV.apk", arrayOf("arm64-v8a", "armeabi-v7a"))?.getString("name"),
        )
        assertEquals(
            "Vera-TV-armeabi-v7a.apk",
            Updates.pickAsset(tvAssets, "Vera-TV.apk", arrayOf("armeabi-v7a"))?.getString("name"),
        )
        assertEquals(
            "Vera-TV.apk",
            Updates.pickAsset(assets(asset("Vera-TV.apk")), "Vera-TV.apk", arrayOf("arm64-v8a"))?.getString("name"),
        )

        val betaAssets = assets(
            asset("Vera-Beta.apk"),
            asset("Vera-Beta-arm64-v8a.apk"),
            asset("Vera-Beta-armeabi-v7a.apk"),
        )
        assertEquals(
            "Vera-Beta-arm64-v8a.apk",
            Updates.pickAsset(betaAssets, "Vera-Beta.apk", arrayOf("arm64-v8a", "armeabi-v7a"))?.getString("name"),
        )
        assertEquals(
            "Vera-Beta-armeabi-v7a.apk",
            Updates.pickAsset(betaAssets, "Vera-Beta.apk", arrayOf("armeabi-v7a"))?.getString("name"),
        )
        assertEquals(
            "Vera-Beta.apk",
            Updates.pickAsset(assets(asset("Vera-Beta.apk")), "Vera-Beta.apk", arrayOf("arm64-v8a"))?.getString("name"),
        )
    }
}
