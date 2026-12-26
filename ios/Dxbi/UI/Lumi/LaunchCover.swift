import SwiftUI

/**
 * In place of the screens while it isn't known yet who may use them.
 * Shown underneath `VeraLaunchIntroOverlay` (and after it finishes if startup is still resolving).
 */
struct LaunchCover: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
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
        .background(LumiCoversScreen())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Starting")
    }
}
