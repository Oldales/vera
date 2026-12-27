import SwiftUI

/**
 * The streams for one film or episode (StreamPicker.kt): dx.bi's pick on top, then all of them, best match first. Tapping one
 * plays it (or downloads it, when that's what the sheet was opened for); its ⋮, or holding it, has the rest.
 */
struct StreamsSheet: View {
    @Environment(Stremio.self) private var stremio

    var choices: StreamChoices?
    var heading: String
    var subheading: String?
    var downloading = false
    /** A film that isn't out for home yet says so above the list */
    var badge: ReleaseBadge?
    /** The page had no answer at all: said, rather than waiting on */
    var failed = false
    var onRetry: () -> Void = {}
    /** Keeps a file out of the lists from now on */
    var onWrong: ((StreamOption) async -> TitleSaved)?
    var onPlay: (StreamOption, Stremio.Target) -> Void

    @State private var sort: StreamOrder = .match
    @State private var quality: String?
    @State private var provider: String?
    @State private var instantOnly = false
    /** The shared engine's order, and the list it's for: one for another list would show another episode's streams */
    @State private var ordered: (list: Int, streams: [StreamOption])?

    private var all: [StreamOption] { choices?.items ?? [] }

    private var shown: [StreamOption] {
        if let ordered, ordered.list == list { return ordered.streams }
        return StreamListRules.sort(all, by: sort, quality: quality, provider: provider, instantOnly: instantOnly)
    }

    /** Which streams are listed, and how */
    private var list: Int {
        var hash = Hasher()
        hash.combine(choices?.videoId)
        for s in all {
            hash.combine(s.play)
            hash.combine(s.instant)
            hash.combine(s.veraRank)
        }
        hash.combine(sort)
        hash.combine(quality)
        hash.combine(provider)
        hash.combine(instantOnly)
        return hash.finalize()
    }

