package com.notdxbi.dxbi.tv.playback

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.util.LruCache
import java.io.File
import java.security.MessageDigest

/**
 * The pictures of one film: up to 8 MB in memory, and up to 24 MB of all films in the app's cache folder
 * (`vera_seek_thumbs/<viewer>/<title>-<copy>/<slot>.webp`).
 *
 * They show what someone watched, so they go with signing out, Delete my data and removing a profile ([clearAll], [clearViewer]),
 * and nothing is written after that by a player that was open meanwhile. An 18+ title ([diskEnabled] off) writes nothing, and what was saved before the
 * title was marked is deleted.
 */
class SeekPreviewCache(
    private val cacheRoot: File,
    private val viewerId: String,
    title: String,
    copy: String,
    private val diskEnabled: Boolean,
    private val ramMaxBytes: Int = SeekPreviewRules.MAX_RAM_BYTES.toInt(),
    private val diskMaxBytes: Long = SeekPreviewRules.MAX_DISK_BYTES,
    /** [clearings] when the player opened */
    private val since: Int = clearings,
) {
    private val ram = object : LruCache<Int, Bitmap>(ramMaxBytes) {
        override fun sizeOf(key: Int, value: Bitmap): Int = value.byteCount.coerceAtLeast(1)
    }
    private val viewerDir = File(cacheRoot, sha256Short(viewerId))
    private val filmDir: File = File(viewerDir, sha256Short(title) + "-" + sha256Short(copy))
    @Volatile var diskBytesWritten: Long = 0L
        private set
    @Volatile var diskFramesWritten: Int = 0
        private set

    init {
        if (!diskEnabled) synchronized(DISK) {
            viewerDir.listFiles()?.filter { it.name.startsWith(sha256Short(title)) }?.forEach { it.deleteRecursively() }
        }
    }

    fun get(slot: Int, allowDisk: Boolean = diskEnabled): Bitmap? {
        synchronized(ram) {
            ram.get(slot)?.takeIf { !it.isRecycled }?.let { return it }
        }
        if (!allowDisk || viewerId.isEmpty() || !diskEnabled || since != clearings) return null
        val file = File(filmDir, "$slot.webp")
        if (!file.isFile) return null
        val opts = BitmapFactory.Options().apply { inPreferredConfig = Bitmap.Config.RGB_565 }
        val bmp = BitmapFactory.decodeFile(file.absolutePath, opts) ?: return null.also { file.delete() } // (damaged)
        file.setLastModified(System.currentTimeMillis())
        synchronized(ram) { ram.put(slot, bmp) }
        return bmp
    }

    fun has(slot: Int): Boolean = synchronized(ram) { ram.get(slot)?.let { !it.isRecycled } == true }

    /** Pure in-memory slot keys (safe for UI thread; never touches disk). */
    fun ramSlots(): Set<Int> = synchronized(ram) { ram.snapshot().keys.toSet() }

    fun put(slot: Int, bitmap: Bitmap) {
        synchronized(ram) { ram.put(slot, bitmap) }
    }

    /** Whether a picture may be written now */
    fun maySave(stillAllowed: Boolean) =
        SeekPreviewRules.mayWriteDisk(!diskEnabled, stillAllowed, viewerId.isNotEmpty(), cleared = since != clearings)

    /** Keeps [bitmap] for the next time this film plays */
    fun save(slot: Int, bitmap: Bitmap, stillAllowed: Boolean) {
        if (!maySave(stillAllowed)) return
        val packed = java.io.ByteArrayOutputStream(16 * 1024)
        val fmt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Bitmap.CompressFormat.WEBP_LOSSY
        } else {
            @Suppress("DEPRECATION")
            Bitmap.CompressFormat.WEBP
        }
        if (bitmap.compress(fmt, WEBP_QUALITY, packed)) write(slot, packed.toByteArray(), stillAllowed)
    }

    internal fun write(slot: Int, packed: ByteArray, stillAllowed: Boolean): Unit = synchronized(DISK) {
        if (!maySave(stillAllowed)) return@synchronized
        val tmp = File(filmDir, "$slot.webp.tmp")
        try {
            filmDir.mkdirs()
            tmp.writeBytes(packed)
            if (!tmp.renameTo(File(filmDir, "$slot.webp"))) throw java.io.IOException("not renamed")
            diskBytesWritten += packed.size
            diskFramesWritten++
        } catch (e: java.io.IOException) { // (no room left: the picture is still in memory)
            android.util.Log.i("VeraSeekPreview", "a picture wasn't saved: ${BorrowLog.words(e)}")
            tmp.delete()
        }
    }

    fun clearRam() {
        synchronized(ram) { ram.evictAll() }
    }

    /** Oldest first, down to [diskMaxBytes]. It looks at every file: once for a lot of pictures. */
    fun trimDisk() = synchronized(DISK) {
        val entries = cacheRoot.walkBottomUp().filter { it.isFile }.map { it.absolutePath to (it.length() to it.lastModified()) }.toList()
        for (path in SeekPreviewRules.evictPlan(entries, diskMaxBytes)) File(path).delete()
        cacheRoot.listFiles()?.forEach { viewer ->
            viewer.listFiles()?.forEach { it.delete() } // (only an empty folder goes)
            viewer.delete()
        }
    }

    companion object {
        const val DIR_NAME = "vera_seek_thumbs"
        private const val WEBP_QUALITY = 75

        fun rootDir(cacheDir: File): File = File(cacheDir, DIR_NAME)

        fun sha256Short(input: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
            val sb = StringBuilder(16)
            for (i in 0 until 8) {
                sb.append(((digest[i].toInt() and 0xFF) or 0x100).toString(16).substring(1))
            }
            return sb.toString()
        }

        private val DISK = Any()
        /** Goes up when saved pictures are deleted: a player that was open then writes no more of them */
        @Volatile var clearings = 0
            private set

        fun clearAll(cacheDir: File) = clear(rootDir(cacheDir))

        fun clearViewer(cacheDir: File, viewerId: String) = clear(File(rootDir(cacheDir), sha256Short(viewerId)))

        private fun clear(folder: File) = synchronized(DISK) {
            clearings++
            if (folder.exists() && !folder.deleteRecursively()) android.util.Log.w("VeraSeekPreview", "saved pictures weren't all deleted")
        }
    }
}
