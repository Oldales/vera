import SwiftUI

/**
 * In place of the screens while it isn't known yet who may use them.
 * Plays Lumi's Soft Landing launch flight once per process (or holds the calm resting pose under Reduce Motion),
 * then reveals a quiet waiting view if startup is still resolving.
 */
struct LaunchCover: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var introFinished = VeraLaunchIntro.shared.hasCoverPlayed || Self.shouldSkipIntroForFixture
    @State private var introDraws: UInt64 = 0

    private static var shouldSkipIntroForFixture: Bool {
        #if DEBUG && targetEnvironment(simulator)
        guard let fixture = VeraFixture.current else { return false }
        guard fixture.has("dx", method: "vera.playLaunchIntro") else { return true }
        return (fixture.answer("dx", ["method": "vera.playLaunchIntro"]) as? Bool) != true
        #else
        return false
        #endif
    }

    var body: some View {
        ZStack {
            if introFinished {
                VStack(spacing: VeraSpace.xl) {
                    LumiMark(
                        size: 96,
                        mood: .loading,
                        interactive: false,
                        still: reduceMotion,
                        depth: .curtain,
                        managed: false
                    )
                    Wordmark(size: 56)
                    ProgressView().tint(Dx.muted)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .screenBackground()
                .transition(.opacity)
            } else {
                LaunchIntroView(
                    fadeOutOnEnd: false,
                    coversScreen: false,
                    onFinished: { draws in
                        introDraws = draws
                        withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui))) {
                            introFinished = true
                        }
                    }
                )
                .onAppear { VeraLaunchIntro.shared.markCoverPlayed() }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .screenBackground()
        .background(LumiCoversScreen())
        .modifier(LaunchCoverAccessibility(finished: introFinished, draws: introDraws))
    }
}

private struct LaunchCoverAccessibility: ViewModifier {
    var finished: Bool
    var draws: UInt64

    func body(content: Content) -> some View {
        #if DEBUG && targetEnvironment(simulator)
        if VeraFixture.current != nil {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Starting")
                .accessibilityValue("phase=\(finished ? "waiting" : "intro"),draws=\(draws)")
        } else {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Starting")
        }
        #else
        content
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Starting")
        #endif
    }
}
