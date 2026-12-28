package com.notdxbi.dxbi.tv.castlab

import com.notdxbi.dxbi.tv.R
import com.notdxbi.dxbi.tv.phone.StreamChoices
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.ui.cast.CastPage
import com.notdxbi.dxbi.tv.playback.CastAudio
import com.notdxbi.dxbi.tv.playback.CastChoice
import com.notdxbi.dxbi.tv.playback.CastFit
import com.notdxbi.dxbi.tv.playback.CastLanguages
import com.notdxbi.dxbi.tv.playback.CastNext
import com.notdxbi.dxbi.tv.playback.CastPending
import com.notdxbi.dxbi.tv.playback.CastSkip
import com.notdxbi.dxbi.tv.playback.CastAutoSync
import com.notdxbi.dxbi.tv.playback.CastSubtitle
import com.notdxbi.dxbi.tv.playback.CastTitle
import com.notdxbi.dxbi.tv.playback.CastTransition
import com.notdxbi.dxbi.tv.playback.CastUiState
import com.notdxbi.dxbi.tv.playback.CastUiState.Connection
import com.notdxbi.dxbi.tv.playback.CastUiState.Playback
import com.notdxbi.dxbi.tv.playback.SyncSays
import com.notdxbi.dxbi.tv.playback.SyncTiming
import com.notdxbi.dxbi.tv.playback.VeraQuality

/**
 * One thing the lab shows, named as its picture in the mockup (D:/vera-cast-design/mockup-v3). [open]: the cast screen is
 * up, else only the bar over the tabs. [wide] by [tall] is the screen it was drawn for, in dp.
 */
internal class LabFrame(
    val id: String, val state: CastUiState, val open: Boolean = true, val page: CastPage? = null, val pending: CastPending? = null,
    val streams: Boolean = false, val wide: Int = 412, val tall: Int = 915, val text: Float = 1f,
    val tv: LabTv = LabTv.READY,
    /** Play asks who picks the stream. What Vera knows by then. */
    val asks: StreamChoices? = null,
    /** The connection is lost a few seconds in, and comes back */
    val drops: Boolean = false,
)

/** Everything made up: no title, address or device of anybody's */
internal object LabFrames {
    private const val MIN = 60_000L
    const val LENGTH = 48 * MIN + 10_000L
    private const val INTRO_FROM = (LENGTH * .03).toLong()
    private const val INTRO_TO = (LENGTH * .075).toLong()
    /** The frozen clock's moment: every place is counted from it */
    const val NOW = 1_000_000L

    lateinit var pkg: String
    fun art(name: String) = "android.resource://$pkg/" + when (name) {
        "harbor" -> R.drawable.castlab_harbor
        "water" -> R.drawable.castlab_water
        "next" -> R.drawable.castlab_next
        "bright" -> R.drawable.castlab_bright
        else -> R.drawable.castlab_dark
    }

