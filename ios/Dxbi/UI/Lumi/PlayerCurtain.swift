import SwiftUI
import UIKit

/** When the curtain before the first picture goes, and what shows with it (`PhoneControls.kt`, `UiContent`) */
enum PlayerCurtainRules {
    enum Stand: Equatable {
        case up
        /** The picture is there: 180 ms in which everything fades and Lumi ducks out */
        case leaving
        /** Nothing of it is left */
        case gone
    }

    static func isLumi(_ style: String) -> Bool { style.hasPrefix("lumi") }

    /** What the first picture does to it. A picture that comes while nobody looks (or with Reduce Motion) needs no goodbye */
    static func pictureCame(_ stand: Stand, calm: Bool, inBackground: Bool) -> Stand {
        guard stand == .up else { return stand }
        return calm || inBackground ? .gone : .leaving
    }

    /** The player's controls wait for the first picture. Paused before it (a call, the lock screen), they're the only way on */
    static func controlsShow(pictureShown: Bool, visible: Bool, paused: Bool) -> Bool {
        pictureShown ? visible : paused
    }

    /** The episode, or that it's starting (Android's own words when it has nothing newer to say) */
    static func status(episode: String) -> String { episode.isEmpty ? "Starting stream…" : episode }

    /** The film's wide picture, else its poster. A download's are files on the phone */
    static func backdrop(background: String?, poster: String?) -> URL? {
        guard let link = background ?? poster else { return nil }
        return link.hasPrefix("/") ? URL(fileURLWithPath: link) : URL(string: link)
    }
}

/** Android's own loops on this screen: the slow zoom, the light's breath, the arc. Longer than anything the app does otherwise */
private enum CurtainPace {
    static let zoom = steady(7.5)
    static let breath = VeraMotion.standard(1.8)
    static let turn = steady(0.92)
    static let calmPulse = VeraMotion.standard(1.1)

    /** The same speed all the way */
    private static func steady(_ seconds: Double) -> Animation { .timingCurve(0, 0, 1, 1, duration: seconds) }
}

/** How far the goodbye is, 0 to 1, for a stage that asks at every frame it draws */
@MainActor
final class LumiExitClock {
    private var since: CFTimeInterval?

    func start(at now: CFTimeInterval = CACurrentMediaTime()) { since = now }

    func share(at now: CFTimeInterval = CACurrentMediaTime()) -> Float {
        guard let since else { return 0 }
        return lumiClamp(Float((now - since) * 1000) / LumiGoodbye.ms, 0, 1)
    }
}

/**
 * What the player shows until a stream's first picture: *Video loading screen* in Settings, Cinema backdrop or one of Lumi's
 * three stages (`VeraPreVideoCurtain` in `VeraStarting.kt`). The player puts it in once, under everything that can be over a
 * video (its controls, the connection's banner, a sheet, an alert), and it takes itself away: after that nothing of it is
 * drawn or asks for frames. Every stream has its own, so a swapped one starts with a new one, as on Android.
 */
struct PlayerCurtain: View {
    private static let black = LumiARGB.pureBlack.swiftUIColor

    let playback: Playback
    /** The player's own controls are over it: their Back and title take the place of these */
    var controlsUp: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var stand: PlayerCurtainRules.Stand
    @State private var style: String
    @State private var goodbye = LumiExitClock()
    @State private var inBackground = UIApplication.shared.applicationState == .background

    init(playback: Playback, controlsUp: Bool) {
        self.playback = playback
        self.controlsUp = controlsUp
        _stand = State(initialValue: playback.hasEverRendered ? .gone : .up)
        _style = State(initialValue: VeraLumiLook.shared.startScreenStyle)
    }

    private var calm: Bool {
        #if DEBUG && targetEnvironment(simulator)
        if playback.payload.bool("_veraCalm") { return true }
        #endif
        return reduceMotion
    }

    /** Whether the backdrop, the light and the arc move by themselves. Not in a test without animations: it waits for them */
    private var alive: Bool {
        #if DEBUG && targetEnvironment(simulator)
        if VeraFixture.still { return false }
        #endif
        return !inBackground
    }

