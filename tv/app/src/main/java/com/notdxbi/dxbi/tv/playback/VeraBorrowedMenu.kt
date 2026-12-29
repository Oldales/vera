package com.notdxbi.dxbi.tv.playback

/** A version of a language in the phone's Audio menu */
sealed interface AudioVersion {
    /** One the player has; [borrowed]: its sound comes from another copy */
    data class Track(val option: AudioTrackOption, val borrowed: Boolean) : AudioVersion
    /** One another copy says it has */
    data class Elsewhere(val language: BorrowLanguage) : AudioVersion
}

/** What the Audio menu says of other copies when it has no language of theirs to show (`note` in `LanguageMenuSpec.lean`).
 *  [found]: how many it shows, null when there was no list to look in. "" says nothing. */
object BorrowNote {
    const val LOOKING = "Looking for more languages…"
    const val NONE = "No other languages in the other copies"
    const val MISSED = "Couldn't look for other languages"

    fun of(possible: Boolean, looking: Boolean, found: Int?): String = when {
        !possible -> ""
        looking -> LOOKING
        found == null -> MISSED
        found == 0 -> NONE
        else -> ""
    }

    /** Whether opening the menu looks (again): copies can still have been coming in the last time */
    fun looks(looking: Boolean, found: Int?): Boolean = !looking && (found ?: 0) == 0
}

/** The phone's Audio menu: the video's own sound and what other copies have. [borrowed]: the id of the player's track that is
 *  another copy's */
fun VeraLanguageMenu.audio(own: List<AudioTrackOption>, borrowed: String, others: List<BorrowLanguage>, wanted: List<String>): List<MenuLanguage<AudioVersion>> =
    audio(own.map { AudioVersion.Track(it, borrowed = it.id == borrowed) } + others.map { AudioVersion.Elsewhere(it) }, wanted) { v ->
        when (v) {
            is AudioVersion.Track -> menuAudio(v.option).copy(elsewhere = v.borrowed)
            is AudioVersion.Elsewhere -> MenuAudio(
                v.language.code, null, kind = when (v.language.region) { "latin" -> country("419"); "brazil" -> country("BR"); else -> null }, elsewhere = true,
            )
        }
    }
