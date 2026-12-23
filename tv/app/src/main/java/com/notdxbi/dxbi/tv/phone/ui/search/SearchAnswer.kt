package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row

/**
 * Which answer typed Search shows (main quest phase 2, audit #7 and #23): Searching…, the results, "Nothing called",
 * "Couldn't reach your addons", or the answer with one muted "… didn't load." line. Mirrors
 * `vera/proofs/SearchAnswerSpec.lean` (`SearchAnswerTest` checks the same theorems).
 *
 * [State.ask] counts searches: a new query ([query]), Try again ([retry]) and getting back online ([reconnect]) each
 * start one, and an answer to an older ask is ignored ([answer]), so the old failed rows can't bring the error straight
 * back. [State.recovering]: the ask came from Try again or getting back online. Only then does a source that still
 * failed get its muted line: many addons answer a search they find nothing for with an error, so on an ordinary search
 * a few always fail.
 */
internal object SearchAnswer {
    enum class Src { Loading, Ready, Err }

    enum class View { Loading, Results, Empty, AllFailed, PartialFailed }

    data class State(val ask: Int, val recovering: Boolean, val view: View)

    val start = State(ask = 0, recovering = false, view = View.Loading)

    fun classify(srcs: List<Src>, titles: Boolean, rec: Boolean): View {
        val anyLoading = srcs.any { it == Src.Loading }
        val anyErr = srcs.any { it == Src.Err }
        return when {
            titles -> if (rec && !anyLoading && anyErr) View.PartialFailed else View.Results
            srcs.isEmpty() -> View.Empty
            srcs.all { it == Src.Err } -> View.AllFailed
            anyLoading -> View.Loading
            rec && anyErr -> View.PartialFailed
            else -> View.Empty
        }
    }

    fun failed(v: View) = v == View.AllFailed || v == View.PartialFailed

    /** Whether offline reconnect should auto-retry (decided from [sources], so late/AI loading rows never block it) */
    fun watchesOnline(v: View) = v == View.AllFailed

    fun query(s: State) = State(ask = s.ask + 1, recovering = false, view = View.Loading)

    fun retry(s: State) = if (failed(s.view)) State(ask = s.ask + 1, recovering = true, view = View.Loading) else s

    fun reconnect(s: State) = retry(s)

    fun answer(s: State, n: Int, srcs: List<Src>, titles: Boolean): State =
        if (n == s.ask) s.copy(view = classify(srcs, titles, s.recovering)) else s

    /**
     * The sources an answer waits on, as [searchWaiting] has them: a late addon or AI Search still working doesn't
     * hold the answer back (the results show without it), so it isn't counted until it has answered or failed.
     */
    fun sources(rows: List<Row>): List<Src> =
        rows.filterNot { (it.late || veraAiRow(it)) && src(it) == Src.Loading }.map(::src)

    /** A Search row's state as a source's (None: not asked yet, so still working) */
    fun src(r: Row) = when (r.state) {
        Load.Ready -> Src.Ready
        Load.Err -> Src.Err
        Load.None, Load.Loading -> Src.Loading
    }

    /** The muted line under a recovered answer: "IMDb suggestions didn't load.", or how many sources didn't */
    fun missedLine(rows: List<Row>): String? {
        val missed = rows.filter { it.state == Load.Err }
        return when (missed.size) {
            0 -> null
            1 -> "${sourceName(missed[0])} didn't load."
            else -> "${missed.size} sources didn't load."
        }
    }

    private fun sourceName(r: Row) =
        if (r.key.startsWith(IMDB_KEY)) "IMDb suggestions" else r.addon.ifBlank { r.name }

    const val IMDB_KEY = "vera.imdb.suggest:"
}
