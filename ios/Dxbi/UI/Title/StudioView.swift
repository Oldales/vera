import SwiftUI

/** A production company's or a network's titles */
struct StudioView: View {
    var ref: StudioRef
    var body: some View { ComingScreen(name: ref.name) }
}
