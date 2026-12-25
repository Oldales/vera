import SwiftUI

extension View {
    /** Held, a title's card shows this menu, on every screen that has one */
    func titleMenu(_ title: Title) -> some View {
        holdMenu(title.name, meta: [typeName(title.type), title.year].compactMap { $0 }.joined(separator: " · ")) { TitleMenu(title: title) }
    }
}

private struct TitleMenu: View {
    var title: Title
    var body: some View {
        NavigationLink(value: Route.title(title.ref)) { Label("Details", systemImage: "info.circle") }
        NavigationLink(value: Route.title(TitleRef(type: title.type, id: title.id, name: title.name, play: true))) { Label("Play", systemImage: "play.fill") }
    }
}
