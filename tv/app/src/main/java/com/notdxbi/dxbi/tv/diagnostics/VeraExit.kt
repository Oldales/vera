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
        context.getSystemService(ActivityManager::class.java)?.getHistoricalProcessExitReasons(context.packageName, 0, 0).orEmpty()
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

    /** What the last crashes were, once, the newest first; null: there was none since the last time this was asked. Off the main thread. */
    fun news(context: Context): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
        val prefs = context.getSharedPreferences(SEEN, Context.MODE_PRIVATE)
        val since = prefs.getLong(SHOWN, 0)
        val new = exits(context).filter { it.timestamp > since && crashed(it) }.sortedByDescending { it.timestamp }.take(3)
        if (new.isEmpty()) return null
        prefs.edit().putLong(SHOWN, new.first().timestamp).apply()
        // (only the last error is kept)
        val kept = new.firstOrNull { it.reason == ApplicationExitInfo.REASON_CRASH }
        return new.joinToString("\n") { told(context, it, it === kept) }
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
    private fun told(context: Context, exit: ApplicationExitInfo, kept: Boolean): String {
        val more = try {
            when (exit.reason) {
                ApplicationExitInfo.REASON_CRASH -> if (kept) File(context.filesDir, CRASH).takeIf { it.exists() }?.readText() else null
                ApplicationExitInfo.REASON_CRASH_NATIVE -> exit.traceInputStream?.use { VeraTombstone.read(upTo(it, MOST)) ?: "its trace couldn't be read" } ?: "the phone has no trace of it"
                ApplicationExitInfo.REASON_ANR -> exit.traceInputStream?.use { mainThread(it.bufferedReader().lineSequence()) }
                else -> null
            }
        } catch (e: IOException) {
            "its trace couldn't be read (${e.javaClass.simpleName})"
        }
        val time = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.ROOT).format(java.util.Date(exit.timestamp))
        return "$time, reason ${exit.reason}, status ${exit.status}, memory ${exit.pss / 1024} MB, Android ${Build.VERSION.SDK_INT}\n${exit.description.orEmpty()}\n${more.orEmpty()}".take(9000)
    }

    /** (such a file is 1 MB or so; one that's cut off isn't read) */
    private fun upTo(from: java.io.InputStream, most: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val piece = ByteArray(64 * 1024)
        while (out.size() < most) out.write(piece, 0, from.read(piece).takeIf { it > 0 } ?: break)
        return out.toByteArray()
    }

    /** Where the main thread was when Vera stopped answering */
    fun mainThread(lines: Sequence<String>): String =
        lines.dropWhile { !it.startsWith("\"main\"") }.takeWhile { it.isNotBlank() }.filter { "://" !in it }.take(45).joinToString("\n")

    private const val MOST = 16 * 1024 * 1024

    /** (a new name: the first notes left out the thread that crashed, so those crashes are told once more) */
    private const val SHOWN = "shown"
}
