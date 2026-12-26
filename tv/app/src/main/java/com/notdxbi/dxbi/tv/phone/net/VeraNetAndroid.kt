package com.notdxbi.dxbi.tv.phone.net

import android.content.Context
import com.notdxbi.dxbi.tv.BuildConfigVersion
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import java.io.File

/** What Vera calls the device when it names itself to a server ([VeraNet.USER_AGENT]) */
internal const val VERA_DEVICE = "Android"

private object VeraNetHolder {
    @Volatile
    var net: VeraNet? = null
}

/** The app's one [VeraNet], made the first time it's asked for */
fun veraNet(context: Context): VeraNet {
    VeraNetHolder.net?.let { return it }
    return synchronized(VeraNetHolder) {
        VeraNetHolder.net ?: run {
            val app = context.applicationContext
            VeraHttp.init(app)
            VeraNet.create(
                settings = { veraPluginSettings(app) },
                diskCache = VeraDiskCache(File(app.cacheDir, "vera-tier1")),
                metaCache = VeraDiskCache(File(app.cacheDir, "vera-meta"), VeraMetaKeep.ENTRIES),
                userAgent = VeraAgeLookup.wikidataUserAgent(BuildConfigVersion.name(app)),
            ).also { VeraNetHolder.net = it }
        }
    }
}
