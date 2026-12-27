#if DEBUG && targetEnvironment(simulator)
import Combine
import SwiftUI

/**
 * The three loading stages, playing and taking touches, for their pictures (UI/Base/Gallery.swift: `-VeraGallery lumi`).
 * Exposes live touch-ready state, exact body/star hit targets, petting/star-throw flags, and a Calm toggle for UI tests.
 */
struct LumiStageGallery: View {
    @State private var style = "lumi_flare"
    @State private var physics = LumiStageGallery.awake("lumi_flare")
    @State private var hit = LumiHit()
    @State private var driver = LumiStageDriver()
    @State private var calm = false
    @State private var faces: [LumiStageReaction] = [.awe]
    @State private var ready = false
    @State private var petted = false
    @State private var thrown = false
    @State private var running = false
    @State private var draws: UInt64 = 0
    @State private var bodyPt = CGPoint.zero
    @State private var starPt = CGPoint.zero

    private let look = Timer.publish(every: 0.1, on: .main, in: .common).autoconnect()

    private var facesText: String {
        faces.map { String(describing: $0) }.joined(separator: " ")
    }

    var body: some View {
        VStack(spacing: VeraSpace.sm) {
            HStack(spacing: VeraSpace.sm) {
                ForEach(VeraLumiLook.startScreenStyles.filter { $0.id != "cinema" }, id: \.id) { option in
                    Chip(text: option.label, on: option.id == style) { play(option.id) }
                }
            }
            HStack(spacing: VeraSpace.sm) {
                Text("\(style): \(facesText)")
                    .veraFont(.micro)
                    .foregroundStyle(Dx.quiet)
                    .accessibilityIdentifier("LumiStageStatus")
                    .accessibilityValue(
                        "style=\(style),ready=\(ready ? 1 : 0),faces=\(facesText),pet=\(petted ? 1 : 0),star=\(thrown ? 1 : 0),calm=\(calm ? 1 : 0),running=\(running ? 1 : 0),draws=\(draws)"
                    )
                Chip(text: "Calm", on: calm) { calm.toggle() }
            }
            ZStack(alignment: .topLeading) {
                LumiLoadingStage(
                    style: style,
                    physics: physics,
                    stillOverride: calm ? true : nil,
                    hitBox: hit,
                    driverBox: driver
                )
                .id(ObjectIdentifier(physics))
                if bodyPt != .zero {
                    Color.clear
                        .frame(width: 24, height: 24)
                        .position(bodyPt)
                        .allowsHitTesting(false)
                        .accessibilityElement(children: .ignore)
                        .accessibilityIdentifier("LumiBodyTarget")
                }
                if starPt != .zero {
                    Color.clear
                        .frame(width: 24, height: 24)
                        .position(starPt)
                        .allowsHitTesting(false)
                        .accessibilityElement(children: .ignore)
                        .accessibilityIdentifier("LumiStarTarget")
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onReceive(look) { _ in
            if physics.reaction != faces.last { faces.append(physics.reaction) }
            if physics.petting.on || physics.petting.cheer > 0 { petted = true }
            if physics.star.thrown || physics.star.cheer > 0 { thrown = true }
            running = driver.isRunning
            draws = driver.drawCount
            if hit.rx > 2 {
                bodyPt = CGPoint(x: CGFloat(hit.x), y: CGFloat(hit.top + hit.ry * 0.62))
            }
            if hit.starR > 2 {
                starPt = CGPoint(x: CGFloat(hit.starX), y: CGFloat(hit.starY))
            }
            // (stays so: the Spiral is at rest for a second of each hop, and a busy Mac looks less often than that)
            if hit.rx > 2 && physics.isTouchReady { ready = true }
        }
    }

    /** One that never dozes off: a busy Mac takes so long to get to its tap that the tap would only wake it */
    private static func awake(_ style: String) -> LumiStagePhysics {
        let physics = LumiStagePhysics.forStyle(style)
        physics.naps = false
        return physics
    }

    private func play(_ next: String) {
        driver.stop()
        style = next
        calm = false
        physics = Self.awake(next)
        hit = LumiHit()
        driver = LumiStageDriver()
        faces = [.awe]
        ready = false
        petted = false
        thrown = false
        running = false
        draws = 0
        bodyPt = .zero
        starPt = .zero
    }
}
#endif