    private fun sub(id: String, name: String, language: String, detail: String) = CastSubtitle("lab:$id", name, language, detail = detail)
    private const val MAYBE = "may not match this video"
    val subtitles = listOf(
        sub("en1", "English", "eng", "OpenSubtitles · SRT"),
        sub("en2", "English (SDH)", "eng", "SubDL · ASS · Hearing impaired"),
        sub("en3", "English", "eng", "OpenSubtitles · SRT · $MAYBE"),
        sub("fr1", "French", "fre", "OpenSubtitles · SRT"),
        sub("fr2", "French", "fre", "SubDL · ASS · $MAYBE"),
        sub("es1", "Spanish (Latin America)", "spa", "OpenSubtitles · SRT · $MAYBE"),
        sub("es2", "Spanish", "spa", "SubDL · SRT · $MAYBE"),
        sub("de1", "German", "ger", "OpenSubtitles · SRT"),
        sub("de2", "German", "ger", "SubDL · ASS · $MAYBE"),
        sub("it1", "Italian", "ita", "OpenSubtitles · SRT · $MAYBE"),
        sub("pt1", "Portuguese (Brazil)", "pob", "OpenSubtitles · SRT"),
        sub("pt2", "Portuguese", "por", "SubDL · SRT · $MAYBE"),
        sub("nl1", "Dutch", "dut", "OpenSubtitles · SRT · $MAYBE"),
        sub("pl1", "Polish", "pol", "OpenSubtitles · SRT · $MAYBE"),
    )
    private const val STEREO = "Sound plays in stereo through your phone"
    private const val DIRECT = "Plays directly on TV"
    private val audio = listOf(
        CastAudio("a1", "English", "E-AC-3 5.1 · $STEREO", "eng", true),
        CastAudio("a2", "English (Audio description)", "AAC 2.0 · $STEREO", "eng", false),
        CastAudio("a3", "French", "E-AC-3 5.1 · $STEREO", "fre", false),
        CastAudio("a4", "Spanish", "AC-3 5.1 · $STEREO", "spa", false),
        CastAudio("a5", "Director commentary", "AAC 2.0 · $STEREO", "eng", false),
    )
    private val streams = listOf(
        VeraQuality("lab:s1", "4K HDR · WEB-DL · HEVC", "8.4 GB · E-AC-3 5.1", true, 2160, note = STEREO),
        VeraQuality("lab:s2", "4K · WEB-DL · H.264", "5.1 GB · AAC 2.0", false, 2160, note = DIRECT),
        VeraQuality("lab:s3", "1080p · Blu-ray · HEVC", "9.6 GB · TrueHD 7.1", false, 1080, note = STEREO),
        VeraQuality("lab:s4", "1080p · WEB-DL · H.264", "2.9 GB · AAC 2.0", false, 1080, note = DIRECT),
    )

    val playing get() = CastUiState(
        connection = Connection.CONNECTED, deviceName = "Living Room TV", playback = Playback.PLAYING,
        title = CastTitle("The Glass Harbor", "S1 E3 · Low Tide", art("harbor")),
        positionMs = 14 * MIN + 22_000, positionAtMs = NOW, durationMs = LENGTH,
        subtitles = subtitles, bestSubtitle = "lab:en1", languages = CastLanguages(listOf("en"), listOf("en")), choice = CastChoice("lab:en1", fit = CastFit("lab:en1", SyncTiming(shift = 1.5))), sync = CastAutoSync(true, SyncSays.FITS),
        speedSupported = true, volume = .68, skips = listOf(CastSkip("intro", INTRO_FROM, INTRO_TO)), creditsAtMs = (LENGTH * .92).toLong(),
        next = CastNext("High Water", "S1 E4", art("next"), "46 min · Ready to cast", "Maren traces the foghorn log to the northern breakwater before the ferry docks."),
        streams = streams, audio = audio,
    )

    private fun film() = playing.copy(
        title = CastTitle("The Endless Horizon", "", art("water")), positionMs = (74 * 60 + 22) * 1000L, durationMs = (184 * 60 + 10) * 1000L,
        skips = emptyList(), creditsAtMs = ((184 * 60 + 10) * 1000L * .92).toLong(), next = null,
    )

    private fun real(name: String) = if (name == "bright") playing.copy(
        title = CastTitle("Interstellar", "2014 · 2h 49m · Sci-Fi", art(name)), positionMs = (74 * 60 + 22) * 1000L, durationMs = (169 * 60 + 10) * 1000L,
        skips = emptyList(), creditsAtMs = ((169 * 60 + 10) * 1000L * .925).toLong(), next = null,
    ) else playing.copy(
        title = CastTitle("Spirited Away", "2001 · 2h 5m · Animation", art(name)), positionMs = (42 * 60 + 18) * 1000L, durationMs = 125 * 60_000L,
        skips = emptyList(), creditsAtMs = (125 * 60_000L * .925).toLong(), next = null,
    )

    /** What there is of a video Vera has no record of. [title]: the TV's own for it, if it has one. */
    private fun found(title: CastTitle?) = CastUiState(
        connection = Connection.CONNECTED, deviceName = "Living Room TV", playback = Playback.PLAYING, title = title,
        positionMs = 14 * MIN + 22_000, positionAtMs = NOW, durationMs = LENGTH, speedSupported = true, volume = .68, controlsOnly = true,
    )
    private fun failed(kind: CastTransition.Kind, why: String) = playing.copy(playback = Playback.PAUSED, transition = CastTransition(kind, CastTransition.Step.FAILED, why))

