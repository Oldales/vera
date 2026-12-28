package com.notdxbi.dxbi.tv.phone

import org.json.JSONObject

/**
 * P0-A: what the page answered a Play with (phone.play, phone.veraSavedLink), read the same way on every path.
 * A refusal ("deny") stays distinct from a title that couldn't be checked ("unavailable") and from no answer at all,
 * and none of them ever plays the app's own copy of the link for a viewer without 18+ on
 * (vera/proofs/AdultSafetySpec.lean: nativeLink, savedOutcome, foundStored, reclassify). Pure: no Android, tested in
 * VeraPlayAnswerTest.
 */
/** phone.veraSavedLink's answer, with the class it found for the download's title online (null: not found) */
data class VeraSavedAnswer(val answer: VeraPlayAnswer, val found: VeraPlayAnswer.Stored?)

sealed interface VeraPlayAnswer {
    /** The link to play */
    data class Link(val link: String) : VeraPlayAnswer

    /** Not played: [unavailable] when the title couldn't be checked, else refused for this viewer */
    data class Denied(val unavailable: Boolean, val message: String) : VeraPlayAnswer

    /** No answer (the page wasn't up, timed out, or gave nothing to play) */
    data object Missing : VeraPlayAnswer

    /** What the page answered to the separate request to start a player link. */
    sealed interface Launch {
        data object Started : Launch
        data object NotStarted : Launch
        /** [unavailable]: the title couldn't be checked */
        data class Refused(val unavailable: Boolean, val message: String) : Launch
    }

    /** How a saved download was stored (phone.download's veraAdult); "legacy" when it was saved before P0-A */
    enum class Stored { ADULT, CLEAN, LEGACY }

    /** What to do with a saved download */
    sealed interface Saved {
        data class PlayOnline(val link: String) : Saved
        data object PlayOffline : Saved
        data class Block(val message: String) : Saved
        /** Saved before P0-A, 18+ off and the title can't be checked now: [VERIFY_MESSAGE] */
        data object Verify : Saved
    }

