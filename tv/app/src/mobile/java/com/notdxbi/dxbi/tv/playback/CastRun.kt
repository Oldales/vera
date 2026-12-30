package com.notdxbi.dxbi.tv.playback

/**
 * One playback on the TV, from its first load until it's over: it sends the loads, hears what the TV says about them and
 * does what the viewer asks. What the TV's words mean is in [CastLoad] (`CastLoadSpec.lean`), what stays the same over all
 * loads in [CastSessionState], and the rules around them in `CastSessionSpec.lean`. No Android and no Cast SDK in here, so
 * the tests can play the TV. Main thread only.
 */
class CastRun(
    val playbackId: String,
    /** The video's own link, and its kind */
    private val url: String,
    private val contentType: String?,
    start: CastSessionState,
    private val source: CastSubtitleSource,
    /** What the TV is told so that subtitles look like that */
    private val styled: (CastSubtitleLook) -> CastSubtitleStyle,
    private val numbers: CastLoadNumbers,
    /** The load number the phone's player had, when the video comes from there */
    private val playerNumber: Int,
    private var tv: CastTv,
    private val host: Host,
    /** The TV never gets the video's own link: it may not be able to show its picture (`barredLinkIsNeverSent`) */
    private val onlyThroughPhone: Boolean = false,
) {
    /** The app around the cast */
    interface Host {
        /** Milliseconds, on a clock that only goes on */
        val nowMs: Long
        /** Does [what] in [ms]; the answer calls it off */
        fun later(ms: Long, what: () -> Unit): () -> Unit
        fun show(state: CastSessionState)
        /** The page keeps the place. [creditsAtSec]: where the credits begin, 0 when that isn't known. */
        fun progress(placeMs: Long, durationMs: Long, paused: Boolean, seek: Boolean, creditsAtSec: Double)
        fun say(message: String)
        /** For the problem log */
        fun failed(code: Int, error: String?, placeMs: Long, durationMs: Long)
        /**
         * The TV can't play the video from its own link, or not with this [sound] of it (a [CastAudio.id]): looks into the file,
         * and tells whether the phone can send it instead, whatever its sound is. [found] may come late, or never once [gone] was
         * called. One look at a time: the next one ends the one before.
         */
        fun tryThroughPhone(sound: String?, found: (CastThrough?) -> Unit)
        fun openControls()
        fun closeControls()
        /** What there is to go on with, should Vera be closed now. It comes before the load is sent, and again when it changed. */
        fun keep(kept: CastKept)
        /** Told once, unless another playback took this one's place. [played]: the TV was seen playing it. */
        fun over(end: End)
        /** Told once, before [over], and also when another playback took its place: nothing around it is needed any more */
        fun gone()
    }

    data class End(val placeMs: Long, val durationMs: Long, val ended: Boolean, val error: String?, val played: Boolean, val logCode: Int?,
        val creditsAtSec: Double = 0.0)

    /** A load on the TV, or on its way there */
    /** Something the TV is told to use, and [has] as far as it said. [asked]: its answer isn't there yet, or got lost (`nothingToAskIsRight`). */
    private class Setting<T>(var has: T) {
        var asked = false
        var no = 0
    }

    private class Sent(
        val load: CastLoad,
        val tag: CastLoad.Tag,
        val through: CastThrough?,
        /** What the TV has, and which of it shows */
        var tracks: List<CastTrack>,
        var choice: CastChoice,
        speed: Double,
        look: CastSubtitleLook,
        /** Google's screen opens for it. Never for a change of subtitles: nobody asked for a screen then. */
        val controls: Boolean,
        /** How far down its tracks are. ([choice] can say otherwise while they're off.) */
        val line: Int?,
        /** It's there for another sound */
        val forSound: Boolean,
        /** Vera was closed since: the TV has its subtitles from a server that is gone */
        val pickedUp: Boolean = false,
    ) {
        val speed = Setting(speed)
        val look = Setting(look)
        val askedBefore = through?.asked ?: 0
        /** What it was sent for. ([choice] goes on from there with each switch.) */
        val sentFor = choice
        /** Counts its switches: an answer to one before the last says nothing */
        var switches = 0
        /** The subtitles ([CastTrack.file]) the TV asked this phone for, also ones that are off: it can have them before they're chosen */
        val fetched = HashSet<Long>()
        /** And the ones this phone couldn't get then: the TV won't ask for them again by itself */
        val failed = HashSet<Long>()
        var moving = CastMoving()
        /** It was seen playing, and what that ends has been ended */
        var works = false
        // Google's screen closes itself when the video before this one ends, so it opens once the device has this one
        var controlsWait = controls
    }

    var state = start
        private set
    private var over = false
    private lateinit var sent: Sent
    /** What the last load that worked showed, and how that was made */
    private class Shown(val choice: CastChoice, val tracks: List<CastTrack>, val line: Int?)
    private var worked: Shown? = null
    private val relays = CastRelays<CastThrough> { it.stop() }
    private val urls = HashSet<String>()
    private val watchdog = CastSubtitleWatchdog { subtitlesFailed("Subtitles couldn't load on this TV") }
    /** When the TV was last heard, or worked out to be somewhere */
    private var heardMs = start.placeAtMs

    private enum class Wait { UNASKED, UNANSWERED, CALLED_OFF, LOOK, CHANGE, SUBTITLES, RECONNECT, ASK_AGAIN }
    private val waits = HashMap<Wait, () -> Unit>()
    /** What to do once the connection is back */
    private var onceBack: (() -> Unit)? = null
    private var seekNo = 0
    private var playNo = 0

    private val ear = object : CastTv.Ear {
        override fun status() {
            if (over) return
            heardMs = host.nowMs
            if (state.checking) return heardAgain()
            hearStatus()
            openWaitingControls()
        }

        override fun tick() {
            if (over || state.reconnecting || state.checking) return
            // (Android stopped Vera meanwhile: where the video is by now is a guess)
            if (host.nowMs - heardMs > AWAY_MS) return lookAgain()
            heardMs = host.nowMs
            hearStatus()
            // (until the device answers, this is still where the video before got to)
            if (!over && listens) report()
        }
    }

    /** The TV has the newest load and does what it's asked. (Not after one that failed, while the file is looked into.) */
    private val listens get() = sent.load.answered && !sent.load.over

    /** Sends it for the first time, from its own link or through the phone. [own]: whether the phone can still try it after that. */
    fun start(through: CastThrough?, own: CastLoad.Own = CastLoad.Own.KNOWN) {
        heardMs = host.nowMs
        tv.listen(ear)
        val tracks = tracksFor(state.choice, through)
        val on = tracks.any { it.active }
        if (!on && state.choice.subtitle != null) {
            host.say(CANT_SHOW)
            state = state.copy(choice = state.choice.copy(subtitle = null))
        }
        send(CastLoad(on, converted = through != null, own), through, tracks, state.choice, change = false, controls = true)
    }

    /**
     * Goes on with a cast from before Vera was closed, which the TV has in its load [tvs]. The relay and the subtitle server
     * closed with Vera: a video that came through the phone is sent once more, and other subtitles take a reload.
     */
    fun pickUp(kept: CastKept, tvs: Int) {
        heardMs = host.nowMs
        tv.listen(ear)
        val back = kept.back.takeIf { tvs == kept.load }
        // (the newest never got there: what the TV has is the one before it)
        val now = if (tvs == kept.load) kept.newest else kept.back ?: CastKept.Sent(CastLoad.Working(subtitles = false, converted = false), CastChoice(), null)
        relays.sent(null)
        verasLeft = kept.reloads
        val s = Sent(
            CastLoad.pickedUp(now.how, kept.played, back?.how), CastLoad.Tag(playbackId, tvs), through = null,
            tracks = now.track?.let { listOf(CastTrack(it, "", "", null, active = true)) }.orEmpty(), now.choice, state.speed, state.look,
            controls = false, line = now.choice.linePercent, forSound = false, pickedUp = true,
        )
        if (back == null) s.moving = CastMoving(seen = kept.played)
        else worked = Shown(back.choice, tracksFor(back.choice, null), back.choice.linePercent)
        sent = s
        state = state.sent(change = false, throughPhone = now.how.converted).answered().copy(playing = tv.told?.says != CastTv.Says.PAUSED)
        if (now.how.converted) wantedSound = kept.sound
        showSound()
        hearStatus()
        if (isNewest(s)) catchUp(s)
    }

    private fun keep() {
        fun sentAs(how: CastLoad.Working, choice: CastChoice, tracks: List<CastTrack>) = CastKept.Sent(how, choice, tracks.firstOrNull { it.active }?.id)
        val load = sent.load
        host.keep(
            CastKept(
                playbackId, url, contentType, sent.tag.load, sentAs(CastLoad.Working(load.subtitles, load.converted, load.own), sent.choice, sent.tracks),
                load.played, sent.through?.sound, state.look, state.picked, holds, if (verasRefused) 0 else verasLeft,
                load.back?.let { sentAs(it, worked!!.choice, worked!!.tracks) },
            ),
        )
    }

    /** What a load lists for [choice] when the video comes [through] the phone, or from its own link. Nothing when the TV can't show it. */
    private fun tracksFor(choice: CastChoice, through: CastThrough?): List<CastTrack> {
        source.directLink = through == null
        val tracks = source.tracks(CastMade(choice.file, choice.timing, choice.linePercent, othersLaterMs = if (syncs) 0 else choice.offsetMs))
        return if (choice.subtitle == null || tracks.any { it.active }) tracks else emptyList()
    }

    private fun send(
        load: CastLoad, through: CastThrough?, tracks: List<CastTrack>, choice: CastChoice, change: Boolean, controls: Boolean,
        line: Int? = choice.linePercent, forSound: Boolean = false,
    ) {
        callOffAll()
        val tag = numbers.next(playbackId, playerNumber, tv.told?.tag?.takeIf { it.playback == playbackId }?.load ?: 0)
        relays.sent(through)
        val s = Sent(load, tag, through, tracks, choice, state.speed, state.look, controls, line, forSound)
        sent = s
        state = state.sent(change, throughPhone = through != null, sound = forSound)
        showSound()
        val from = through?.url ?: url
        urls += from
        keep()
        tv.load(
            CastTv.Load(tag, from, contentType, through != null, state.title, tracks, state.placeMs, state.playing, state.speed, styled(state.look)),
        ) { if (isNewest(s)) answered(s, it) }
        watchdog.onLoad(source.fromPhone && load.subtitles)
        waitForThePhone(s)
        after(Wait.UNANSWERED, UNANSWERED_MS) { hear(s, CastLoad.Event.UNANSWERED) }
        host.show(state)
    }

    private fun waitForThePhone(s: Sent) {
        val through = s.through ?: return
        after(Wait.UNASKED, UNASKED_MS) { if (through.asked == s.askedBefore) hear(s, CastLoad.Event.UNASKED) }
    }

    /** The TV gets its subtitles from the addons, which leaves only those it can show as they are */
    val linksOnly get() = !source.fromPhone

    private fun isNewest(s: Sent) = !over && s === sent

    /** What fails now fails with the connection, not because the TV can't: [catchUp] asks for it again */
    private val gone get() = state.reconnecting || !tv.connected

    // --- what the TV says -----------------------------------------------------------------------

    private fun answered(s: Sent, answer: CastTv.Answer) {
        when {
            answer == CastTv.Answer.YES -> accepted(s)
            // (its answer is lost, which isn't the device's refusal: [resumed] finds out what became of it)
            gone -> Unit
            answer == CastTv.Answer.NO -> hear(s, CastLoad.Event.REFUSED)
            // (the SDK can say so a moment before it says that the connection dropped)
            else -> after(Wait.CALLED_OFF, CALLED_OFF_MS) { hear(s, CastLoad.Event.CALLED_OFF) }
        }
    }

    private fun accepted(s: Sent) {
        hear(s, CastLoad.Event.ACCEPTED)
        state = state.answered()
        // (the status that carried this answer came before it, when it could still have been the last video's)
        hearStatus()
        openWaitingControls()
        if (isNewest(s)) catchUp(s)
    }

    private fun openWaitingControls() {
        if (over || !sent.controlsWait || !sent.load.begun) return
        sent.controlsWait = false
        host.openControls()
    }

    /** What the viewer asked for while the load was on its way */
    private fun catchUp(s: Sent) {
        if (state.seekAsked) seekNow()
        if (state.playAsked) playNow()
        if (s.speed.asked || state.speed != s.speed.has) speedNow()
        if (s.look.asked || state.look != s.look.has) lookNow()
        applyChoice()
        applySound()
        if (!over) host.show(state)
    }

    private fun hearStatus() {
        // (while it reconnects, the last thing the TV said is from before)
        if (state.reconnecting) return
        val s = sent
        val told = tv.told
        val about = when {
            told?.tag != null -> CastLoad.About.Vera(told.tag)
            // (a video this cast sent, without its label, is no other app's: which load it is can't be told)
            told?.url == null || told.url in urls -> CastLoad.About.Nothing
            else -> CastLoad.About.OtherApp
        }
        val mine = told != null && told.tag == s.tag
        val idle = told == null || told.says == CastTv.Says.IDLE
        if (mine && !idle) {
            s.moving = s.moving.look(CastMoving.Look(told!!.placeMs, host.nowMs, told.says == CastTv.Says.PLAYING, told.speed.coerceAtLeast(1.0)))
            val seen = s.moving.seen
            // (before it's seen playing, the place the SDK works out has gone on without a picture)
            state = state.told(told.says, if (seen) tv.placeMs else told.placeMs, tv.durationMs, told.speedSupported, seen, host.nowMs)
        }
        take(s, s.load.hear(s.tag, about, if (idle) CastLoad.Status.Idle(told?.why) else CastLoad.Status.Active(s.moving.seen)))
        if (!isNewest(s)) return
        // (a TV says nothing by itself while a video plays on, so it's asked until it's seen playing)
        if (mine && told?.says == CastTv.Says.PLAYING && !s.moving.seen && Wait.LOOK !in waits) {
            after(Wait.LOOK, LOOK_MS) { tv.ask { if (isNewest(s)) hearStatus() } }
        }
        watchSubtitles()
        host.show(state)
    }

    // --- subtitles that don't get to the TV: it says nothing about that itself --------------------

    private fun watchSubtitles() {
        val now = host.nowMs
        val plays = state.seen && state.says == CastTv.Says.PLAYING
        watchdog.onPlaybackState(plays, now)
        val left = watchdog.remainingMs(now) ?: return
        if (plays && Wait.SUBTITLES !in waits) after(Wait.SUBTITLES, left) { if (!watchdog.tick(host.nowMs)) watchSubtitles() }
    }

    private fun isOn(file: Long) = sent.tracks.any { it.active && it.file == file }

    /** The TV asked this phone for a subtitle: a [CastTrack.file] */
    fun subtitleAsked(file: Long) {
        if (over) return
        sent.fetched += file
        sent.failed -= file
        if (!isOn(file)) return
        watchdog.onSubtitleRequested()
        if (state.subtitlesFailed) { state = state.copy(subtitlesFailed = false); host.show(state) }
    }

    /** And this phone couldn't get it. [unreadable]: it could, and found nothing in it to show. */
    fun subtitleFailed(file: Long, unreadable: Boolean = false) {
        if (over) return
        sent.failed += file
        if (isOn(file)) subtitlesFailed(if (unreadable) "This subtitle file can't be read. Pick another one." else "Subtitles couldn't load")
    }

    private fun subtitlesFailed(message: String) {
        if (state.subtitlesFailed) return
        state = state.copy(subtitlesFailed = true)
        host.say(message)
        host.show(state)
    }

    private fun hear(s: Sent, event: CastLoad.Event) {
        if (!isNewest(s)) return
        take(s, s.load.on(event), refused = event in listOf(CastLoad.Event.REFUSED, CastLoad.Event.UNANSWERED, CastLoad.Event.LOST))
    }

    private fun take(s: Sent, asked: CastLoad.Step, refused: Boolean = false) {
        when (val step = if (onlyThroughPhone) s.load.withoutLink(asked, relay = relays.before != null) else asked) {
            CastLoad.Step.NONE -> if (!s.works && s.load.answered && s.load.played && s.load.back == null && s.moving.seen) {
                s.works = true
                relays.playing()
                keep()
                // (a change made before there was anything to go back to)
                applyChoice()
                applySound()
            }
            CastLoad.Step.DIRECT -> {
                // (its sound may be gone from here on)
                host.failed(THROUGH_PHONE_FAILED, s.through?.failed, state.placeMs, state.durationMs)
                host.say("The TV couldn't play this through your phone. Trying it as it is…")
                again(s, step, null, tracksFor(s.choice, null), s.choice)
            }
            CastLoad.Step.THROUGH_PHONE -> {
                host.say("The TV couldn't play this as it is. Trying it through your phone…")
                state = state.sent(change = false, throughPhone = true)
                host.show(state)
                host.tryThroughPhone(null) { throughPhone(s, step, it, refused) }
            }
            CastLoad.Step.WITHOUT_SUBTITLES -> {
                host.say("The TV couldn't start this with subtitles. Trying without them…")
                state = state.copy(choice = state.choice.copy(subtitle = null))
                again(s, step, null, emptyList(), state.choice)
            }
            CastLoad.Step.GO_BACK -> {
                host.say(if (s.forSound) CANT_SOUND else "The TV couldn't change the subtitles")
                val back = checkNotNull(worked) { "a reload without a load that worked" }
                val now = state.choice
                val refused = s.sentFor
                if (now.subtitle == refused.subtitle && refused.fit != back.choice.fit) verasRefused = true
                state = state.copy(choice = when {
                    now == refused -> back.choice
                    // (what the viewer did meanwhile stays, and comes after it: `viewersOwnStays`, `refusedFitIsntAskedAgain`)
                    now.subtitle == refused.subtitle && now.fit == refused.fit -> now.copy(fit = back.choice.fit.takeIf { back.choice.subtitle == now.subtitle })
                    else -> now
                })
                send(s.load.again(step, relay = relays.before != null)!!, relays.before, back.tracks, back.choice, change = true, controls = false, back.line, s.forSound)
            }
            // (what the viewer chose meanwhile stays in [state], and comes after it)
            CastLoad.Step.SAME_AGAIN ->
                send(s.load.again(step)!!, s.through, s.tracks, s.choice, change = s.load.back != null, controls = s.controlsWait, s.line, s.forSound)
            CastLoad.Step.ENDED -> finish(ended = true)
            CastLoad.Step.STOPPED -> finish(ended = false)
            CastLoad.Step.FAILED -> {
                val code = if (refused) REFUSED else COULDNT_PLAY
                host.failed(code, null, state.placeMs, state.durationMs)
                finish(ended = false, error = "the cast device couldn't play it (it may not support this file's format)", logCode = code)
            }
        }
    }

    /** The phone looked into the file of [s], which failed. What the viewer chose meanwhile goes along. */
    private fun throughPhone(s: Sent, step: CastLoad.Step, through: CastThrough?, refused: Boolean) {
        if (!isNewest(s)) { through?.stop(); return }
        if (state.reconnecting) {
            through?.let(relays::found)
            onceBack = { throughPhone(s, step, through, refused) }
            return
        }
        val tracks = tracksFor(state.choice, through)
        s.load.switched(tracks.any { it.active })
        if (through != null) again(s, step, through, tracks, state.choice)
        else take(s, s.load.otherwise(), refused)
    }

    /** The same video once more, from where it got to */
    private fun again(s: Sent, step: CastLoad.Step, through: CastThrough?, tracks: List<CastTrack>, choice: CastChoice) {
        if (s.controls) host.closeControls()
        send(s.load.again(step)!!, through, tracks, choice, change = false, controls = s.controls)
    }

    // --- what the viewer asks -------------------------------------------------------------------
    // (nothing while it reconnects, but for the subtitles: those wait for the TV)

    fun setPlaying(on: Boolean) {
        if (over || state.reconnecting) return
        state = state.playAsked(on)
        if (listens) playNow()
        host.show(state)
    }

    private fun playNow() {
        val no = ++playNo
        tv.setPlaying(state.playing) { done ->
            if (over || no != playNo || !done && gone) return@setPlaying
            state = state.copy(playAsked = false)
            hearStatus()
        }
    }

    fun seek(placeMs: Long) {
        if (over || state.reconnecting) return
        val place = placeMs.coerceAtLeast(0).let { if (state.durationMs > 0) it.coerceAtMost(state.durationMs) else it }
        state = state.seekAsked(place, host.nowMs)
        sent.moving = sent.moving.jump()
        if (listens) seekNow()
        report(seek = true)
        host.show(state)
    }

    private fun seekNow() {
        val no = ++seekNo
        tv.seek(state.placeMs) { done ->
            if (over || no != seekNo || !done && gone) return@seek
            state = state.copy(seekAsked = false)
            hearStatus()
        }
    }

    /** False: nothing was asked of the TV, so there is nothing to remember either */
    fun setSpeed(speed: Double): Boolean {
        if (over || state.reconnecting || state.party) return false
        askSpeed(speed)
        return true
    }

    /**
     * The watch party began or ended (told again whenever its people change), or has another host. [speed]: what the video plays
     * at from now on.
     */
    fun party(on: Boolean, guest: Boolean, speed: Double) {
        if (over || on == state.party && guest == state.guest) return
        state = state.copy(party = on, guest = guest)
        askSpeed(speed)
    }

    private fun askSpeed(speed: Double) {
        val before = state.speed
        state = state.copy(speed = speed)
        if (listens && speed != before && !state.reconnecting) speedNow()
        host.show(state)
    }

    private fun speedNow() {
        val s = sent
        val asked = state.speed
        tv.setSpeed(asked, set(s, s.speed, asked) {
            state = state.copy(speed = s.speed.has)
            host.say("The TV couldn't change the speed")
        })
    }

    /** The answer for [what], which is asked to be [asked] now. An answer lost with the connection isn't one: [catchUp] asks again. */
    private fun <T> set(s: Sent, what: Setting<T>, asked: T, refused: () -> Unit): (Boolean) -> Unit {
        val no = ++what.no
        what.asked = true
        return { done ->
            if (done) what.has = asked
            if (!over && isNewest(s) && no == what.no && (done || !gone)) {
                what.asked = false
                if (!done) { refused(); host.show(state) }
            }
        }
    }

    /** [url]: one of [CastSessionState.subtitles]; null: off */
    fun chooseSubtitle(url: String?) {
        if (over) return
        // (while they sync themselves, what was found and set for the one before says nothing about this one)
        val choice = state.choice.copy(subtitle = url, offsetMs = if (syncs) 0 else state.choice.offsetMs, fit = null)
        state = state.copy(choice = choice, picked = url != null, subtitlesFailed = state.subtitlesFailed && url == state.choice.subtitle)
        verasLeft = VERAS_RELOADS
        verasRefused = false
        applyChoice()
        if (!over) host.show(state)
    }

    /** Later ([byMs] above 0) or earlier. At once where the TV has a copy for it, else [CHANGE_MS] after the last tap. */
    fun shiftSubtitles(byMs: Long) = move(state.choice.copy(offsetMs = state.choice.offsetMs + byMs))

    /** As Vera found them, or as the file has them */
    fun resetTiming() = move(state.choice.copy(offsetMs = 0))

    private fun move(choice: CastChoice) {
        if (over) return
        state = state.copy(choice = choice)
        if (copyFor(sent, choice) != null) applyChoice() else applyChoiceSoon()
        if (!over) host.show(state)
    }

    // --- subtitles that sync themselves (CastSync.kt) ---------------------------------------------

    private val syncs get() = state.sync?.on == true
    /** The timing is the viewer's until Reset */
    private val holds get() = syncs && state.sync?.says == SyncSays.HELD
    private var verasLeft = VERAS_RELOADS
    /** The TV refused a change of Vera's: it makes no more of them for this subtitle */
    private var verasRefused = false

    /** [sync]: how it goes. Turned on it starts from the file as it is, and so it is again once it's off. */
    fun sync(sync: CastAutoSync) {
        if (over || sync == state.sync) return
        val turned = sync.on != state.sync?.on
        val held = holds
        state = state.copy(sync = sync)
        if (held != holds && ::sent.isInitialized) keep()
        if (turned) move(state.choice.copy(fit = null, offsetMs = if (sync.on) 0 else state.choice.offsetMs))
        else host.show(state)
    }

    /** Whether the TV shows subtitles where Vera found they belong. [REFUSED]: it won't. */
    enum class Fits { SHOWS, WAITS, REFUSED }

    /**
     * Where Vera found that the subtitle [asked] belongs: the TV is switched to the copy for it. Without one it takes a reload,
     * which nobody asked for, so only when it's [certain], and [VERAS_RELOADS] times for one subtitle (`fewReloads`).
     */
    fun fit(asked: String, fit: CastFit, certain: Boolean): Fits {
        if (over || !syncs || state.choice.subtitle != asked) return Fits.WAITS
        val same = state.choice.fit == fit || state.choice.fit == null && fit == CastFit(asked, SyncTiming.OWN)
        if (same) return if (state.choice == sent.choice) Fits.SHOWS else Fits.WAITS
        if (verasRefused) return Fits.REFUSED
        if (!sent.works || !listens || state.reconnecting || state.checking || Wait.CHANGE in waits || state.choice != sent.choice) return Fits.WAITS
        val want = state.choice.copy(fit = fit)
        if (copyFor(sent, want) == null) {
            if (verasLeft == 0) return Fits.REFUSED
            if (!certain) return Fits.WAITS
            verasLeft--
        }
        state = state.copy(choice = want)
        applyChoice()
        if (!over) host.show(state)
        return if (state.choice == want) Fits.SHOWS else Fits.WAITS
    }

    /** The chosen subtitle once more, after it didn't get to the TV */
    fun retrySubtitles() {
        if (over || sent.load.over || state.reconnecting || state.checking || state.choice.subtitle == null) return
        source.forget(state.choice.file!!)
        val tracks = tracksFor(state.choice, relays.newest)
        if (tracks.isNotEmpty()) reloadTracks(sent, state.choice, tracks)
        if (!over) host.show(state)
    }

    /** How they look changes at once; how far down they are ([linePercent]) is in the file, so that takes a reload. False: neither was asked. */
    fun setSubtitleStyle(look: CastSubtitleLook, linePercent: Int?): Boolean {
        if (over || state.reconnecting) return false
        val before = state.look
        state = state.copy(look = look)
        if (look != before && listens) lookNow()
        if (linePercent != state.choice.linePercent) {
            state = state.copy(choice = state.choice.copy(linePercent = linePercent))
            applyChoiceSoon()
        }
        host.show(state)
        return true
    }

    private fun lookNow() {
        val s = sent
        val asked = state.look
        tv.setStyle(styled(asked), set(s, s.look, asked) {
            state = state.copy(look = s.look.has)
            host.say("The TV couldn't change how subtitles look")
        })
    }

    private fun applyChoiceSoon() = after(Wait.CHANGE, CHANGE_MS) { applyChoice() }

    /** The track the TV has for this choice, near enough where its lines should be. Null: none, or its server is gone. */
    private fun copyFor(s: Sent, want: CastChoice): CastTrack? {
        if (s.pickedUp || want.linePercent != s.line) return null
        return CastCopies.find(s.tracks, want.file ?: return null, want.timing, if (want.offsetMs != 0L) CastCopies.EXACT_MS else CastCopies.NEAR_MS)
            ?.takeIf { it.file !in s.failed }
    }

    /**
     * Gives the TV the subtitles chosen last. Off, and a track it has as it should be, is switched at once
     * (`reloadOnlyForWhatIsntThere`). Anything else takes a reload, also a track this phone couldn't get when the TV asked:
     * it's got again then. A reload has to have a load that worked to go back to. Until there is one, or while the TV isn't there to answer, the choice stays in [state] and this is called again.
     */
    private fun applyChoice() {
        waits.remove(Wait.CHANGE)?.invoke()
        val s = sent
        val want = state.choice
        if (over || s.load.over || state.reconnecting || state.checking || want == s.choice) return
        if (want.subtitle == null) {
            if (s.load.answered) switch(s, want, s.tracks.map { it.copy(active = false) })
            return
        }
        val there = copyFor(s, want)
        if (there != null) {
            if (s.load.answered) switch(s, want, s.tracks.map { it.copy(active = it.id == there.id) })
            return
        }
        val tracks = tracksFor(want, relays.newest)
        val active = tracks.firstOrNull { it.active }
        if (active == null) {
            host.say(CANT_SHOW)
            state = state.copy(choice = s.choice)
        } else {
            if (active.file in s.failed) source.forget(want.file!!)
            reloadTracks(s, want, tracks)
        }
    }

    private fun switch(s: Sent, want: CastChoice, tracks: List<CastTrack>) {
        val before = s.choice to s.tracks
        val no = ++s.switches
        shows(s, want, tracks)
        if (tracks == before.second) return
        tv.show(tracks.filter { it.active }) { done ->
            if (done || !isNewest(s) || s.switches != no) return@show
            if (!gone && want.fit != before.first.fit) verasRefused = true
            shows(s, before.first, before.second)
            if (gone) return@show
            if (state.choice == want) state = state.copy(choice = before.first)
            host.say("The TV couldn't change the subtitles")
            host.show(state)
        }
    }

    private fun shows(s: Sent, choice: CastChoice, tracks: List<CastTrack>) {
        s.choice = choice
        s.tracks = tracks
        val on = tracks.firstOrNull { it.active }
        s.load.switched(on != null)
        waits.remove(Wait.SUBTITLES)?.invoke()
        watchdog.onLoad(source.fromPhone && on != null)
        if (on != null && on.file in s.fetched) watchdog.onSubtitleRequested()
        watchSubtitles()
        keep()
    }

    /**
     * The same video at the same place, with other subtitles: playing or paused, the speed and the style stay as they are,
     * and it comes the way the newest load did, so with the same sound.
     */
    private fun reloadTracks(s: Sent, want: CastChoice, tracks: List<CastTrack>) {
        val through = relays.newest
        // (Vera was closed since, and the phone's part with it)
        if (onlyThroughPhone && through == null) {
            state = state.copy(choice = s.choice)
            return host.say("The TV couldn't change the subtitles")
        }
        val next = s.load.reload(CastLoad.Working(subtitles = true, converted = through != null, own = s.load.own)) ?: return
        if (s.load.back == null) worked = Shown(s.choice, s.tracks, s.line)
        hearPlace(s)
        // (one for another sound that wasn't seen playing yet brings that sound along)
        send(next, through, tracks, want, change = true, controls = false, forSound = s.forSound && !s.works)
    }

    // --- the sound --------------------------------------------------------------------------------

    /** The sound the TV plays when it gets the file itself, once that's known */
    private var tvSound: String? = null
    /** The sound chosen last, until a load with it is sent */
    private var wantedSound: String? = null
    private var soundNo = 0
    /** The one the phone looks into the file for right now */
    private var soundLook: String? = null

    /** What's in the file: [all] its sounds, and the [tvs] own */
    fun sounds(all: List<CastAudio>, tvs: String?) {
        if (over) return
        tvSound = tvs
        state = state.copy(extras = state.extras.copy(audio = all))
        showSound()
        host.show(state)
    }

    /**
     * [id]: a [CastAudio.id]. A TV can't choose between the sounds of a file, so the video comes through the phone with that one:
     * a reload, which goes back when it fails as one for subtitles does. What plays plays on until the phone has it. False:
     * nothing was asked.
     */
    fun chooseAudio(id: String): Boolean {
        if (over || state.reconnecting || state.extras.audio.none { it.id == id } || id == (wantedSound ?: sound)) return false
        soundNo++
        soundLook = null
        wantedSound = id.takeIf { it != sound }
        showSound()
        applySound()
        if (!over) host.show(state)
        return true
    }

    private val sound get() = sent.through.let { if (it != null) it.sound else tvSound }

    private fun showSound() {
        state = state.copy(extras = state.extras.playing(wantedSound ?: sound), soundAsked = wantedSound != null)
    }

    /** Waits, as [applyChoice] does, for a load to go back to and for the TV to be there */
    private fun applySound() {
        val id = wantedSound ?: return
        if (id == soundLook || over || sent.load.over || state.reconnecting || state.checking || sent.load.back == null && !sent.load.played) return
        val no = ++soundNo
        soundLook = id
        host.tryThroughPhone(id) {
            if (no != soundNo || over) it?.stop()
            else { soundLook = null; soundFound(it) }
        }
    }

    private fun soundFound(through: CastThrough?) {
        val s = sent
        if (through == null) {
            wantedSound = null
            showSound()
            host.say(CANT_SOUND)
            host.show(state)
            return
        }
        val tracks = tracksFor(state.choice, through)
        val own = if (s.load.own == CastLoad.Own.FAILED) s.load.own else CastLoad.Own.KNOWN
        val next = if (state.reconnecting || state.checking) null else s.load.reload(CastLoad.Working(tracks.any { it.active }, converted = true, own))
        // (it's looked for again once there's a load that works)
        if (next == null) return through.stop()
        if (s.load.back == null) worked = Shown(s.choice, s.tracks, s.line)
        wantedSound = null
        hearPlace(s)
        send(next, through, tracks, state.choice, change = true, controls = false, forSound = true)
    }

    /** Where the video is right now, so a reload goes on from there and not from the last status */
    private fun hearPlace(s: Sent) {
        if (!s.load.answered || !s.moving.seen || state.seekAsked || state.checking) return
        tv.placeMs.takeIf { it > 0 }?.let { state = state.copy(placeMs = it, placeAtMs = host.nowMs) }
    }

    /**
     * An addon brought [more] after the video was sent; [all] there are now, and the [best] of them. Nothing is sent for it:
     * the TV gets one of them once it's chosen.
     */
    fun moreSubtitles(more: List<CastSubtitleEntry>, all: List<CastSubtitle>, best: String?) {
        if (over) return
        source.add(more)
        state = state.copy(subtitles = all, best = best)
        host.show(state)
    }

    /** Something around the video was found out, or changed: times to skip, the next episode */
    fun around(change: (CastExtras) -> CastExtras) {
        if (over) return
        state = state.copy(extras = change(state.extras))
        host.show(state)
    }

    // --- the connection -------------------------------------------------------------------------

    /**
     * The connection dropped, which isn't the end: the TV plays on, and it often comes back. The place is saved at once,
     * since a phone can die while it waits.
     */
    fun suspended() {
        if (over || state.reconnecting) return
        callOffAll()
        state = state.suspended()
        report(paused = true)
        after(Wait.RECONNECT, RECONNECT_MS) { finish(ended = false) }
        host.show(state)
    }

    /** It's back, as [now]. What the TV says counts again once it has said something new. */
    fun resumed(now: CastTv) {
        if (over) return
        tv.listen(null)
        tv = now
        tv.listen(ear)
        if (state.reconnecting) askWhatBecame()
    }

    private fun askWhatBecame() {
        val from = tv
        from.ask { done ->
            if (over || !state.reconnecting || from !== tv) return@ask
            if (!done) {
                after(Wait.ASK_AGAIN, LOOK_MS) { askWhatBecame() }
                return@ask
            }
            callOffAll()
            heardMs = host.nowMs
            state = state.resumed()
            val s = sent
            onceBack?.let { onceBack = null; it(); return@ask }
            waitForThePhone(s)
            when (val event = s.load.afterReconnect(named = tv.told?.tag == s.tag)) {
                CastLoad.Event.ACCEPTED -> accepted(s)
                null -> {
                    hearStatus()
                    if (isNewest(s)) catchUp(s)
                }
                else -> hear(s, event)
            }
        }
    }

    /** The session is over: the viewer disconnected, or the TV did */
    fun sessionEnded() = finish(ended = false)

    // --- back after a while ---------------------------------------------------------------------

    /**
     * Vera is in front again, or goes on after Android stopped it. The TV can have been paused or have ended meanwhile, so
     * it's asked first: until it says something, no place is saved (`theTvsWordComesFirst`).
     */
    fun lookAgain() {
        if (over || state.reconnecting || state.checking) return
        state = state.copy(checking = true)
        host.show(state)
        askWhere()
    }

    private fun askWhere() {
        val from = tv
        from.ask { done ->
            if (over || !state.checking || from !== tv) return@ask
            if (done) heardAgain() else after(Wait.ASK_AGAIN, LOOK_MS) { askWhere() }
        }
    }

    private fun heardAgain() {
        waits.remove(Wait.ASK_AGAIN)?.invoke()
        heardMs = host.nowMs
        state = state.copy(checking = false)
        hearStatus()
        openWaitingControls()
        if (over || !listens) return
        report()
        applyChoice()
        applySound()
        if (!over) host.show(state)
    }

    // --- the end --------------------------------------------------------------------------------

    /** The page writes the place, while this is still its playback */
    fun save() {
        // (while it's asked where it is, the place there is was saved when the TV said it)
        if (over || state.reconnecting || state.checking) return
        hearPlace(sent)
        report(paused = true)
    }

    /** The viewer stops the video. The TV stays connected. */
    fun stop() {
        if (over) return
        if (!state.reconnecting) { hearPlace(sent); tv.stop() }
        finish(ended = false)
    }

    /** Another playback takes this one's place in the page: this one stops without a word, and [save] came before */
    fun makeRoom() {
        if (over) return
        if (!state.reconnecting) tv.stop()
        close()
    }

    /**
     * The page looks for the video after this one, which ends here without [Host.over] saying so. The TV keeps it paused until
     * that one comes. Null while the TV isn't there to hear it.
     */
    fun leave(): End? {
        if (over || state.reconnecting) return null
        hearPlace(sent)
        if (state.playing) tv.setPlaying(false) {}
        close()
        return end(ended = false)
    }

    /** The number of the newest load */
    val loadNumber get() = sent.tag.load

    private fun end(ended: Boolean, error: String? = null, logCode: Int? = null) =
        End(if (ended) state.durationMs else state.placeMs, state.durationMs, ended, error, sent.load.played, logCode, if (error == null) state.creditsAtSec else 0.0)

    private fun finish(ended: Boolean, error: String? = null, logCode: Int? = null) {
        if (over) return
        close()
        // (Google's screen can stay, empty: a lost connection, or a load that ended before it reported anything)
        host.closeControls()
        host.over(end(ended, error, logCode))
    }

    private fun close() {
        over = true
        callOffAll()
        tv.listen(null)
        onceBack = null
        relays.ended()
        source.stop()
        host.gone()
    }

    private fun report(paused: Boolean = !(state.seen && state.says == CastTv.Says.PLAYING), seek: Boolean = false) =
        host.progress(state.placeMs, state.durationMs, paused, seek, state.creditsAtSec)

    private fun after(wait: Wait, ms: Long, what: () -> Unit) {
        waits.remove(wait)?.invoke()
        waits[wait] = host.later(ms) { waits.remove(wait); what() }
    }

    private fun callOffAll() {
        waits.values.forEach { it() }
        waits.clear()
    }

    companion object {
        /** How long the TV has to ask the phone for a video that goes through it, and to say anything about a load */
        const val UNASKED_MS = 15_000L
        const val UNANSWERED_MS = 25_000L
        const val CALLED_OFF_MS = 1_000L
        const val LOOK_MS = 1_000L
        /** How often Vera loads the video anew for one subtitle, because its lines belong somewhere the TV has no copy for */
        const val VERAS_RELOADS = 3
        /** From the last tap on a change of subtitles to its reload */
        const val CHANGE_MS = 600L
        /** How long a dropped connection is waited for */
        const val RECONNECT_MS = 120_000L
        /** Without a word or a tick for this long, Vera was stopped meanwhile (ticks come every 5 s) */
        const val AWAY_MS = 20_000L

        private const val CANT_SHOW = "The TV can't show this subtitle"
        private const val CANT_SOUND = "The TV couldn't change the sound"

        /** In the problem log: the TV refused it, couldn't play it, or not through the phone, and its own link was cast instead */
        const val REFUSED = 2100
        const val COULDNT_PLAY = 2104
        const val THROUGH_PHONE_FAILED = 2190
    }
}
