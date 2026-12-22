package com.notdxbi.dxbi.tv

import android.content.Context
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraAppIcon
import org.json.JSONObject

/** The phone's and tablet's [VeraPlatform] */
internal object DevicePlatform : VeraPlatform {
    override fun castConnected(context: Context) = Cast.connected(context)

    override fun addDownload(context: Context, json: String) {
        Downloads.add(context, json)
    }

    override fun downloadFailed(context: Context, reason: String) = Downloads.toast(context, reason, long = true)

    override fun playSaved(context: Context, titleId: String, videoId: String?): Boolean {
        VeraSaved.play(context, VeraSaved.of(titleId, videoId) ?: return false)
        return true
    }

    override fun noteAccount(context: Context, account: String) = VeraSaved.noteAccount(context, account)

    override fun noteProfiles(context: Context, profiles: JSONObject?) = VeraSaved.noteProfiles(context, profiles, fresh = true)

    override fun appIcon(context: Context) = VeraAppIcon.currentId(context)

    override fun signedOut(context: Context) = VeraSaved.onSignOut(context)
}