    var body: some View {
        ZStack {
            if stand != .gone {
                GeometryReader { geo in
                    curtain(sideways: geo.size.width > geo.size.height)
                }
                .allowsHitTesting(stand == .up)
                .transition(.identity)
            }
            #if DEBUG && targetEnvironment(simulator)
            if playback.isFixturePlayback {
                PlayerCurtainStatus(style: style, up: stand != .gone)
            }
            #endif
        }
        .onChange(of: playback.hasEverRendered, initial: true) { _, shown in
            if shown { pictureCame() }
        }
        .task(id: stand) {
            guard stand == .leaving else { return }
            try? await Task.sleep(for: .milliseconds(Int(LumiGoodbye.ms)))
            if !Task.isCancelled { stand = .gone }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
            inBackground = true
            if stand == .leaving { stand = .gone }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)) { _ in
            inBackground = false
        }
    }

    private func pictureCame() {
        let next = PlayerCurtainRules.pictureCame(stand, calm: calm, inBackground: inBackground)
        guard next != stand else { return }
        guard next == .leaving else {
            stand = next
            return
        }
        goodbye.start()
        withAnimation(VeraMotion.out(Double(LumiGoodbye.ms) / 1000)) { stand = next }
    }

    private func curtain(sideways: Bool) -> some View {
        let lumi = PlayerCurtainRules.isLumi(style)
        let fade: Double = stand == .up ? 1 : 0
        return ZStack {
            ground
                .opacity(fade)
            if lumi {
                // (it fades its light itself, and Lumi ducks out in front of the picture)
                PlayerCurtainStage(style: style, calm: calm, inBackground: inBackground, exit: { [goodbye] in goodbye.share() })
                    .ignoresSafeArea()
            } else {
                ProjectionAperture(breathes: alive && !calm)
                    .ignoresSafeArea()
                    .opacity(fade)
            }
            if !controlsUp {
                Group {
                    if lumi { lumiWords(sideways: sideways) } else { cinemaWords(sideways: sideways) }
                }
                .allowsHitTesting(false)
                .opacity(fade)
                // (last: nothing is over the way out)
                cancel
                    .opacity(fade)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /** Black, with the film's own picture far behind it. It takes the touches: the player's gestures wait for the picture */
    private var ground: some View {
        ZStack {
            Self.black
            if let url = PlayerCurtainRules.backdrop(background: playback.payload.text("background"), poster: playback.payload.text("poster")) {
                PingPong(on: alive && !calm, rest: 0.5, animation: CurtainPace.zoom) { at in
                    // (blurred once, then only scaled)
                    Color.clear
                        .overlay { Art(url: url, maxPixelSize: 480, waiting: .clear) }
                        .clipped()
                        .blur(radius: 26, opaque: true)
                        .drawingGroup()
                        .scaleEffect(1 + 0.04 * at)
                }
                .opacity(0.22)
                LinearGradient(
                    stops: [
                        .init(color: Self.black.opacity(0.72), location: 0),
                        .init(color: Self.black.opacity(0.58), location: 0.45),
                        .init(color: Self.black.opacity(0.94), location: 1),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
            }
        }
        .ignoresSafeArea()
        .contentShape(.rect)
        .onTapGesture {}
        .accessibilityHidden(true)
    }

    private var status: String { PlayerCurtainRules.status(episode: playback.formattedSubtitle) }

    /** Over Lumi: at the top, on a shade of its own */
    private func lumiWords(sideways: Bool) -> some View {
        VStack(spacing: 0) {
            VStack(spacing: VeraSpace.sm) {
                if !playback.title.isEmpty {
                    Text(playback.title)
                        .veraFont(.sheet)
                        .foregroundStyle(Dx.ivory)
                        .lineLimit(sideways ? 1 : 2)
                }
                HStack(spacing: VeraSpace.sm) {
                    CurtainArc(size: 14, line: 1.75, alive: alive, calm: calm)
                    Text(status)
                        .veraFont(.small)
                        .foregroundStyle(Dx.ivory.opacity(0.92))
                        .lineLimit(sideways ? 1 : 3)
                }
            }
            .multilineTextAlignment(.center)
            .minimumScaleFactor(0.7)
            .dynamicTypeSize(...(sideways ? DynamicTypeSize.accessibility1 : .accessibility5))
            .frame(maxWidth: 420)
            .accessibilityElement(children: .combine)
            // (beside the way out)
            .padding(.horizontal, 60)
            .padding(.top, sideways ? 14 : 56)
            .padding(.bottom, sideways ? 14 : VeraSpace.xxl)
            .frame(maxWidth: .infinity)
            .background {
                LinearGradient(
                    stops: [
                        .init(color: Self.black.opacity(0.72), location: 0),
                        .init(color: Self.black.opacity(0.48), location: 0.68),
                        .init(color: Self.black.opacity(0), location: 1),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .ignoresSafeArea(edges: [.top, .horizontal])
            }
            Spacer(minLength: 0)
        }
    }

    private func cinemaWords(sideways: Bool) -> some View {
        VStack(spacing: 0) {
            CurtainArc(size: 28, line: 2, alive: alive, calm: calm)
            if !playback.title.isEmpty {
                Text(playback.title)
                    .veraFont(.editorial)
                    .foregroundStyle(Dx.ivory)
                    .lineLimit(2)
                    .padding(.top, VeraSpace.xl)
            }
            Text(status)
                .veraFont(.small)
                .foregroundStyle(Dx.secondary)
                .lineLimit(3)
                .padding(.top, VeraSpace.md)
        }
        .multilineTextAlignment(.center)
        .minimumScaleFactor(0.7)
        .dynamicTypeSize(...(sideways ? DynamicTypeSize.accessibility1 : .accessibility5))
        .frame(maxWidth: 420)
        .accessibilityElement(children: .combine)
        .padding(.horizontal, VeraSpace.section)
    }

    private var cancel: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                Button {
                    VeraHaptics.tick()
                    playback.finish(ended: false)
                } label: {
                    Image(systemName: "arrow.left")
                        .font(.system(size: 22, weight: .semibold))
                        .foregroundStyle(Dx.ivory.opacity(0.84))
                        .frame(width: VeraSize.button, height: VeraSize.button)
                        .contentShape(.circle)
                }
                .buttonStyle(VeraPressStyle(scale: 0.92))
                .accessibilityLabel("Cancel playback")
                Spacer(minLength: 0)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, VeraSpace.md)
        .padding(.vertical, VeraSpace.sm)
    }
}

/** Lumi's stage in the curtain. Its state goes with it, so nothing of Lumi is kept behind the video */
private struct PlayerCurtainStage: View {
    var style: String
    var calm: Bool
    var inBackground: Bool
    var exit: () -> Float

    @State private var physics: LumiStagePhysics
    @State private var driver = LumiStageDriver()

    init(style: String, calm: Bool, inBackground: Bool, exit: @escaping () -> Float) {
        self.style = style
        self.calm = calm
        self.inBackground = inBackground
        self.exit = exit
        _physics = State(initialValue: LumiStagePhysics.forStyle(style))
    }

    var body: some View {
        LumiLoadingStage(
            style: style,
            physics: physics,
            // (what Android's light has while a stream starts)
            apertureIntensity: 0.72,
            stillOverride: calm,
            driverBox: driver,
            exit: exit
        )
        // (the player is in a UIKit host of its own, which SwiftUI doesn't tell when the app goes to the background and back)
        .environment(\.scenePhase, inBackground ? .background : .active)
        #if DEBUG && targetEnvironment(simulator)
        .onAppear { PlayerCurtainProbe.shared.watch(driver) }
        #endif
    }
}

/** The projector's light from above (`ProjectionApertureBackdrop`) */
private struct ProjectionAperture: View {
    var breathes: Bool

    var body: some View {
        PingPong(on: breathes, rest: 1, animation: CurtainPace.breath) { at in
            light.opacity(0.72 * (0.9 + 0.1 * at))
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var light: some View {
        Canvas { context, size in
            let core = LumiARGB.beamCore.swiftUIColor
            let copper = LumiARGB.brandCopper.swiftUIColor
            let middle = size.width / 2
            let radius = max(size.width, size.height) * 0.52
            context.fill(
                Path(ellipseIn: CGRect(x: middle - radius, y: -radius, width: radius * 2, height: radius * 2)),
                with: .radialGradient(
                    Gradient(stops: [
                        .init(color: core.opacity(0.22), location: 0),
                        .init(color: Dx.amber.opacity(0.11), location: 0.42),
                        .init(color: Dx.amber.opacity(0), location: 1),
                    ]),
                    center: CGPoint(x: middle, y: 0),
                    startRadius: 0,
                    endRadius: radius
                )
            )
            let bottom = size.height * 0.76
            let top = size.width * 0.18
            let wide = size.width * 0.44
            var cone = Path()
            cone.move(to: CGPoint(x: middle - top, y: 0))
            cone.addLine(to: CGPoint(x: middle + top, y: 0))
            cone.addLine(to: CGPoint(x: middle + wide, y: bottom))
            cone.addLine(to: CGPoint(x: middle - wide, y: bottom))
            cone.closeSubpath()
            context.fill(
                cone,
                with: .linearGradient(
                    Gradient(stops: [
                        .init(color: core.opacity(0.15), location: 0),
                        .init(color: Dx.amber.opacity(0.08), location: 0.45),
                        .init(color: copper.opacity(0.02), location: 0.85),
                        .init(color: copper.opacity(0), location: 1),
                    ]),
                    startPoint: .zero,
                    endPoint: CGPoint(x: 0, y: bottom)
                )
            )
        }
    }
}

/** Android's thin amber arc (`VeraCinemaArc`): it turns, or with Reduce Motion only brightens and dims */
private struct CurtainArc: View {
    var size: CGFloat
    var line: CGFloat
    var alive: Bool
    var calm: Bool

    var body: some View {
        Group {
            if calm {
                PingPong(on: alive, rest: 1, animation: CurtainPace.calmPulse) { at in
                    ring(degrees: 115, from: -90).opacity(0.42 + 0.46 * at)
                }
            } else {
                PingPong(on: alive, rest: 0, animation: CurtainPace.turn, back: false) { at in
                    ring(degrees: 96, from: 360 * at)
                }
            }
        }
        .background { Circle().inset(by: line / 2).stroke(Dx.fillStrong, lineWidth: line) }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private func ring(degrees: Double, from: Double) -> some View {
        Circle()
            .inset(by: line / 2)
            .trim(from: 0, to: degrees / 360)
            .stroke(Dx.amber, style: StrokeStyle(lineWidth: line, lineCap: .round))
            .rotationEffect(.degrees(from))
    }
}

/** Something that goes from 0 to 1 for as long as it's [on], and back (or round again); [rest] while it isn't */
private struct PingPong<Content: View>: View {
    var on: Bool
    var rest: Double
    var animation: Animation
    var back = true
    @ViewBuilder var content: (Double) -> Content
    @State private var at = 0.0

    var body: some View {
        content(on ? at : rest)
            .onAppear { if on { run() } }
            // (back at 0 while it rests, or there would be nothing to animate when it goes on)
            .onChange(of: on) { _, now in if now { run() } else { at = 0 } }
    }

    private func run() {
        withAnimation(animation.repeatForever(autoreverses: back)) { at = 1 }
    }
}

#if DEBUG && targetEnvironment(simulator)
/** For the tests: whether anything of the stage still asks for frames, also once the stage itself is gone */
@MainActor
private final class PlayerCurtainProbe {
    static let shared = PlayerCurtainProbe()
    private weak var driver: LumiStageDriver?
    private(set) var draws: UInt64 = 0

    var running: Bool { driver?.isRunning ?? false }

    func watch(_ driver: LumiStageDriver) {
        self.driver = driver
        draws = 0
    }

    func look() { if let driver { draws = driver.drawCount } }
}

private struct PlayerCurtainStatus: View {
    var style: String
    var up: Bool
    @State private var said = ""

    private let tick = Timer.publish(every: 0.1, on: .main, in: .common).autoconnect()

    var body: some View {
        Color.clear
            .frame(width: 1, height: 1)
            .allowsHitTesting(false)
            .accessibilityElement(children: .ignore)
            .accessibilityIdentifier("PlayerCurtainStatus")
            .accessibilityLabel("PlayerCurtainStatus")
            .accessibilityValue(said)
            .onReceive(tick) { _ in
                let probe = PlayerCurtainProbe.shared
                probe.look()
                said = "style=\(style),up=\(up ? 1 : 0),running=\(probe.running ? 1 : 0),draws=\(probe.draws)"
            }
    }
}
#endif
