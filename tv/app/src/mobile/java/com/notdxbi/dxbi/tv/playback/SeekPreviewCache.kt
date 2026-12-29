package com.notdxbi.dxbi.tv.playback

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.util.LruCache
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest

/**
 * Two-tier thumbnail cache for C2 seek previews:
 * - RAM LRU (`RGB_565`, capped at 8 MB ≈ 68 bitmaps at 320×180)
 * - Disk LRU (`cacheDir/vera_seek_thumbs/<viewerHash>/<filmKey>/<slot>.webp`, capped at 24 MB across all titles)
 *
 * Hard invariant (`SeekPreviewSpec.c2_adult_never_on_disk`): when [diskEnabled] is false (18+ titles),
 * no directory is created and no frame is ever read from or written to disk.
 */
class SeekPreviewCache(
    private val cacheRoot: File,
    viewerId: String,
    filmKey: String,
    private val diskEnabled: Boolean,
    private val ramMaxBytes: Int = SeekPreviewRules.MAX_RAM_BYTES.toInt(),
    private val diskMaxBytes: Long = SeekPreviewRules.MAX_DISK_BYTES,
) {
    private val ram = object : LruCache<Int, Bitmap>(ramMaxBytes) {
        override fun sizeOf(key: Int, value: Bitmap): Int = value.byteCount.coerceAtLeast(1)
    }
    private val filmDir: File = File(File(cacheRoot, sha256Short(viewerId.ifEmpty { "default" })), sha256Short(filmKey))
    @Volatile var diskBytesWritten: Long = 0L
        private set
    @Volatile var diskFramesWritten: Int = 0
        private set

    fun get(slot: Int, allowDisk: Boolean = diskEnabled): Bitmap? {
        synchronized(ram) {
            ram.get(slot)?.takeIf { !it.isRecycled }?.let { return it }
        }
        if (!diskEnabled || !allowDisk) return null
        val file = File(filmDir, "$slot.webp")
        if (!file.isFile) return null
        val opts = BitmapFactory.Options().apply { inPreferredConfig = Bitmap.Config.RGB_565 }
        val bmp = runCatching { BitmapFactory.decodeFile(file.absolutePath, opts) }.getOrNull() ?: return null
        file.setLastModified(System.currentTimeMillis())
        synchronized(ram) { ram.put(slot, bmp) }
        return bmp
    }

    fun has(slot: Int): Boolean = synchronized(ram) { ram.get(slot)?.let { !it.isRecycled } == true }

    /** Pure in-memory slot keys (safe for UI thread; never touches disk). */
    fun ramSlots(): Set<Int> = synchronized(ram) { ram.snapshot().keys.toSet() }

    fun cachedSlots(): Set<Int> {
        val out = HashSet<Int>()
        synchronized(ram) {
            for (k in ram.snapshot().keys) out += k
        }
        if (diskEnabled && filmDir.isDirectory) {
            filmDir.listFiles()?.forEach { f ->
                if (f.isFile && f.name.endsWith(".webp")) {
                    f.name.removeSuffix(".webp").toIntOrNull()?.let { out += it }
                }
            }
        }
        return out
    }

    fun put(slot: Int, bitmap: Bitmap, isAdultTitle: Boolean, stillAllowed: Boolean) {
        if (!stillAllowed) return
        synchronized(ram) { ram.put(slot, bitmap) }
        if (!diskEnabled || !SeekPreviewRules.mayWriteDisk(isAdultTitle, stillAllowed)) return
        runCatching {
            if (!filmDir.exists()) filmDir.mkdirs()
            val target = File(filmDir, "$slot.webp")
            val tmp = File(filmDir, "$slot.webp.tmp")
            val fmt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Bitmap.CompressFormat.WEBP_LOSSY
            } else {
                @Suppress("DEPRECATION")
                Bitmap.CompressFormat.WEBP
            }
            FileOutputStream(tmp).use { out ->
                if (!bitmap.compress(fmt, WEBP_QUALITY, out)) {
                    tmp.delete()
                    return@runCatching
                }
            }
            if (!tmp.renameTo(target)) {
                tmp.delete()
                return@runCatching
            }
            diskBytesWritten += target.length()
            diskFramesWritten++
            trimDisk()
        }
    }

    fun clearRam() {
        synchronized(ram) { ram.evictAll() }
    }

    private fun trimDisk() {
        if (!cacheRoot.isDirectory) return
        val entries = ArrayList<Pair<String, Pair<Long, Long>>>()
        cacheRoot.walkBottomUp().forEach { f ->
            if (f.isFile && f.name.endsWith(".webp")) {
                entries += f.absolutePath to (f.length() to f.lastModified())
            }
        }
        for (path in SeekPreviewRules.evictPlan(entries, diskMaxBytes)) {
            File(path).delete()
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

        fun clearAll(cacheDir: File) {
            runCatching { rootDir(cacheDir).deleteRecursively() }
        }
    }
}
