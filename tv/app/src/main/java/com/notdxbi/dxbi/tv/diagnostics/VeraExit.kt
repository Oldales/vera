package com.notdxbi.dxbi.tv.diagnostics

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.util.Log
import java.io.File
import java.io.IOException

/** How the app closed the last time, as the phone itself tells it (Android 11 and later), and where in the code a crash was. Only on this device. */
internal object VeraExit {
    private const val CRASH = "vera-last-crash.txt"
    private const val SEEN = "vera-exit"

    /** Whether the app crashed since [sinceMs]. Before Android 11 nobody says: whatever didn't close the usual way counts. */
    fun crashedSince(context: Context, sinceMs: Long): Boolean =
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) true else exits(context).any { it.timestamp >= sinceMs && crashed(it) }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
    private fun exits(context: Context): List<ApplicationExitInfo> =
        context.getSystemService(ActivityManager::class.java)?.getHistoricalProcessExitReasons(context.packageName, 0, 8).orEmpty()
            .filter { it.processName == context.packageName }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
    private fun crashed(exit: ApplicationExitInfo): Boolean = isCrash(exit.reason, exit.importance)

    /** Out of memory only while it was on screen: one that waits behind other apps is closed all the time */
    fun isCrash(reason: Int, importance: Int): Boolean = when (reason) {
        ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_CRASH_NATIVE, ApplicationExitInfo.REASON_ANR -> true
        ApplicationExitInfo.REASON_LOW_MEMORY -> importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND_SERVICE
        else -> false
    }

    /** Before the process goes: the kinds of error and where, never their words, which can have a link in them */
    fun keep(context: Context, error: Throwable) = try {
        File(context.filesDir, CRASH).writeText(where(error))
    } catch (e: IOException) {
        Log.w("VeraExit", "the crash couldn't be kept (${e.javaClass.simpleName})")
    }

    fun where(error: Throwable): String = generateSequence(error) { it.cause?.takeIf { c -> c !== it } }.take(4).joinToString("\ncaused by ") { e ->
        e.javaClass.name + e.stackTrace.take(18).joinToString("") { "\n  ${it.className}.${it.methodName}:${it.lineNumber}" }
    }

    /** What the last crash was, once; null: there was none since the last time this was asked. Off the main thread. */
    fun news(context: Context): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
        val prefs = context.getSharedPreferences(SEEN, Context.MODE_PRIVATE)
        val last = exits(context).firstOrNull(::crashed) ?: return null
        if (last.timestamp <= prefs.getLong("seen", 0)) return null
        prefs.edit().putLong("seen", last.timestamp).apply()
        val more = try {
            if (last.reason == ApplicationExitInfo.REASON_CRASH) File(context.filesDir, CRASH).takeIf { it.exists() }?.readText()
            else last.traceInputStream?.use { words(it.readBytes().copyOf(MOST)) }
        } catch (e: IOException) {
            "its trace couldn't be read (${e.javaClass.simpleName})"
        }
        return "Reason ${last.reason}, status ${last.status}, memory ${last.pss / 1024} MB\n${last.description.orEmpty()}\n${more.orEmpty()}".take(6000)
    }

    /** The words in a native crash's trace: its signal, libraries and functions. The rest of that file is numbers. */
    fun words(trace: ByteArray): String {
        val out = StringBuilder()
        val word = StringBuilder()
        var had = ""
        for (b in trace) {
            val c = b.toInt()
            if (c in 32..126) { word.append(c.toChar()); continue }
            val w = word.toString()
            word.clear()
            if (w.length >= 6 && w != had && out.length < 5000 && "://" !in w) { out.append(w).append('\n'); had = w }
        }
        return out.toString()
    }

    private const val MOST = 48 * 1024
}
