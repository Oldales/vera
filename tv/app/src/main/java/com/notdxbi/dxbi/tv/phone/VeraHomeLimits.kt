package com.notdxbi.dxbi.tv.phone

import com.notdxbi.dxbi.tv.phone.net.RulesSnapshot

/**
 * Whose Home rows (For you, New for you, moods) are in place, and what that profile was allowed when they were made:
 * kids or not, 18+ on or not. Rows made under other limits, on screen or saved from last time, are dropped as soon as
 * the profile's own are known. The rule is proved in vera/proofs/HomeQuietSpec.lean ("Rows made under other limits").
 */
internal class VeraHomeLimits {
    private var of: Pair<String, String>? = null

    /** The limits [who]'s rows are made under now; null while they aren't known */
    fun now(who: String): String? = synchronized(this) { of?.takeIf { it.first == who }?.second }

    /** An answer asked for under [asked] may still be shown to [who]: one from before they were known may not */
    fun holds(who: String, asked: String?): Boolean = now(who) == asked

    class Answer<T>(val value: T)

    /** One round of asking for [who]'s rows. It ends when known limits change: the rows are asked for anew then. */
    inner class Asking(private val who: String) {
        private var under = now(who)

        /** What [call] says under the limits known now; asked again when they became known meanwhile. Null: over. */
        suspend fun <T> ask(call: suspend () -> T): Answer<T>? {
            while (true) {
                if (under == null) under = now(who)
                val answer = call()
                if (holds(who, under)) return Answer(answer)
                if (under != null) return null
            }
        }
    }

    /** [who]'s rows saved under [limits] may be shown: nothing else is known yet, or it says the same */
    fun take(who: String, limits: String): Boolean = synchronized(this) {
        if (of == null) of = who to limits
        return of == who to limits
    }

    /** [who]'s limits are [limits]. True when the rows in place were made under others: they go */
    fun seen(who: String, limits: String): Boolean = synchronized(this) {
        val was = of
        of = who to limits
        return was != null && was.first == who && was.second != limits
    }

    fun clear(): Unit = synchronized(this) { of = null }

    companion object {
        const val KIDS = "kids"

        fun of(kids: Boolean, rules: RulesSnapshot?): String? = when {
            kids || (rules?.kidsAge ?: 0) > 0 -> KIDS
            rules == null -> null
            rules.adultContent -> "18+"
            else -> "grown"
        }
    }
}
