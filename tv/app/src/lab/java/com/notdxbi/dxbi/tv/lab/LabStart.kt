package com.notdxbi.dxbi.tv.lab

import android.content.ContentProvider
import android.content.ContentValues
import android.net.Uri
import com.notdxbi.dxbi.tv.diagnostics.VeraLab
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLaunchIntro

/** Puts the made-up account in place before anything of the app starts. It provides nothing else. */
class LabStart : ContentProvider() {
    override fun onCreate(): Boolean {
        val assets = context!!.applicationContext.assets
        // (for a look by hand, the TV's above all: adb shell setprop debug.vera.lab stats-empty)
        runCatching { ProcessBuilder("getprop", "debug.vera.lab").start().inputStream.bufferedReader().readText().trim() }
            .getOrNull()?.takeIf { it.isNotEmpty() }?.let { Lab.fixture = it }
        // (a TMDB key, as most people have: without one a title's page has no faces and nothing like it)
        // (an hour: Home's billboard stays on its first title, for a tap on it and for the same picture every time)
        context!!.getSharedPreferences("plugin-settings", 0).edit().putString("dxbi", """{"tmdbKey":"made-up","billboardInterval":"3600"}""").apply()
        VeraLaunchIntro.skip()
        VeraLab.page = LabPage { Lab.data(assets) }::ask
        // (its days are fixed: the same picture every day)
        VeraLab.now = { Lab.data(assets).stats?.optLong("now")?.takeIf { it > 0 } ?: System.currentTimeMillis() }
        VeraLab.web = LabWeb({ name -> assets.open(name).use { it.readBytes() } }) { Lab.data(assets) }
        return true
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, args: Array<out String>?, order: String?) = null
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, args: Array<out String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?) = 0
}
