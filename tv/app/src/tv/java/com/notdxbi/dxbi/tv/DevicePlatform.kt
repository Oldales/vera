package com.notdxbi.dxbi.tv

import android.content.Context
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import org.json.JSONObject

/** A TV's [VeraPlatform]: it is what others cast to, and it keeps no downloads */
internal object DevicePlatform : VeraPlatform {
    override fun castConnected(context: Context) = false

    override fun castRefusal(stream: StreamOption): String? = null

    override fun casting() = false
    override fun saveCast() = Unit
    override fun viewerSwitched() = Unit

    override fun addDownload(context: Context, json: String) = downloadFailed(context, "Downloads aren't available on a TV.")

    override fun downloadFailed(context: Context, reason: String) = VeraNotice.say(context, reason)

    override fun playSaved(context: Context, titleId: String, videoId: String?) = false

    override fun noteAccount(context: Context, account: String) = Unit

    override fun noteProfiles(context: Context, profiles: JSONObject?) = Unit

    override fun appIcon(context: Context) = "default"

    override fun signedOut(context: Context) = Unit

    override fun stremio(): Stremio? = Phone.stremio
}
