package com.notdxbi.dxbi.tv.playback

import android.util.Log
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentSkipListMap
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

/** A copy whose sound may or may not fit. [fit]: where it was found so far, which it's played by when the viewer says so. [all]: with the
 *  others that couldn't be told, to be listened to one after the other. */
internal class BorrowUnsure(val language: BorrowLanguage, val copy: BorrowSpare, val fit: BorrowFit, val all: List<BorrowSpare> = listOf(copy))

/**
 * Compares copies with the video, one at a time ([BorrowProof]), over connections of its own: the copy's sound loads for playing
 * meanwhile. The video's file is opened for it once, and let go with [done]. What was found is kept with the two files, so a
 * copy is only compared once. [fit] and [done]: one thread, which isn't blocked.
 */
internal class BorrowCompare(
    private val proof: BorrowProof,
    private val film: BorrowCopySpec,
    private val limits: BorrowLimits,
    /** The video's original language */
    private val original: String,
    /** A connection to a copy, or to the video, whose file is that long (-1: not known yet) */
    private val link: (BorrowCopySpec, Long) -> BorrowLink?,
    private val spoken: (androidx.media3.common.Format, Boolean) -> BorrowSpoken,
    private val allowed: () -> Boolean,
    /** [BorrowEnd.inOneGo]. It may wait a moment for the film to load. */
    private val inOneGo: (Long) -> Boolean,
    private val saved: (String) -> String?,
    private val save: (String, String) -> Unit,
) {
    private class Film(val file: BorrowFile, val size: Long, val sequential: Boolean) {
        /** By track */
        val heard = HashMap<Int, HashMap<Pair<Long, Long>, FloatArray?>>()
    }

    @Volatile private var mine: Film? = null
    /** Its file can't be read here, so nothing can be compared with it */
    @Volatile private var mute = false

    /** Since [count] was called last: copies compared, how long it took, and requests */
    var compared = 0
        private set
    var wallMs = 0L
        private set
    var requests = 0
        private set

    /** Everything it read of both files, since the player was opened */
    val bytes: Long get() = read.get() + running.sumOf { it.bytes }
    private val read = AtomicLong(0)
    private val running = ConcurrentHashMap.newKeySet<Attempt>()
    /** Once [bytes] are this many nothing more is read: for what nobody asked for */
    @Volatile var most = Long.MAX_VALUE
    val spent: Boolean get() = bytes >= most
    /** What was found of those without an answer yet, by [BorrowTiming.files]. Whoever asks again goes on from there. */
    private val begun = HashMap<String, BorrowKnown>()

    fun count() { compared = 0; wallMs = 0; requests = 0 }

    /** One attempt: closing it ends whatever it waits for */
    private inner class Attempt {
        @Volatile var over = false
            private set
        private val links = ArrayList<BorrowLink>()
        val requests: Int get() = synchronized(links) { links.sumOf { it.requestCount } }
        val bytes: Long get() = synchronized(links) { links.sumOf { it.byteCount } }

        fun open(of: BorrowCopySpec, size: Long): BorrowLink {
            val made = link(of, size) ?: throw BorrowRefused("no such link")
            synchronized(links) { links += made }
            if (over) { made.close(); throw BorrowStopped() }
            return made
        }

        fun close() {
            over = true
            synchronized(links) { links.toList() }.forEach { it.close() }
        }
    }

    /**
     * [mostMs]: with no answer by then it can't be told. [likely]: the first of its places agreed, with [BorrowFit.laterUs] by that
     * one (another thread, once at most, and never for an answer that was kept). [BorrowSpare.pieces] is what else is known then.
     * [leaves]: [BorrowEnd.leaves]. [free]: as for [verdict].
     */
    suspend fun fit(copy: BorrowSpare, videoMs: Long, mostMs: Long, leaves: Long = BorrowPace.RESERVE, free: Boolean = true, likely: (Long) -> Unit = {}): BorrowFit {
        val files = BorrowTiming.files(copy.size, copy.trackIndex, videoMs)
        if (files.isNotEmpty()) BorrowFitRules.saved(saved(files), videoMs)?.let { copy.pieces = it.pieces; copy.fit = it.fit; copy.anyway = it.anyway; return it.fit }
        begun[files]?.let { return goOn(it, copy, videoMs, free) }
        // (one that's stopped can still be on its way out)
        val hits = ConcurrentSkipListMap<Long, Long>()
        var through = false
        val fit = attempt(copy, mostMs, leaves, BorrowFit.Unsure(null), { "compared: ${BorrowFitRules.word(it)} ${it.laterUs / 1000} ms" }) { film, theirs, both, stop ->
            if (theirs == null) BorrowFit.Unsure(null)
            else proof.check(film!!, theirs, both, stop, hits) { offMs -> if (!stop()) likely(BorrowFit.Fits(offMs).laterUs) }.also { through = true }
        }
        compared++
        copy.known = BorrowKnown()
        copy.fit = fit
        copy.hits = hits
        // (cuts of a few seconds each can be further apart than it looked: then only one place was found)
        copy.pieces = if (hits.isEmpty()) null else BorrowPieces(videoMs, pieceMs(copy), if (fit is BorrowFit.Fits) hits.mapValues { fit.offMs } else hits, fits = fit is BorrowFit.Fits)
        // (one that moves is looked at further before that's kept)
        if (fit !== BorrowFit.Moves) save(copy, videoMs)
        // (a connection that broke before anything was found says nothing)
        if ((fit is BorrowFit.Unsure || fit === BorrowFit.Moves) && (through || hits.isNotEmpty())) goesOn(copy, videoMs)
        return fit
    }

    private fun goesOn(copy: BorrowSpare, videoMs: Long) {
        val files = BorrowTiming.files(copy.size, copy.trackIndex, videoMs)
        if (files.isNotEmpty()) begun[files] = copy.known
    }

    /** The same two files were compared before without an answer: [copy] goes on with what was found since. One that was listened to in vain is listened to at other
     *  places now. */
    private fun goOn(known: BorrowKnown, copy: BorrowSpare, videoMs: Long, free: Boolean): BorrowFit {
        copy.known = known
        // (the last place that was listened to can be what it took, and whoever asked for that was gone before it was told)
        if (copy.fit is BorrowFit.Unsure && verdict(copy, videoMs, free) is BorrowFit.Unsure) { copy.listen?.again(); copy.apart = false }
        if (copy.fit === BorrowFit.Moves && copy.pieces == null) copy.pieces = BorrowPieces(videoMs, pieceMs(copy), copy.listen?.places(BorrowFit.Moves) ?: copy.hits)
        return copy.fit!!
    }

    /**
     * Looks further at a copy that was found somewhere in the video, but not with one shift, until it's known how it goes with it at
     * [fromMs], where the viewer is, and a little on from where they are by then: it [BorrowFit.Moves] then. What it looks at is before
     * [tillMs]. false: it can't be told, or not at [fromMs].
     */
    suspend fun pieces(copy: BorrowSpare, videoMs: Long, fromMs: Long, tillMs: Long, mostMs: Long, leaves: Long = BorrowPace.RESERVE): Boolean {
        val pieces = copy.pieces ?: return false
        val begun = pieces.begun
        val began = now()
        fun enough() = pieces.map.whole(fromMs * 1000, (fromMs + now() - began + SOON_MS) * 1000)
        val found = attempt(copy, mostMs, leaves, null, { "in pieces: $it" }) { film, theirs, _, stop ->
            if (theirs == null) null
            else {
                val ask = proof.ask(film!!, theirs, stop)
                if (!begun && !pieces.start(ask)) false
                else { while (!stop() && !enough() && pieces.step(ask, fromMs, tillMs)) Unit; true }
            }
        }
        // (cut short it's tried again another time)
        if (found == false) copy.pieces = null
        if (pieces.begun) copy.fit = BorrowFit.Moves
        if (found == false || pieces.begun) save(copy, videoMs)
        return pieces.begun && found != false && pieces.map.known(fromMs * 1000)
    }

    /** Whether a copy that's listened to is in pieces, going by every place that was found of it. true: it is, and it's known how it goes at [fromMs]. */
    suspend fun apart(copy: BorrowSpare, videoMs: Long, fromMs: Long, tillMs: Long, mostMs: Long): Boolean {
        if (copy.pieces?.begun != true) copy.pieces = BorrowPieces(videoMs, pieceMs(copy), tried(copy) + found(copy), wary = true)
        val known = pieces(copy, videoMs, fromMs, tillMs, mostMs, BorrowPace.LOW)
        // (cut short it isn't tried again either: listening goes on, and that may tell)
        if (!spent) copy.apart = true
        goesOn(copy, videoMs)
        return known
    }

    /** What looking for its pieces found before that was cut short */
    private fun tried(copy: BorrowSpare): Map<Long, Long> = copy.pieces?.takeIf { !it.begun }?.places.orEmpty()

    fun found(copy: BorrowSpare): Map<Long, Long> = copy.listen?.found() ?: copy.hits

    /** What listening to [copy] has come to; null: it goes on */
    fun verdict(copy: BorrowSpare, videoMs: Long, free: Boolean): BorrowFit? {
        val fit = copy.listen?.verdict(free) ?: return null
        if (fit == copy.fit) return fit
        copy.fit = fit
        val found = copy.listen!!.places(fit)
        if (fit is BorrowFit.Fits || fit === BorrowFit.Moves) copy.pieces = BorrowPieces(videoMs, pieceMs(copy), if (fit === BorrowFit.Moves) tried(copy).filter { (place, off) -> BorrowListen.goesWith(found, place, off) } + found else found, fits = fit is BorrowFit.Fits)
        // (one that moves is looked at further before that's kept)
        if (fit !== BorrowFit.Moves) save(copy, videoMs)
        return fit
    }

    /** Listens to one more place of a copy that couldn't be told ([BorrowListen]). false: it couldn't be read just now. */
    suspend fun listen(copy: BorrowSpare, videoMs: Long, mostMs: Long): Boolean =
        attempt(copy, mostMs, BorrowPace.LOW, false, { "listened: $it, ${copy.listen?.looked} places" }) { film, theirs, both, stop ->
            if (theirs == null) false
            else (copy.listen ?: BorrowListen(videoMs, BorrowFitRules.pieceMs(both), both, copy.hits.toMap()).also { copy.listen = it })
                .step(proof.ask(film!!, theirs, stop), stop)
        }.also { if (it) goesOn(copy, videoMs) }

    /** One more thing about a copy that plays; false: there's nothing left to find out from [fromMs] to [tillMs] */
    suspend fun more(copy: BorrowSpare, videoMs: Long, fromMs: Long, tillMs: Long, mostMs: Long): Boolean {
        val pieces = copy.pieces ?: return false
        if (!pieces.asks(fromMs, tillMs)) return false
        attempt(copy, mostMs, BorrowPace.LOW, null, { "looked on: ${pieces.looks}" }) { film, theirs, _, stop ->
            if (theirs != null) {
                val ask = proof.ask(film!!, theirs, stop)
                val looks = pieces.looks
                // (what follows from what's known already takes no look)
                while (!stop() && pieces.step(ask, fromMs, tillMs) && pieces.looks == looks) Unit
            }
        }
        save(copy, videoMs)
        return true
    }

    private fun save(copy: BorrowSpare, videoMs: Long) {
        val fit = copy.fit ?: return
        val files = BorrowTiming.files(copy.size, copy.trackIndex, videoMs)
        if (files.isNotEmpty()) BorrowFitRules.save(fit, copy.pieces)?.let { save(files, it) }
    }

    /** How much is compared at a place, going by what's known of the video's sound: a dub alone takes more */
    private fun pieceMs(copy: BorrowSpare): Long =
        copy.known.pieceMs ?: both(copy)?.let(BorrowFitRules::pieceMs)?.also { copy.known.pieceMs = it } ?: BorrowFitRules.pieceMs(true)

    private suspend fun <T> attempt(
        copy: BorrowSpare, mostMs: Long, leaves: Long, none: T, tell: (T) -> String, what: (BorrowEnd?, BorrowEnd?, Boolean, () -> Boolean) -> T,
    ): T {
        val began = now()
        val attempt = Attempt()
        running += attempt
        try {
            val answer = withTimeoutOrNull(mostMs) {
                suspendCancellableCoroutine<T> { wait ->
                    wait.invokeOnCancellation { attempt.close() }
                    Dispatchers.IO.asExecutor().execute { wait.resumeWith(runCatching { compare(attempt, copy, leaves, none, what) }) }
                }
            } ?: none
            Log.i(BorrowLog.TAG, "${tell(answer)}, ${attempt.requests} requests, ${now() - began} ms")
            return answer
        } finally {
            attempt.close()
            wallMs += now() - began
            requests += attempt.requests
            running -= attempt
            read.addAndGet(attempt.bytes)
        }
    }

    /** The viewer had it played although it couldn't be told: they aren't asked again for these files */
    fun accept(of: BorrowUnsure, videoMs: Long) {
        val files = BorrowTiming.files(of.copy.size, of.copy.trackIndex, videoMs)
        if (files.isNotEmpty()) BorrowFitRules.save(of.fit, null, anyway = true)?.let { save(files, it) }
    }

    /** Nothing more is compared for now */
    fun done() { mine = null; mute = false }

    /** Both tracks that are compared are in one language; null: the video wasn't opened yet, or there's nothing to compare */
    private fun both(copy: BorrowSpare): Boolean? = mine?.let { pair(it, copy) }?.both

    private fun pair(film: Film, copy: BorrowSpare) = BorrowFitRules.pair(
        film.file.sounds.map { spoken(it, proof.hears(it)) }, copy.file.sounds.map { spoken(it, proof.hears(it)) }, copy.trackIndex, original,
    )

    // (off the main thread. One that was stopped can still be on its way out, so the next waits for it.)
    @Synchronized
    private fun <T> compare(attempt: Attempt, copy: BorrowSpare, leaves: Long, none: T, what: (BorrowEnd?, BorrowEnd?, Boolean, () -> Boolean) -> T): T = try {
        val film = opened(attempt)
        val pair = film?.let { pair(it, copy) }
        if (film == null || pair == null) what(null, null, false) { true }
        else what(
            BorrowEnd(film.file, pair.film, attempt.open(this.film, film.size), film.sequential, film.heard.getOrPut(pair.film) { HashMap() }, inOneGo, leaves),
            BorrowEnd(copy.file, pair.copy, attempt.open(copy.copy, copy.size), copy.sequentialOnly, inOneGo = inOneGo, leaves = leaves),
            pair.both,
        ) { attempt.over || spent || !allowed() }
    } catch (e: IOException) {
        Log.i(BorrowLog.TAG, "couldn't compare: ${BorrowLog.words(e)}")
        none
    } catch (e: RuntimeException) { // (a file nobody has tried before)
        Log.w(BorrowLog.TAG, "couldn't compare: ${BorrowLog.words(e)}")
        none
    } catch (e: OutOfMemoryError) {
        Log.w(BorrowLog.TAG, "no memory to compare")
        none
    }

    private fun opened(attempt: Attempt): Film? {
        mine?.let { return it }
        if (mute) return null
        val link = attempt.open(film, -1)
        val file = try {
            BorrowFile.open(link, limits)
        } catch (e: BorrowRefused) {
            mute = true
            throw e
        }
        var sequential = false
        if (!link.confirmedMultipart) {
            try {
                link.read(listOf(BorrowPiece(0, 16), BorrowPiece(4096, 16)))
            } catch (e: BorrowSinglePiece) {
                sequential = file is BorrowMkv
                if (!sequential) { mute = true; throw e }
            }
        }
        return Film(file, link.size, sequential).also { mine = it }
    }

    private fun now() = System.nanoTime() / 1_000_000

    private companion object {
        /** With this much known ahead of the viewer it can play, and the rest is found out meanwhile */
        const val SOON_MS = 10_000L
    }
}
