import AVKit
import CoreMedia

/**
 * Where the video is on the layer's clock (`PlayerControlsSpec` Section 10). The clock runs with the phone's and is never
 * set, so the window's time range starts where the video's 0:00 would be on it, and is sent again when that moves.
 */
enum PiPClock {
    /** The clock starts far from 0, so a range never starts before it */
    static let start: Double = 100_000
    static let drift: Double = 0.25

    static func rangeStart(clock: Double, position: Double) -> Double { clock - position }

    /** The window counts on by itself while it plays, and holds its place while paused */
    static func needsRange(paused: Bool, clock: Double, rangeStart: Double, sentPosition: Double, position: Double) -> Bool {
        abs((paused ? sentPosition : clock - rangeStart) - position) > drift
    }
}

/**
 * Picture in picture for mpv's layer: iOS shows the layer in a small window and asks this what's
 * playing (from the layer's clock) and to play, pause and skip. Starts by itself when they leave
 * the app while a video plays.
 */
@MainActor
final class PictureInPicture: NSObject {
    private var controller: AVPictureInPictureController?
    private let mpv: MPV
    /** What the window was last told */
    private struct Told: Equatable { var paused: Bool; var duration: Double; var speed: Double }
    private var told: Told?
    private var rangeStart: Double = 0
    private var sentPosition: Double = 0

    /** The small window opens or closes */
    var onShows: ((Bool) -> Void)?

    var active: Bool { controller?.isPictureInPictureActive ?? false }
    var possible: Bool { controller?.isPictureInPicturePossible ?? false }

    init(mpv: MPV) {
        self.mpv = mpv
        super.init()
        guard AVPictureInPictureController.isPictureInPictureSupported() else { return }
        let source = AVPictureInPictureController.ContentSource(sampleBufferDisplayLayer: mpv.layer, playbackDelegate: self)
        controller = AVPictureInPictureController(contentSource: source)
        controller?.delegate = self
        controller?.requiresLinearPlayback = false
        controller?.canStartPictureInPictureAutomaticallyFromInline = true
    }

    func start() { if possible { controller?.startPictureInPicture() } }

    /** The player closed: no more picture in picture (iOS kept offering an empty one on leaving the app) */
    func end() {
        onShows = nil
        controller?.canStartPictureInPictureAutomaticallyFromInline = false
        controller?.stopPictureInPicture()
        controller?.delegate = nil
        controller?.contentSource = nil
        controller = nil
        VeraLaunchIntro.shared.setInPictureInPicture(false)
    }

    /** Tells the small window when playing, paused, the speed or the length changed, or the place isn't where it thinks */
    func refresh() {
        guard active else { return }
        let now = Told(paused: mpv.paused, duration: mpv.duration, speed: mpv.speed)
        if now == told, !PiPClock.needsRange(paused: now.paused, clock: mpv.clock, rangeStart: rangeStart, sentPosition: sentPosition, position: mpv.position) { return }
        tell(now)
    }

    /** ([refresh] waits for the window to be there: as it opens it's told whatever it knew) */
    private func opens() { tell(Told(paused: mpv.paused, duration: mpv.duration, speed: mpv.speed)) }

    private func tell(_ now: Told) {
        told = now
        place()
        controller?.invalidatePlaybackState()
    }

    private func place() {
        sentPosition = mpv.position
        rangeStart = PiPClock.rangeStart(clock: mpv.clock, position: sentPosition)
    }

    private var timeRange: CMTimeRange {
        place()
        return CMTimeRange(
            start: CMTime(seconds: rangeStart, preferredTimescale: 1000),
            duration: mpv.duration > 0 ? CMTime(seconds: mpv.duration, preferredTimescale: 1000) : .positiveInfinity
        )
    }
}

extension PictureInPicture: AVPictureInPictureSampleBufferPlaybackDelegate {
    nonisolated func pictureInPictureController(_ c: AVPictureInPictureController, setPlaying playing: Bool) {
        MainActor.assumeIsolated { playing ? mpv.play() : mpv.pause() }
    }

    nonisolated func pictureInPictureControllerTimeRangeForPlayback(_ c: AVPictureInPictureController) -> CMTimeRange {
        MainActor.assumeIsolated { timeRange }
    }

    nonisolated func pictureInPictureControllerIsPlaybackPaused(_ c: AVPictureInPictureController) -> Bool {
        MainActor.assumeIsolated { mpv.paused }
    }

    nonisolated func pictureInPictureController(_ c: AVPictureInPictureController, didTransitionToRenderSize size: CMVideoDimensions) {}

    nonisolated func pictureInPictureController(_ c: AVPictureInPictureController, skipByInterval interval: CMTime, completion: @escaping () -> Void) {
        MainActor.assumeIsolated { mpv.seek(by: CMTimeGetSeconds(interval)) }
        completion()
    }
}

extension PictureInPicture: AVPictureInPictureControllerDelegate {
    nonisolated func pictureInPictureControllerWillStartPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
        MainActor.assumeIsolated {
            VeraLaunchIntro.shared.setInPictureInPicture(true)
            onShows?(true)
            opens()
        }
    }

    nonisolated func pictureInPictureControllerDidStartPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
        MainActor.assumeIsolated {
            VeraLaunchIntro.shared.setInPictureInPicture(true)
            opens()
        }
    }

    nonisolated func pictureInPictureControllerDidStopPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
        MainActor.assumeIsolated {
            VeraLaunchIntro.shared.setInPictureInPicture(false)
            onShows?(false)
        }
    }

    nonisolated func pictureInPictureController(_ pictureInPictureController: AVPictureInPictureController, failedToStartPictureInPictureWithError error: Error) {
        MainActor.assumeIsolated {
            VeraLaunchIntro.shared.setInPictureInPicture(false)
            onShows?(false)
        }
    }
}
