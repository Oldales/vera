package com.notdxbi.dxbi.tv.phone

/** Vera: the December story's call into vera/stats/api.js (see StatsBridge), for StoryScreen. */
internal class StoryBridge(private val ask: StatsAsk) {
    suspend fun story(json: String, viewer: String?) = ask.text("phone.statsStory", json, viewer)
}
