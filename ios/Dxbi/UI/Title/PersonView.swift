import SwiftUI

/** Someone in a title: who they are, and what else they are in */
struct PersonView: View {
    var ref: PersonRef
    var body: some View { ComingScreen(name: ref.name) }
}
