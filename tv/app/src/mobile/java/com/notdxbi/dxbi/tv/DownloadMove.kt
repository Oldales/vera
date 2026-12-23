package com.notdxbi.dxbi.tv

import java.io.File
import java.io.IOException

/**
 * Vera: moving the downloads' folder to another place (the phone or a memory card) without losing any: they're copied
 * into a new folder beside the destination, which takes the destination's name only once it holds everything. Media3's
 * store ([folder]: SimpleCache) is known by its "<id>.uid" file; a copy keeps the id, as its list of files goes by it.
 */
internal object DownloadMove {
    /** Spare room asked for beyond the downloads themselves */
    const val SPARE_BYTES = 100_000_000L
    // (beside the store, never its own name: a copy cut short is no store, and one moved away from is no store any more)
    private const val COPYING = ".moving"
    private const val DONE_WITH = ".moved"

    /** A reason the viewer can read */
    class Problem(message: String) : IOException(message)

    sealed class Plan {
        /** Copy them there: nothing of the viewer's is there yet */
        data object Copy : Plan()
        /** Other downloads are there: only a yes from the viewer switches to them, and nothing is copied or deleted */
        data object Occupied : Plan()
        data class NoRoom(val needed: Long) : Plan()
    }

    fun plan(from: File, to: File, free: Long): Plan {
        val needed = files(from).sumOf { it.length() }
        return when {
            holdsOthers(from, to) -> Plan.Occupied
            free in 0 until needed + SPARE_BYTES -> Plan.NoRoom(needed)
            else -> Plan.Copy
        }
    }

    /**
     * Whether [to] holds downloads that aren't [from]'s own. A store with nothing in it (its id alone) holds none; one
     * with [from]'s id is what an earlier move of these same downloads left there, by a Vera that was closed meanwhile.
     */
    fun holdsOthers(from: File, to: File): Boolean = files(to).any { !isId(it) } && !sameStore(from, to)

    private fun sameStore(a: File, b: File): Boolean = ids(a).let { it.isNotEmpty() && it == ids(b) }
    private fun ids(folder: File): Set<String> = folder.listFiles().orEmpty().filter(::isId).map { it.name }.toSet()
    private fun isId(file: File) = file.name.endsWith(".uid")
    private fun files(folder: File): List<File> = folder.walkTopDown().filter { it.isFile }.toList()
    private fun beside(folder: File, suffix: String) = File(folder.parentFile, folder.name + suffix)

    /**
     * Copies [from] to [to] and leaves [from] as it is. When it fails, [to] is as it was and only the new folder is gone.
     * [switch] makes the new place the chosen one (false: it couldn't); [from] can go after that ([discard]).
     */
    fun copy(from: File, to: File, free: Long, progress: (Float) -> Unit, switch: () -> Boolean) {
        when (val plan = plan(from, to, free)) {
            Plan.Occupied -> throw Problem("There are other downloads there already. Nothing was moved.")
            is Plan.NoRoom -> throw Problem("Not enough space there: it needs ${"%.1f".format(plan.needed / 1e9)} GB.")
            Plan.Copy -> Unit
        }
        val copying = beside(to, COPYING)
        val aside = beside(to, DONE_WITH)
        var setAside = false
        var inPlace = false
        try {
            if (!remove(copying) || !remove(aside) || !copying.mkdirs()) throw IOException("no folder to copy into")
            val list = files(from)
            val total = list.sumOf { it.length() }.coerceAtLeast(1)
            var copied = 0L
            for (f in list) {
                val target = File(copying, f.relativeTo(from).path)
                target.parentFile?.mkdirs()
                f.inputStream().use { input ->
                    target.outputStream().use { out ->
                        val buf = ByteArray(1 shl 16)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            copied += n
                            progress((copied.toFloat() / total).coerceAtMost(1f))
                        }
                        // (on the card for real before the originals go)
                        out.fd.sync()
                    }
                }
                if (target.length() != f.length()) throw IOException("a file came out short")
            }
            // (what's there holds no other downloads, see plan: an empty store, or an unfinished copy of these)
            if (to.exists()) {
                if (!to.renameTo(aside)) throw IOException("the folder there is in use")
                setAside = true
            }
            if (!copying.renameTo(to)) throw IOException("the copy couldn't take its place")
            inPlace = true
            if (!switch()) throw IOException("the choice wasn't saved")
        } catch (e: Exception) {
            remove(if (inPlace) to else copying)
            if (setAside) aside.renameTo(to)
            throw e
        }
        remove(aside)
    }

    /** The store moved away from: renamed first, so one that's half deleted when Vera is closed is no store */
    fun discard(from: File) {
        val gone = beside(from, DONE_WITH)
        remove(if (remove(gone) && from.renameTo(gone)) gone else from)
    }

    /** As Vera starts: what a move left beside [store] when Vera was closed during it */
    fun clean(store: File) {
        val aside = beside(store, DONE_WITH)
        // (closed between setting the folder aside and the copy taking its place)
        if (aside.exists() && !store.exists() && beside(store, COPYING).exists()) aside.renameTo(store)
        remove(beside(store, COPYING))
        remove(aside)
    }

    private fun remove(folder: File): Boolean = !folder.exists() || folder.deleteRecursively()
}
