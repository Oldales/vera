package com.notdxbi.dxbi.tv.phone.net

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.UUID

/**
 * Thread-safe, atomic-write JSON disk cache with SHA-256 hashed filenames, TTL expiry,
 * corrupt-entry self-healing, and bounded entry count.
 *
 * Each entry lives in `<sha256(key)>.<expiryMs>.json`, and its mtime is the time it was written, so pruning
 * needs only a directory listing (expiry from the name, age from the mtime) and never parses an entry. Once
 * the cache passes [maxEntries] it drops expired entries, then the oldest-written, down to about 90% of the
 * cap, so the next prune is many writes away. Leftover `.tmp.<uuid>` files older than a minute are removed
 * at the first use and on every prune. Older `<sha256>.json` entries are renamed on the first scan.
 */
class VeraDiskCache(
    private val dir: File,
    private val maxEntries: Int = 600,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val lock = Any()

    /** Hash -> current file name and expiry. Built from one directory listing on first use. */
    private val index = HashMap<String, Entry>()
    private var loaded = false

    private class Entry(val name: String, val exp: Long)

    internal fun nowMs(): Long = clock()

    fun getJsonObject(key: String): JSONObject? = readValue(key) as? JSONObject

    fun getJsonArray(key: String): JSONArray? = readValue(key) as? JSONArray

    fun getString(key: String): String? = readValue(key) as? String

    fun put(key: String, value: Any, ttlMs: Long) {
        val hash = hashOf(key)
        val now = clock()
        if (ttlMs <= 0L) {
            synchronized(lock) {
                ensureLoadedLocked(now)
                removeLocked(hash)
            }
            return
        }
        if (maxEntries <= 0) {
            synchronized(lock) { clearLocked() }
            return
        }
        val exp = if (Long.MAX_VALUE - now < ttlMs) Long.MAX_VALUE else now + ttlMs
        val payload = JSONObject()
            .put("exp", exp)
            .put("v", value)
            .toString()

        val target = File(dir, "$hash.$exp.json")
        val tmp = File(dir, "$TMP_PREFIX${UUID.randomUUID()}")
        try {
            dir.mkdirs()
            tmp.writeText(payload, Charsets.UTF_8)
            runCatching { tmp.setLastModified(now) }
            synchronized(lock) {
                ensureLoadedLocked(now)
                if (!tmp.isFile) return
                if (!tmp.renameTo(target)) {
                    val copied = runCatching {
                        target.writeBytes(tmp.readBytes())
                        runCatching { target.setLastModified(now) }
                        true
                    }.getOrDefault(false)
                    tmp.delete()
                    if (!copied) return
                }
                if (!target.isFile) return

                val old = index.put(hash, Entry(target.name, exp))
                if (old != null && old.name != target.name) File(dir, old.name).delete()

                if (index.size > maxEntries) pruneLocked(now, target.name)
            }
        } catch (_: Throwable) {
            // Best-effort Tier-1 disk cache: full or unwritable storage must never fail a ready response.
        } finally {
            if (tmp.exists()) runCatching { tmp.delete() }
        }
    }

    fun remove(key: String) {
        val hash = hashOf(key)
        synchronized(lock) {
            ensureLoadedLocked(clock())
            removeLocked(hash)
        }
    }

    fun clear() {
        synchronized(lock) {
            clearLocked()
        }
    }

    private fun clearLocked() {
        val files = dir.listFiles()
        if (files != null) {
            for (f in files) {
                if (f.isFile) f.delete()
            }
        }
        index.clear()
        loaded = true
    }

    private fun removeLocked(hash: String) {
        val e = index.remove(hash) ?: return
        File(dir, e.name).delete()
    }

    private fun removeIfSameLocked(hash: String, name: String) {
        val cur = index[hash] ?: return
        if (cur.name != name) return
        index.remove(hash)
        File(dir, name).delete()
    }

    private fun readValue(key: String): Any? {
        val hash = hashOf(key)
        val now = clock()
        val name = synchronized(lock) {
            ensureLoadedLocked(now)
            val e = index[hash] ?: return null
            if (now >= e.exp) {
                removeLocked(hash)
                return null
            }
            e.name
        }
        val f = File(dir, name)
        val env = try {
            JSONObject(f.readText(Charsets.UTF_8))
        } catch (_: Throwable) {
            synchronized(lock) { removeIfSameLocked(hash, name) }
            return null
        }
        val exp = (env.opt("exp") as? Number)?.toLong()
        if (exp == null || !env.has("v") || now >= exp) {
            synchronized(lock) { removeIfSameLocked(hash, name) }
            return null
        }
        val value = env.opt("v")
        return if (value === JSONObject.NULL) null else value
    }

    private fun ensureLoadedLocked(now: Long) {
        if (loaded) return
        loaded = true
        scanLocked(now)
    }

    /**
     * Rebuilds [index] from one listing of [dir]: no entry is parsed except an older-format `<sha256>.json`,
     * which is renamed to carry its expiry. Drops expired entries, duplicate files for one key, and stale
     * temporary files. Returns the live files' mtimes (write time) by name.
     */
    private fun scanLocked(now: Long): Map<String, Long> {
        index.clear()
        val written = HashMap<String, Long>()
        val files = dir.listFiles() ?: return written
        for (f in files) {
            if (!f.isFile) continue
            val name = f.name
            if (name.startsWith(TMP_PREFIX)) {
                if (now - f.lastModified() > TMP_MAX_AGE_MS) f.delete()
                continue
            }
            val m = ENTRY_NAME.matchEntire(name)
            val hash: String
            var file = f
            val exp: Long
            if (m != null) {
                hash = m.groupValues[1]
                val parsed = m.groupValues[2].toLongOrNull()
                if (parsed == null) {
                    f.delete()
                    continue
                }
                exp = parsed
            } else {
                val legacy = LEGACY_NAME.matchEntire(name) ?: continue
                hash = legacy.groupValues[1]
                val parsed = readExpiryOrNull(f)
                if (parsed == null || now >= parsed) {
                    f.delete()
                    continue
                }
                val renamed = File(dir, "$hash.$parsed.json")
                if (!f.renameTo(renamed)) {
                    f.delete()
                    continue
                }
                file = renamed
                exp = parsed
            }
            if (now >= exp) {
                file.delete()
                continue
            }
            val mtime = file.lastModified()
            val prev = index[hash]
            if (prev != null) {
                // Two files for one key (a write stopped between rename and delete): keep the newer one.
                val prevTime = written[prev.name] ?: 0L
                if (prevTime > mtime || (prevTime == mtime && prev.exp >= exp)) {
                    file.delete()
                    continue
                }
                File(dir, prev.name).delete()
                written.remove(prev.name)
            }
            index[hash] = Entry(file.name, exp)
            written[file.name] = mtime
        }
        return written
    }

    private fun readExpiryOrNull(f: File): Long? {
        return try {
            val env = JSONObject(f.readText(Charsets.UTF_8))
            if (!env.has("v")) return null
            (env.opt("exp") as? Number)?.toLong()
        } catch (_: Throwable) {
            null
        }
    }

    private fun pruneLocked(now: Long, keepName: String) {
        val written = scanLocked(now)
        if (index.size <= maxEntries) return
        val target = lowWater()
        // (pairs, not the map's own entries: on the iPhone those can't be read once the map has changed)
        val live = index.toList().sortedWith(
            compareBy<Pair<String, Entry>> { it.second.name == keepName }
                .thenBy { written[it.second.name] ?: 0L }
                .thenBy { it.second.exp },
        )
        var i = 0
        while (index.size > target && i < live.size) {
            val (hash, e) = live[i++]
            if (e.name == keepName) break
            File(dir, e.name).delete()
            index.remove(hash)
        }
    }

    private fun lowWater(): Int = (maxEntries - maxOf(1, maxEntries / 10)).coerceAtLeast(1)

    private fun hashOf(key: String): String {
        val md = SHA256.get()!!
        md.reset()
        val digest = md.digest(key.toByteArray(Charsets.UTF_8))
        val hex = CharArray(digest.size * 2)
        val digits = HEX_DIGITS
        for (i in digest.indices) {
            val b = digest[i].toInt() and 0xFF
            hex[i * 2] = digits[b ushr 4]
            hex[i * 2 + 1] = digits[b and 0x0F]
        }
        return String(hex)
    }

    private companion object {
        private val SHA256 = ThreadLocal.withInitial { MessageDigest.getInstance("SHA-256") }
        private val HEX_DIGITS = "0123456789abcdef".toCharArray()
        private const val TMP_PREFIX = ".tmp."
        private const val TMP_MAX_AGE_MS = 60_000L
        private val ENTRY_NAME = Regex("([0-9a-f]{64})\\.([0-9]{1,19})\\.json")
        private val LEGACY_NAME = Regex("([0-9a-f]{64})\\.json")
    }
}
