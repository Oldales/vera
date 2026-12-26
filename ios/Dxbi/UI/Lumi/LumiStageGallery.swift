#if DEBUG && targetEnvironment(simulator)
import Combine
import SwiftUI

/**
 * The three loading stages, playing and taking touches, for their pictures (UI/Base/Gallery.swift: `-VeraGallery lumi`).
 * Under the names: which stage it is, and each face Lumi has made since it started, for the test.
 */
struct LumiStageGallery: View {
    @State private var style = "lumi_flare"
    @State private var physics = LumiStagePhysics.forStyle("lumi_flare")
    @State private var faces: [LumiStageReaction] = [.awe]

    private let look = Timer.publish(every: 0.1, on: .main, in: .common).autoconnect()

    var body: some View {
        VStack(spacing: VeraSpace.sm) {
            HStack(spacing: VeraSpace.sm) {
                ForEach(VeraLumiLook.startScreenStyles.filter { $0.id != "cinema" }, id: \.id) { option in
                    Chip(text: option.label, on: option.id == style) { play(option.id) }
                }
            }
            Text("\(style): \(faces.map { String(describing: $0) }.joined(separator: " "))")
                .veraFont(.micro)
                .foregroundStyle(Dx.quiet)
            LumiLoadingStage(style: style, physics: physics)
                .id(ObjectIdentifier(physics))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onReceive(look) { _ in
            if physics.reaction != faces.last { faces.append(physics.reaction) }
        }
    }

    private func play(_ next: String) {
        style = next
        physics = LumiStagePhysics.forStyle(next)
        faces = [.awe]
    }
}
#endif
