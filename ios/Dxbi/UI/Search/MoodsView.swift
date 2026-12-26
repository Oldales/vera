import SwiftUI

/** Every mood (built-in + custom, in the viewer's order), with Create, Edit, Favorite, Pin, and Delete + Undo */
struct MoodsView: View {
    @Environment(Stremio.self) private var stremio
    @State private var editingMood: SearchMoodEdit?
    @State private var pinningMood: SearchMood?

    private var lane: SearchLane { stremio.searchLane }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                SearchCreateMoodRow(rule: false) { editingMood = .create }

                if lane.moods.isEmpty && !lane.moodsLoaded {
                    Loading(text: "Loading moods…")
                } else {
                    SearchMoodRows(lane: lane, moods: lane.moods, editing: $editingMood, pinning: $pinningMood)
                }
            }
            .padding(.bottom, VeraSpace.section)
        }
        .screenBackground()
        .navigationTitle("Moods")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            if lane.moods.isEmpty { lane.loadHome(stremio: stremio) }
        }
        .moodSheets(lane: lane, editing: $editingMood, pinning: $pinningMood)
    }
}
