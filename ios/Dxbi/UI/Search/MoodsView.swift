import SwiftUI

/** Every mood (built-in + custom, in the viewer's order), with Create, Edit, Favorite, Pin, and Delete + Undo */
struct MoodsView: View {
    @Environment(Stremio.self) private var stremio
    @State private var moodEditorOpen = false
    @State private var editingMood: JSON?
    @State private var pinningMood: SearchMood?

    private var lane: SearchLane { stremio.searchLane }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                SearchCreateMoodRow(rule: false) {
                    editingMood = nil
                    moodEditorOpen = true
                }

                if lane.moods.isEmpty && !lane.moodsLoaded {
                    Loading(text: "Loading moods…")
                } else {
                    ForEach(lane.moods) { mood in
                        SearchMoodRow(
                            lane: lane,
                            mood: mood,
                            rule: true,
                            onEdit: {
                                if let raw = lane.rawCustomMood(id: mood.id) {
                                    editingMood = raw
                                    moodEditorOpen = true
                                }
                            },
                            onFavorite: {
                                Task {
                                    let ok = await lane.toggleFavoriteMood(mood, stremio: stremio)
                                    if !ok { stremio.show("Couldn't update favorite") }
                                }
                            },
                            onPinOptions: {
                                if !mood.pinned && (lane.moodsState?.pinnedCount ?? 0) >= SearchMoodCatalog.maxPinnedMoods {
                                    stremio.show("You can pin up to \(SearchMoodCatalog.maxPinnedMoods) moods on Home")
                                } else {
                                    pinningMood = mood
                                }
                            },
                            onUnpin: {
                                Task {
                                    let res = await lane.unpinMood(mood, stremio: stremio)
                                    if !res.message.isEmpty { stremio.show(res.message) }
                                }
                            },
                            onDelete: {
                                Task {
                                    let res = await lane.deleteMood(mood, stremio: stremio)
                                    if res.ok {
                                        if let undo = res.undo {
                                            stremio.show("\(mood.name) deleted") {
                                                Task { _ = await lane.restoreMood(undo, expectedViewerTag: res.viewerTag, stremio: stremio) }
                                            }
                                        } else {
                                            stremio.show("\(mood.name) deleted")
                                        }
                                    } else {
                                        stremio.show("Couldn't delete mood")
                                    }
                                }
                            }
                        )
                    }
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
        .onChange(of: stremio.veraCacheViewer) { old, new in
            if old != nil && old != new {
                moodEditorOpen = false
                editingMood = nil
                pinningMood = nil
            }
        }
        .sheet(isPresented: $moodEditorOpen, onDismiss: { editingMood = nil }) {
            SearchCreateMoodSheet(lane: lane, editing: editingMood) { createdId, savedName in
                if let savedName {
                    stremio.show(createdId != nil ? "\(savedName) created" : "\(savedName) updated")
                }
            }
        }
        .sheet(item: $pinningMood) { mood in
            SearchPinMoodSheet(lane: lane, mood: mood) { message in
                stremio.show(message)
            }
        }
    }
}
