import SwiftUI

/** What the mood editor was opened for */
enum SearchMoodEdit: Identifiable {
    case create
    /** One of the viewer's own, as the page has it */
    case edit(JSON)

    var id: String {
        switch self {
        case .create: "create"
        case .edit(let mood): "edit:" + mood.string("id")
        }
    }

    var mood: JSON? {
        switch self {
        case .create: nil
        case .edit(let mood): mood
        }
    }
}

/** A mood whose grid opens by itself: the one just made */
struct SearchMadeMood: Identifiable, Hashable {
    var id: String
}

/** Moods as rows, with what their hold menu does. Search's first screen has the first five, All moods every one */
struct SearchMoodRows: View {
    @Environment(Stremio.self) private var stremio
    var lane: SearchLane
    var moods: [SearchMood]
    @Binding var editing: SearchMoodEdit?
    @Binding var pinning: SearchMood?

    var body: some View {
        ForEach(moods) { mood in
            SearchMoodRow(
                lane: lane,
                mood: mood,
                onEdit: { edit(mood) },
                onFavorite: { favorite(mood) },
                onPinOptions: { pin(mood) },
                onUnpin: { unpin(mood) },
                onDelete: { delete(mood) }
            )
        }
    }

    private func edit(_ mood: SearchMood) {
        guard let raw = lane.rawCustomMood(id: mood.id) else { return }
        editing = .edit(raw)
    }

    private func favorite(_ mood: SearchMood) {
        Task {
            let done = await lane.toggleFavoriteMood(mood, stremio: stremio)
            if !done { stremio.show("Couldn't update favorite") }
        }
    }

    private func pin(_ mood: SearchMood) {
        let most = SearchMoodCatalog.maxPinnedMoods
        let pinned: Int = lane.moodsState?.pinnedCount ?? 0
        if !mood.pinned && pinned >= most {
            stremio.show("You can pin up to \(most) moods on Home")
        } else {
            pinning = mood
        }
    }

    private func unpin(_ mood: SearchMood) {
        Task {
            let done = await lane.unpinMood(mood, stremio: stremio)
            if !done.message.isEmpty { stremio.show(done.message) }
        }
    }

    private func delete(_ mood: SearchMood) {
        Task {
            let done = await lane.deleteMood(mood, stremio: stremio)
            guard done.ok else {
                stremio.show("Couldn't delete mood")
                return
            }
            guard let undo = done.undo else {
                stremio.show("\(mood.name) deleted")
                return
            }
            stremio.show("\(mood.name) deleted") {
                restore(undo, of: mood, viewerTag: done.viewerTag)
            }
        }
    }

    private func restore(_ undo: JSON, of mood: SearchMood, viewerTag: String?) {
        Task {
            await lane.restoreMood(undo, pinned: mood.pinned, expectedViewerTag: viewerTag, stremio: stremio)
        }
    }
}

extension EnvironmentValues {
    /** Opening a title from a grid pushed with `navigationDestination(item:)` where `NavigationLink(value:)` does not fire */
    @Entry var searchOpenTitle: ((TitleRef) -> Void)?
}

extension View {
    /** The mood editor and the sheet for a mood's row on Home. A mood just made opens its grid, as on Android */
    func moodSheets(lane: SearchLane, editing: Binding<SearchMoodEdit?>, pinning: Binding<SearchMood?>) -> some View {
        modifier(SearchMoodSheets(lane: lane, editing: editing, pinning: pinning))
    }
}

private struct SearchMoodSheets: ViewModifier {
    @Environment(Stremio.self) private var stremio
    var lane: SearchLane
    @Binding var editing: SearchMoodEdit?
    @Binding var pinning: SearchMood?

    /** Its grid opens once the editor is gone */
    @State private var made: SearchMadeMood?
    @State private var opened: SearchMadeMood?

    func body(content: Content) -> some View {
        content
            .navigationDestination(item: $opened) { SearchMadeMoodView(id: $0.id) }
            .sheet(item: $editing, onDismiss: openMade) { edit in
                SearchCreateMoodSheet(lane: lane, editing: edit.mood, onSaved: saved)
            }
            .sheet(item: $pinning) { mood in
                SearchPinMoodSheet(lane: lane, mood: mood) { message in stremio.show(message) }
            }
            .onChange(of: stremio.veraCacheViewer) { old, new in
                guard old != nil, old != new else { return }
                editing = nil
                pinning = nil
                made = nil
                opened = nil
            }
    }

    private func saved(madeId: String?, name: String?) {
        if let madeId {
            made = SearchMadeMood(id: madeId)
        } else if let name {
            stremio.show("\(name) updated")
        }
    }

    private func openMade() {
        opened = made
        made = nil
    }
}

/** One mood grid opened after creation; owns its title push so tapping a poster works above an item-based destination */
private struct SearchMadeMoodView: View {
    @Environment(Stremio.self) private var stremio
    var id: String
    @State private var openedTitle: TitleRef?

    var body: some View {
        MoodView(id: id)
            .environment(\.searchOpenTitle) { openedTitle = $0 }
            .navigationDestination(item: $openedTitle) { TitleView(ref: $0) }
            .onChange(of: stremio.veraCacheViewer) { old, new in
                if old != nil && old != new { openedTitle = nil }
            }
    }
}
