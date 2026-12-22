package com.notdxbi.dxbi.tv.phone

/** Vera: the December story's call into vera/stats/api.js (see StatsBridge). Stub: no screen calls it yet. */
internal class StoryBridge(private val ask: StatsAsk) {
    suspend fun story(json: String, viewer: String?) = ask.text("phone.statsStory", json, viewer)
}