    private val connected get() = CastUiState(connection = Connection.CONNECTED, deviceName = "Living Room TV")
    val pending get() = CastPending(playing.title!!, "Living Room TV", subtitles, "lab:en1", languages = playing.languages)

    fun all(): List<LabFrame> = listOf(
        LabFrame("01", playing),
        LabFrame("02", playing.copy(positionMs = 102_000)),
        LabFrame("03a", playing, page = CastPage.SUBTITLES),
        LabFrame("03a2", playing.copy(choice = playing.choice.copy(offsetMs = -250), sync = CastAutoSync(true, SyncSays.HELD)), page = CastPage.STYLE),
        LabFrame("03a3", playing.copy(choice = CastChoice("lab:en1", offsetMs = 500), sync = CastAutoSync(false)), page = CastPage.STYLE),
        LabFrame("03a4", playing.copy(choice = CastChoice("lab:en1", fit = CastFit("lab:en2", SyncTiming(shift = 1.25))), sync = CastAutoSync(true, SyncSays.SWITCHED)), page = CastPage.STYLE),
        LabFrame("03a5", playing.copy(choice = CastChoice("lab:en1"), sync = CastAutoSync(true, SyncSays.COUNTED)), page = CastPage.STYLE),
        LabFrame("03b", playing, page = CastPage.MORE_SUBTITLES),
        LabFrame("03b2", playing.copy(choice = CastChoice()), page = CastPage.SUBTITLES),
        LabFrame("03c", playing, page = CastPage.AUDIO),
        LabFrame("03c2", playing.copy(changingAudio = true, audio = audio.map { it.copy(chosen = it.id == "a3") }), page = CastPage.AUDIO),
        LabFrame("03d", playing, page = CastPage.STREAMS),
        LabFrame("03e", playing, page = CastPage.MORE),
        LabFrame("03f", playing, page = CastPage.SPEED),
        LabFrame("03g", playing, page = CastPage.NEXT),
        LabFrame("03h", playing, page = CastPage.HEIGHT),
        LabFrame("03i", playing, page = CastPage.DEVICE),
        LabFrame("04a", playing.copy(playback = Playback.STARTING, positionMs = 0)),
        LabFrame("04a2", playing.copy(playback = Playback.STARTING, positionMs = 0, throughPhone = true)),
        LabFrame("04b", playing.copy(playback = Playback.PAUSED)),
        LabFrame("04c", playing.copy(connection = Connection.RECONNECTING)),
        LabFrame("04d", playing.copy(positionMs = LENGTH, transition = CastTransition(CastTransition.Kind.NEXT, CastTransition.Step.LOOKING))),
        LabFrame("04d2", playing.copy(positionMs = LENGTH, transition = CastTransition(CastTransition.Kind.NEXT, CastTransition.Step.STILL_LOOKING))),
        LabFrame("04e", playing.copy(playback = Playback.NOTHING, transition = CastTransition(CastTransition.Kind.STREAM, CastTransition.Step.FAILED))),
        LabFrame("04f", playing.copy(subtitlesFailed = true)),
        LabFrame("04e2", failed(CastTransition.Kind.NEXT, "Couldn't find a stream for the next episode").copy(positionMs = LENGTH)),
        LabFrame("04e3", failed(CastTransition.Kind.SPARE, "The TV couldn't play this stream, and no other one was found"), page = CastPage.STREAMS),
        LabFrame("04g", found(playing.title)),
        LabFrame("04g2", found(null)),
        LabFrame("04h", playing.copy(changingSubtitles = true)),
        LabFrame("04j", playing.copy(changingAudio = true, standsStill = true)),
        LabFrame("04i", playing.copy(checking = true)),
        LabFrame("05a", playing, open = false),
        LabFrame("05b", playing.copy(playback = Playback.PAUSED), open = false),
        LabFrame("05c", playing.copy(connection = Connection.RECONNECTING), open = false),
        LabFrame("05e", found(null), open = false),
        LabFrame("05d", playing, open = false, wide = 1280, tall = 800),
        LabFrame("06a", connected, open = false, streams = true),
        LabFrame("06b", connected, open = false, pending = pending),
        LabFrame("06c", connected, open = false, pending = pending.copy(best = null)),
        LabFrame("06d", connected, open = false, asks = choices),
        LabFrame("06e", connected, open = false, asks = choices.copy(settled = false, allIn = false)),
        LabFrame("06f", connected, open = false, asks = choices.copy(castPick = -1, castQualities = emptyList())),
        LabFrame("06g", connected, open = false, asks = choices, text = 2f),
        LabFrame("06h", connected, open = false, asks = choices, wide = 915, tall = 412),
        LabFrame("07", playing, text = 2f),
        LabFrame("07b", playing.copy(choice = playing.choice.copy(offsetMs = -250), sync = CastAutoSync(true, SyncSays.HELD)), page = CastPage.STYLE, text = 2f),
        LabFrame("07c", playing, page = CastPage.SUBTITLES, text = 2f),
        LabFrame("08", playing, wide = 360, tall = 640),
        LabFrame("09a", playing, wide = 915, tall = 412),
        LabFrame("09b", playing, wide = 1280, tall = 800),
        LabFrame("10", playing.copy(volume = .74)),
        LabFrame("11a", real("bright")),
        LabFrame("11b", real("bright"), page = CastPage.SUBTITLES),
        LabFrame("11c", real("bright"), open = false),
        LabFrame("11d", real("dark")),
        LabFrame("11e", real("dark"), page = CastPage.SUBTITLES),
        LabFrame("11f", real("dark"), open = false),
        LabFrame("12a", playing.copy(deviceName = "Upstairs Bedroom Samsung Neo QLED 85", title = CastTitle("The Assassination of the Lighthouse Keeper", "S1 E12 · The Long Winter Across the Sound", art("harbor")))),
        LabFrame("12b", film()),
        // the clock runs and everything answers: for the clip
        LabFrame("motion", playing.copy(positionMs = 60_000), open = false),
        LabFrame("motion-failed", failed(CastTransition.Kind.SPARE, "The TV couldn't play this stream, and no other one was found")),
        LabFrame("motion-drop", playing, page = CastPage.MORE, drops = true),
        LabFrame("motion-found", found(null), tv = LabTv.SLOW),
        LabFrame("motion-deaf", found(null), tv = LabTv.DEAF),
        LabFrame("motion-tablet", playing, open = false, wide = 1280, tall = 800),
        // the whole app, with this for its cast
        LabFrame("app", playing, open = false),
    )

