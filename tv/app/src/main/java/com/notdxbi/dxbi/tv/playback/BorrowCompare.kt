package com.notdxbi.dxbi.tv.playback

import android.util.Log
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

/** A copy whose sound may or may not fit: the viewer is asked. [fit]: where it was found so far, which it's played by then. */
internal class BorrowUnsure(val language: BorrowLanguage, val copy: BorrowSpare, val fit: BorrowFit)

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

    fun count() { compared = 0; wallMs = 0; requests = 0 }

    /** One attempt: closing it ends whatever it waits for */
    private inner class Attempt {
        @Volatile var over = false
            private set
        private val links = ArrayList<BorrowLink>()
        val requests: Int get() = synchronized(links) { links.sumOf { it.requestCount } }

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
     * one (another thread, once at most, and never for an answer that was kept).
     */
    suspend fun fit(copy: BorrowSpare, videoMs: Long, mostMs: Long, likely: (Long) -> Unit = {}): BorrowFit {
        val files = BorrowTiming.files(copy.size, copy.trackIndex, videoMs)
        if (files.isNotEmpty()) BorrowFitRules.saved(saved(files))?.let { return it }
        val began = now()
        val attempt = Attempt()
        try {
            val fit = withTimeoutOrNull(mostMs) {
                suspendCancellableCoroutine<BorrowFit> { wait ->
                    wait.invokeOnCancellation { attempt.close() }
                    Dispatchers.IO.asExecutor().execute { wait.resumeWith(runCatching { compare(attempt, copy, likely) }) }
                }
            } ?: BorrowFit.Unsure(null)
            Log.i(BorrowLog.TAG, "compared: ${BorrowFitRules.word(fit)} ${fit.laterUs / 1000} ms, ${attempt.requests} requests, ${now() - began} ms")
            if (files.isNotEmpty()) BorrowFitRules.save(fit)?.let { save(files, it) }
            return fit
        } finally {
            attempt.close()
            compared++
            wallMs += now() - began
            requests += attempt.requests
        }
    }

    /** The viewer had it played although it couldn't be told: they aren't asked again for these files */
    fun accept(of: BorrowUnsure, videoMs: Long) {
        val files = BorrowTiming.files(of.copy.size, of.copy.trackIndex, videoMs)
        if (files.isNotEmpty()) BorrowFitRules.save(of.fit, anyway = true)?.let { save(files, it) }
    }

    /** Nothing more is compared for now */
    fun done() { mine = null; mute = false }

    // (off the main thread. One that was stopped can still be on its way out, so the next waits for it.)
    @Synchronized
    private fun compare(attempt: Attempt, copy: BorrowSpare, likely: (Long) -> Unit): BorrowFit = try {
        val film = opened(attempt)
        val theirs = copy.file.sounds.map { spoken(it, proof.hears(it)) }
        val pair = film?.let { BorrowFitRules.pair(it.file.sounds.map { f -> spoken(f, proof.hears(f)) }, theirs, copy.trackIndex, original) }
        if (film == null || pair == null) BorrowFit.Unsure(null)
        else proof.check(
            BorrowEnd(film.file, pair.film, attempt.open(this.film, film.size), film.sequential, film.heard.getOrPut(pair.film) { HashMap() }, inOneGo),
            BorrowEnd(copy.file, pair.copy, attempt.open(copy.copy, copy.size), copy.sequentialOnly, inOneGo = inOneGo),
            pair.both,
            { attempt.over || !allowed() },
        ) { offMs -> if (!attempt.over) likely(BorrowFit.Fits(offMs).laterUs) }
    } catch (e: IOException) {
        Log.i(BorrowLog.TAG, "couldn't compare: ${BorrowLog.words(e)}")
        BorrowFit.Unsure(null)
    } catch (e: RuntimeException) { // (a file nobody has tried before)
        Log.w(BorrowLog.TAG, "couldn't compare: ${BorrowLog.words(e)}")
        BorrowFit.Unsure(null)
    } catch (e: OutOfMemoryError) {
        Log.w(BorrowLog.TAG, "no memory to compare")
        BorrowFit.Unsure(null)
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
}
