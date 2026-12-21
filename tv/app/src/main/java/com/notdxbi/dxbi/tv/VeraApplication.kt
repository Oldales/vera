package com.notdxbi.dxbi.tv

import android.app.Application
import android.content.Context
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog

class VeraApplication : Application() {
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        VeraCrashLog.install(base)
    }

    override fun onCreate() {
        super.onCreate()
        Phone.initApp(this)
    }
}
