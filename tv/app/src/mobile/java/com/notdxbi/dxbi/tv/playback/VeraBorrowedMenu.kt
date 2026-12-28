package com.notdxbi.dxbi.tv.playback

/** A version of a language in the phone's Audio menu */
sealed interface AudioVersion {
    /** One the player has; [borrowed]: its sound comes from another copy */
    data class Track(val option: AudioTrackOption, val borrowed: Boolean) : AudioVersion
    /** One another copy says it has */
    data class Elsewhere(val language: BorrowLanguage) : AudioVersion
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
