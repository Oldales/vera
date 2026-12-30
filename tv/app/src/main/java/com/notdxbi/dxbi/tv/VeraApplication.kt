package com.notdxbi.dxbi.tv

import android.app.Application
import android.content.Context
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog
import java.io.File
import kotlin.concurrent.thread

class VeraApplication : Application() {
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        VeraCrashLog.install(base)
    }

    override fun onCreate() {
        super.onCreate()
        Phone.initApp(this)
        // (betas up to 353 kept facts about played files here. Nothing does any more: can go once no such beta is around)
        thread(name = "vera-old-file") { File(noBackupFilesDir, "vera-file-facts.json").delete() }
    }
}
