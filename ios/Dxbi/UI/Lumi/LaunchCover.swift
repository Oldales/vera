import SwiftUI

/** In place of the screens while it isn't known yet who may use them */
struct LaunchCover: View {
    var body: some View {
        VStack(spacing: VeraSpace.section) {
            Wordmark(size: 72)
            ProgressView().tint(Dx.muted)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .screenBackground()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Starting")
    }
}
