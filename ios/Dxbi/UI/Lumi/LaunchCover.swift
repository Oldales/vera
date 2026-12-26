import SwiftUI

/**
 * In place of the screens while it isn't known yet who may use them.
 * Plays Lumi's Soft Landing launch flight (or holds the calm resting pose under Reduce Motion),
 * then reveals a quiet waiting view if startup is still resolving.
 */
struct LaunchCover: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var introFinished = false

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
                    onFinished: {
                        withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui))) {
                            introFinished = true
                        }
                    }
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .screenBackground()
        .background(LumiCoversScreen())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Starting")
    }
}