    // ---- the streams before a cast ----

    private fun stream(i: Int, file: String, provider: String, site: String, res: Int, hdr: Boolean, source: String, codec: String, gb: Double, sound: String, torrent: Boolean = false, seeds: Int = -1) = StreamOption(
        index = i, play = "lab:$i", addon = provider, filename = file, label = "${res}p $source", torrent = torrent, provider = provider, site = site, codec = codec,
        instant = !torrent, pending = false, lesser = false, res = res, hdr = hdr, dv = false, size = gb * 1e9, seeds = seeds, source = source, langs = emptyList(),
        veraRank = 10.0 - i, sound = sound, castable = !torrent,
    )

    val choices = StreamChoices(
        justPlay = false, settled = true, videoId = "lab", pick = 3, sameAsLastTime = false, castPick = 0, castQualities = listOf(0, 2),
        items = listOf(
            stream(0, "The.Glass.Harbor.S01E03.2160p.WEB.DDP5.1.HEVC", "Torrentio", "Real-Debrid", 2160, true, "WEB-DL", "HEVC", 8.4, "dolby"),
            stream(1, "The.Glass.Harbor.S01E03.2160p.WEB.AAC2.0.H264", "MediaFusion", "Real-Debrid", 2160, false, "WEB-DL", "H.264", 5.1, "plain"),
            stream(2, "The.Glass.Harbor.S01E03.1080p.BluRay.TrueHD", "Torrentio", "Real-Debrid", 1080, false, "BluRay", "HEVC", 9.6, "dts"),
            stream(3, "The.Glass.Harbor.S01E03.1080p.WEBRip.DD5.1", "Torrentio", "P2P", 1080, false, "WEBRip", "", 2.8, "dolby", torrent = true, seeds = 42),
        ),
    )
}
