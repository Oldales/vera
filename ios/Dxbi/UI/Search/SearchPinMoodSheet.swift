import SwiftUI

/**
 * Compact sheet for pinning a Mood to Home or editing an already-pinned Home mood's options
 * (matching Android's `VeraPinMoodSheet` in `VeraMoodSheets.kt`).
 */
struct SearchPinMoodSheet: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    var lane: SearchLane
    var mood: SearchMood
    var onDone: (String) -> Void

    @State private var type = "all"
    @State private var sort = "popular"
    @State private var saving = false
    @State private var scrollHeight: CGFloat?

    private var aiEnabled: Bool { lane.moodsState?.aiEnabled == true }

    var body: some View {
        VeraSheet(
            title: mood.pinned ? "\(mood.name) on Home" : "Add “\(mood.name)” to Home",
            detents: [.medium, .large],
            done: !saving,
            contentHeight: scrollHeight
        ) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.lg) {
                    Text(
                        aiEnabled
                            ? "Choose what this row pulls — Vera still ranks it to your taste."
                            : "Choose what this Home row shows."
                    )
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)

                    VStack(alignment: .leading, spacing: VeraSpace.sm) {
                        Text("Show")
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)

                        SearchFlowLayout(spacing: VeraSpace.sm) {
                            ForEach([("all", "All"), ("movie", "Films"), ("series", "Series")], id: \.0) { k, label in
                                let allowed: Bool = {
                                    switch k {
                                    case "series": return mood.supportsSeries
                                    case "movie": return mood.supportsMovies
                                    default: return mood.supportsMovies && mood.supportsSeries
                                    }
                                }()
                                Chip(text: label, on: type == k) {
                                    guard allowed && !saving else { return }
                                    type = k
                                }
                                .disabled(!allowed || saving)
                                .opacity(allowed ? 1 : 0.38)
                            }
                        }

                        if !mood.supportsSeries || !mood.supportsMovies {
                            Text(mood.supportsMovies ? "Films only for \(mood.name)." : "Series only for \(mood.name).")
                                .veraFont(.meta)
                                .foregroundStyle(Dx.quiet)
                        }
                    }

                    VStack(alignment: .leading, spacing: VeraSpace.sm) {
                        Text("Start from")
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)

                        SearchFlowLayout(spacing: VeraSpace.sm) {
                            ForEach([("popular", "Popular"), ("newest", "Newest"), ("rated", "Highest rated")], id: \.0) { k, label in
                                Chip(text: label, on: sort == k) {
                                    guard !saving else { return }
                                    sort = k
                                }
                                .disabled(saving)
                            }
                        }
                    }

                    Button {
                        confirm()
                    } label: {
                        HStack(spacing: VeraSpace.sm) {
                            if saving {
                                ProgressView().tint(Dx.ink)
                                Text("Saving…")
                            } else {
                                Text(mood.pinned ? "Save changes" : "Add to Home")
                            }
                        }
                    }
                    .buttonStyle(VeraButtonStyle(kind: .primary, wide: true))
                    .disabled(saving)
                    .padding(.top, VeraSpace.xs)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.vertical, VeraSpace.md)
            }
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, height in
                guard height > 0 else { return }
                let rounded = ceil(height)
                if abs(rounded - (scrollHeight ?? 0)) >= 2 { scrollHeight = rounded }
            }
        }
        .interactiveDismissDisabled(saving)
        .onAppear {
            let saved = lane.pinnedOptions(for: mood.id)
            let rawType = saved?.type ?? mood.defaultType
            if !mood.supportsSeries {
                type = "movie"
            } else if !mood.supportsMovies {
                type = "series"
            } else {
                type = rawType
            }
            sort = saved?.sort ?? "popular"
        }
    }

    private func confirm() {
        guard !saving else { return }
        VeraHaptics.tick()
        saving = true
        Task {
            let res = await lane.pinMood(mood, type: type, sort: sort, stremio: stremio)
            saving = false
            dismiss()
            if !res.message.isEmpty { onDone(res.message) }
        }
    }
}