    companion object {
        const val DENIED_MESSAGE = "That isn't available on this profile."
        const val UNAVAILABLE_MESSAGE = "Couldn't check that title. Try again."
        const val VERIFY_MESSAGE = "Connect once to verify this download"

        /**
         * The page's answer: a string is a link; {veraDenied: "deny"|"unavailable", message} a refusal; {link, veraAdult}
         * (phone.veraSavedLink, with the download's class found online) a link too; else nothing
         */
        fun read(res: Any?, playerLinksOnly: Boolean = false): VeraPlayAnswer = when (res) {
            is String -> if (res.isEmpty() || (playerLinksOnly && !res.startsWith("#/player/"))) Missing else Link(res)
            is JSONObject -> when (res.optString("veraDenied")) {
                "deny" -> Denied(false, res.optString("message").ifEmpty { DENIED_MESSAGE })
                "unavailable" -> Denied(true, res.optString("message").ifEmpty { UNAVAILABLE_MESSAGE })
                else -> (res.opt("link") as? String)?.let { read(it, playerLinksOnly) } ?: Missing
            }
            else -> Missing
        }

        fun launch(res: Any?): Launch {
            if (res == true) return Launch.Started
            val refusal = read(res) as? Denied ?: return Launch.NotStarted
            return Launch.Refused(refusal.unavailable, refusal.message)
        }

        /** The page's word for a play it turned down: "deny", else the title couldn't be checked */
        fun refused(verdict: String): Launch.Refused =
            if (verdict == "deny") Launch.Refused(false, DENIED_MESSAGE) else Launch.Refused(true, UNAVAILABLE_MESSAGE)

        /**
         * A saved download whose page link was turned down as it started: the message that ends it, or null when the file
         * goes on by itself as [savedOutcome] says (the title couldn't be checked; a kids profile has no such way)
         */
        fun savedEnds(refusal: Launch.Refused, kids: Boolean): String? =
            refusal.message.takeIf { kids || !refusal.unavailable }

        /**
         * The class phone.veraSavedLink found online for a download's title (Lean foundStored): "clean" or "adult" from
         * a title it found; null for anything else, and always for an "unavailable" answer (the title wasn't found)
         */
        fun foundOf(res: Any?): Stored? {
            val o = res as? JSONObject ?: return null
            if (o.optString("veraDenied") == "unavailable") return null
            return when (o.opt("veraAdult")) {
                "clean" -> Stored.CLEAN
                "adult" -> Stored.ADULT
                else -> null
            }
        }

        /**
         * The class a download keeps after an online answer (Lean reclassify): a legacy download takes a found clean or
         * adult class; a stored clean download becomes adult when found adult online; an adult download stays adult;
         * nothing found (failed or unknown lookup) changes nothing
         */
        fun reclassify(stored: Stored, found: Stored?): Stored = when {
            stored == Stored.LEGACY && (found == Stored.CLEAN || found == Stored.ADULT) -> found
            stored == Stored.CLEAN && found == Stored.ADULT -> Stored.ADULT
            else -> stored
        }

        /** [stored] as the downloads keep it ("veraAdult"): null for legacy, which is never written */
        fun storedName(stored: Stored): String? = when (stored) {
            Stored.CLEAN -> "clean"
            Stored.ADULT -> "adult"
            Stored.LEGACY -> null
        }

        /**
         * A download's stream as the app hands it on: what phone.download saved, with the class found online since
         * ([reclassified], kept apart by Downloads.kt) applied by the same rule as [reclassify]
         */
        fun withReclassified(stream: JSONObject, reclassified: String?): JSONObject {
            val stored = storedOf(stream)
            val next = reclassify(stored, storedOf(JSONObject().put("veraAdult", reclassified)).takeIf { it != Stored.LEGACY })
            return if (next == stored) stream else stream.put("veraAdult", storedName(next))
        }

        /**
         * The link phone.play hands to the player (Lean nativeLink): the page's own link; never anything on a refusal
         * or a title that couldn't be checked; on no answer, the option's link only for a viewer with 18+ on now.
         */
        fun nativeLink(adultOn: Boolean, optionPlay: String, answer: VeraPlayAnswer): String? = when (answer) {
            is Link -> answer.link
            is Denied -> null
            Missing -> if (adultOn) optionPlay.ifEmpty { null } else null
        }

        /** The message for a Play that gave no link (nativeLink null) */
        fun messageOf(answer: VeraPlayAnswer): String = (answer as? Denied)?.message ?: UNAVAILABLE_MESSAGE

        fun showSaved(optedIn: Boolean, stream: JSONObject): Boolean = optedIn || storedOf(stream) != Stored.ADULT

        /** A download's stored class: only what phone.download wrote counts; anything else was saved before P0-A */
        fun storedOf(stream: JSONObject?): Stored = when (stream?.optString("veraAdult")) {
            "adult" -> Stored.ADULT
            "clean" -> Stored.CLEAN
            else -> Stored.LEGACY
        }

        /**
         * A saved download (Lean savedOutcome): the page's link when it allowed it; nothing when it refused; and when the
         * title couldn't be checked or the page didn't answer, the file on its own only when it was stored clean, or with
         * 18+ on now. A download saved before P0-A asks to connect once instead.
         */
        fun savedOutcome(adultOn: Boolean, stored: Stored, answer: VeraPlayAnswer): Saved = when {
            answer is Link && stored == Stored.ADULT && !adultOn -> Saved.Block(DENIED_MESSAGE)
            answer is Link -> Saved.PlayOnline(answer.link)
            answer is Denied && !answer.unavailable -> Saved.Block(answer.message)
            else -> when (stored) {
                Stored.CLEAN -> Saved.PlayOffline
                Stored.ADULT -> if (adultOn) Saved.PlayOffline else Saved.Block(DENIED_MESSAGE)
                Stored.LEGACY -> if (adultOn) Saved.PlayOffline else Saved.Verify
            }
        }

        /** 18+ on now for [viewerId]: its rules are known and say so, and it is no kids profile (else off) */
        fun adultOn(viewerId: String?, rulesViewerId: String?, rulesAdult: Boolean?, kidsAge: Int?, kids: Boolean?): Boolean =
            !viewerId.isNullOrEmpty() && viewerId == rulesViewerId && rulesAdult == true && (kidsAge ?: 0) <= 0 && kids != true
    }
}