    var body: some View {
        VeraSheet(title: heading, meta: subheading, detents: [.fraction(0.86), .large], done: false) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: VeraSpace.sm) {
                    if let badge { releaseNotice(badge) }
                    if let best = choices?.picked {
                        pickCard(best)
                    }
                    if all.count > 1 || quality != nil {
                        filters
                    }
                    ForEach(shown) { s in
                        row(s, picked: s.index == choices?.pick)
                    }
                    status
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.bottom, VeraSpace.section)
            }
            .fitsSheet()
        }
        .task(id: list) {
            let list = self.list, all = self.all
            guard VeraShared.shared.isHere, !all.isEmpty else { return }
            let answer = await VeraShared.shared.sorted(all, by: sort, quality: quality, provider: provider, ready: instantOnly)
            // (it gives back what it was given when it has no answer: the page's own order stays then)
            if !Task.isCancelled, answer.map(\.index) != all.map(\.index) { ordered = (list, answer) }
        }
    }

    private func releaseNotice(_ badge: ReleaseBadge) -> some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.control)
        let ink = badge.warns ? Dx.warn : Dx.text
        let bg = badge.warns ? Dx.warn.opacity(0.14) : Dx.raised
        let stroke = badge.warns ? Dx.warn.opacity(0.36) : Dx.border
        return Text(badge.detail)
            .veraFont(.meta)
            .foregroundStyle(ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(VeraSpace.md)
            .background(bg, in: shape)
            .overlay(shape.strokeBorder(stroke))
            .padding(.top, VeraSpace.xs)
    }

    private func pickCard(_ best: StreamOption) -> some View {
        let headingText: String = downloading
            ? "Download the best stream"
            : (choices?.sameAsLastTime == true ? "Play · same as last time" : "Play the best stream")
        return Button {
            VeraHaptics.tick()
            onPlay(best, downloading ? .download : .player)
        } label: {
            HStack(spacing: VeraSpace.md) {
                Image(systemName: downloading ? "arrow.down" : "play.fill")
                    .font(.system(size: VeraSize.icon, weight: .semibold))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text(headingText).veraFont(.control)
                    Text([best.label, best.provider, best.sizeText].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                        .veraFont(.meta)
                        .opacity(0.72)
                        .lineLimit(1)
                    if !best.filename.isEmpty {
                        Text(best.filename)
                            .veraFont(.meta)
                            .opacity(0.6)
                            .lineLimit(2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if best.instant {
                    Image(systemName: "bolt.fill")
                        .foregroundStyle(Dx.ok)
                        .accessibilityLabel("Instant")
                }
            }
            .padding(VeraSpace.lg)
            .foregroundStyle(Dx.ink)
            .background(Dx.ivory, in: RoundedRectangle(cornerRadius: VeraRadius.control))
        }
        .buttonStyle(VeraPressStyle(scale: 0.97))
        .padding(.top, VeraSpace.sm)
    }

    private var filters: some View {
        let qualities = StreamListRules.qualities(all)
        let providers = StreamListRules.providers(all)
        return ScrollView(.horizontal) {
            HStack(spacing: VeraSpace.sm) {
                Menu {
                    Picker("Sort", selection: $sort) {
                        ForEach(StreamOrder.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                } label: {
                    ChipFace(text: sort.label, tail: .menu)
                }

                if qualities.count > 1 || quality != nil {
                    Menu {
                        Picker("Quality", selection: $quality) {
                            Text("Any quality").tag(String?.none)
                            ForEach(qualities, id: \.self) { Text($0).tag(String?.some($0)) }
                        }
                    } label: {
                        ChipFace(text: quality ?? "Any quality", on: quality != nil, tail: .menu)
                    }
                }

                if providers.count > 1 {
                    Menu {
                        Picker("Source", selection: $provider) {
                            Text("Any source").tag(String?.none)
                            ForEach(providers, id: \.self) { Text($0).tag(String?.some($0)) }
                        }
                    } label: {
                        ChipFace(text: provider ?? "Any source", on: provider != nil, tail: .menu)
                    }
                }

                if all.contains(where: \.instant) && all.contains(where: { !$0.instant }) {
                    Chip(text: "Instant only", on: instantOnly) { instantOnly.toggle() }
                }
            }
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
    }

    private func row(_ s: StreamOption, picked: Bool) -> some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.control)
        let sourceLine = (s.provider == s.site ? [s.provider] : [s.provider, s.site]).filter { !$0.isEmpty }.joined(separator: " · ")
        let facts = StreamListRules.facts(s)

        return ZStack(alignment: .topTrailing) {
            Button {
                VeraHaptics.tick()
                onPlay(s, downloading ? .download : .player)
            } label: {
                VStack(alignment: .leading, spacing: VeraSpace.sm) {
                    HStack(spacing: VeraSpace.xs) {
                        Badge(text: s.quality, tone: .filled)
                        if s.dv { Badge(text: "DOLBY VISION") } else if s.hdr { Badge(text: "HDR") }
                        if !s.source.isEmpty && s.source != "Other" {
                            Badge(text: s.source.uppercased(), tone: s.source == "CAM" ? .danger : .plain)
                        }
                        if !s.codec.isEmpty { Badge(text: s.codec) }
                        if s.clip { Badge(text: "CLIP", tone: .danger) }
                        if s.veraPrefer { Badge(text: "PREFERRED", tone: .warn) }
                        Spacer(minLength: 0)
                        if s.instant { Badge(text: "INSTANT", tone: .ok) }
                        else if s.pending { Badge(text: "NOT CACHED", tone: .warn) }
                        else if s.torrent { Badge(text: "TORRENT", tone: .quiet) }
                        // Reserve space for the top-trailing ⋮ menu button
                        Spacer().frame(width: 28)
                    }
                    if !s.filename.isEmpty {
                        Text(s.filename)
                            .veraFont(.small)
                            .foregroundStyle(Dx.text)
                            .lineLimit(3)
                            .multilineTextAlignment(.leading)
                    }
                    if !sourceLine.isEmpty {
                        Text(sourceLine)
                            .veraFont(s.filename.isEmpty ? .card : .label)
                            .foregroundStyle(s.filename.isEmpty ? Dx.text : Dx.secondary)
                            .lineLimit(1)
                    }
                    if !facts.isEmpty {
                        Text(facts.joined(separator: " · "))
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)
                            .lineLimit(2)
                    }
                    if s.lesser {
                        Text("Upscaled, high frame rate or 3D: may not look as good as it says")
                            .veraFont(.meta)
                            .foregroundStyle(Dx.quiet)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(VeraSpace.md)
                .background(Dx.raised, in: shape)
                .overlay(shape.strokeBorder(picked ? Dx.accent : Dx.hairline, lineWidth: picked ? 1.5 : 1))
                .contentShape(shape)
            }
            .buttonStyle(VeraPressStyle(scale: 0.98))
            .holdMenu(s.quality, meta: [s.provider, s.sizeText].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")) {
                streamMenuItems(s)
            }

            Menu {
                streamMenuItems(s)
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Dx.muted)
                    .frame(width: VeraSize.touch, height: VeraSize.touch)
                    .contentShape(.circle)
            }
            // (which stream it's for: every row has this button)
            .accessibilityLabel(["More ways to play", s.quality, s.provider, s.sizeText].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", "))
        }
    }

    @ViewBuilder
    private func streamMenuItems(_ s: StreamOption) -> some View {
        Button { onPlay(s, .player) } label: { Label("Play", systemImage: "play.fill") }
        if stremio.viewer?.kids == false {
            Button { onPlay(s, .otherApp) } label: { Label("Play with external player", systemImage: "arrow.up.forward.app") }
            Button { onPlay(s, .download) } label: { Label("Download", systemImage: "arrow.down.circle") }
        }
        if let onWrong, StreamListRules.canHideFile(s) {
            Divider()
            Button(role: .destructive) {
                Task {
                    switch await onWrong(s) {
                    case .done: stremio.show("Hidden. Undo in Settings → Streams → Hide streams with")
                    case .failed: stremio.show("Couldn't hide this file. Check Hide streams with for space.")
                    case .gone: break
                    }
                }
            } label: {
                Label("Wrong video", systemImage: "eye.slash")
            }
        }
        if !s.filename.isEmpty {
            Divider()
            Button { UIPasteboard.general.string = s.filename } label: { Label("Copy file name", systemImage: "doc.on.doc") }
        }
    }

    @ViewBuilder
    private var status: some View {
        if failed {
            ReachFailure(
                title: "Couldn't load the streams",
                text: "Your addons may still have this one. Check your connection, then try again.",
                retry: onRetry
            )
        } else if choices == nil || choices?.settled == false {
            Loading(text: all.isEmpty ? "Finding streams…" : "More addons answering…")
        } else if all.isEmpty {
            if badge == nil {
                EmptyState(symbol: "play.slash", title: "No streams", text: "Your addons may not have this one yet.")
            }
        } else if shown.isEmpty {
            Text("Nothing matches those filters.")
                .veraFont(.small)
                .foregroundStyle(Dx.muted)
                .padding()
        }
    }
}
