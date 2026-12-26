import SwiftUI

/**
 * In place of the screens while it isn't known yet who may use them.
 * Shown underneath `VeraLaunchIntroOverlay` (and after it finishes if startup is still resolving).
 */
struct LaunchCover: View {
    /** True while `VeraLaunchIntroOverlay` or `WhoIsWatchingView` covers this view: unmount Lumi so zero frames run. */
    var covered: Bool = false

    var body: some View {
        VStack(spacing: VeraSpace.xl) {
            if !covered {
                LumiCompanion(
                    mood: .loading,
                    size: 96,
                    interactive: false,
                    depth: .page
                )
            } else {
                Color.clear.frame(width: 96, height: 96)
            }
            Wordmark(size: 56)
            ProgressView().tint(Dx.muted)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .screenBackground()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Starting")
    }
}
