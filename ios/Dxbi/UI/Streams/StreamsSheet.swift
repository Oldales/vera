import SwiftUI

/**
 * The streams for one film or episode, as dx.bi's stream list shows them: dx.bi's pick at the top
 * (what you chose last time, else the best that's ready), then every stream with its file name,
 * quality, HDR, source, codec, languages, size and seeds, to filter and sort.
 */
struct StreamsSheet: View {
    @Environment(Stremio.self) private var stremio
    var choices: StreamChoices?
    var heading: String
    var subheading: String?
    var onPlay: (StreamOption, Stremio.Target) -> Void

    private enum Sort: String, CaseIterable {
        case best = "Best Quality", seeds = "Most Seeds", largest = "Largest First", smallest = "Smallest First", addon = "Addon Order"
    }

    @State private var sort = Sort.best
    @State private var quality: String?
    @State private var provider: String?
    @State private var instantOnly = false
    @State private var tall: CGFloat?

    private var all: [StreamOption] { choices?.items ?? [] }

    private var shown: [StreamOption] {
        let kept = all.filter { (quality == nil || $0.quality == quality) && (provider == nil || $0.provider == provider) && (!instantOnly || $0.instant) }
        switch sort {
        case .best: return kept.sorted(by: StreamOption.best)
        case .seeds: return kept.sorted { $0.seeds > $1.seeds }
        case .largest: return kept.sorted { $0.size > $1.size }
        case .smallest: return kept.sorted { ($0.size > 0 ? $0.size : .infinity) < ($1.size > 0 ? $1.size : .infinity) }
        case .addon: return kept
        }
    }

    var body: some View {
        VeraSheet(title: heading, meta: subheading, done: false, contentHeight: tall) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: VeraSpace.sm) {
                    if let best = choices?.picked { pick(best) }
                    if all.count > 1 { filters }
                    ForEach(shown) { s in row(s, picked: s.index == choices?.pick) }
                    status
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.bottom, VeraSpace.section)
            }
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, height in
                guard height > 0 else { return }
                // (only grow while open so filtering or lazy estimates don't jump the sheet smaller)
                let next = max(tall ?? 0, ceil(height))
                if next - (tall ?? 0) >= 2 { tall = next }
            }
        }
    }

    private func pick(_ best: StreamOption) -> some View {
        Button { onPlay(best, .player) } label: {
            HStack(spacing: VeraSpace.md) {
                Image(systemName: "play.fill").font(.system(size: VeraSize.icon))
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text(choices?.sameAsLastTime == true ? "Play · Same as Last Time" : "Play the Best Stream").veraFont(.control)
                    Text([best.label, best.provider, best.sizeText].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                        .veraFont(.meta).lineLimit(1)
                    if !best.filename.isEmpty { Text(best.filename).veraFont(.meta).lineLimit(2) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if best.instant { Image(systemName: "bolt.fill").accessibilityLabel("Instant") }
            }
            .padding(VeraSpace.lg)
            .foregroundStyle(Dx.ink)
            .background(Dx.ivory, in: .rect(cornerRadius: VeraRadius.control))
        }
        .buttonStyle(VeraPressStyle())
        .padding(.top, VeraSpace.sm)
    }

    private var filters: some View {
        var qualityRes: [String: Int] = [:]
        var providerSet = Set<String>()
        for s in all {
            if qualityRes[s.quality] == nil { qualityRes[s.quality] = s.res }
            if !s.provider.isEmpty { providerSet.insert(s.provider) }
        }
        let qualities = qualityRes.keys.sorted { (qualityRes[$0] ?? 0) > (qualityRes[$1] ?? 0) }
        let providers = providerSet.sorted()
        return ScrollView(.horizontal) {
            HStack(spacing: VeraSpace.sm) {
                Menu {
                    Picker("Sort", selection: $sort) { ForEach(Sort.allCases, id: \.self) { Text($0.rawValue).tag($0) } }
                } label: { ChipFace(text: sort.rawValue, tail: .menu) }
                if qualities.count > 1 {
                    Menu {
                        Picker("Quality", selection: $quality) {
                            Text("Any Quality").tag(String?.none)
                            ForEach(qualities, id: \.self) { Text($0).tag(String?.some($0)) }
                        }
                    } label: { ChipFace(text: quality ?? "Any Quality", on: quality != nil, tail: .menu) }
                }
                if providers.count > 1 {
                    Menu {
                        Picker("Source", selection: $provider) {
                            Text("Any Source").tag(String?.none)
                            ForEach(providers, id: \.self) { Text($0).tag(String?.some($0)) }
                        }
                    } label: { ChipFace(text: provider ?? "Any Source", on: provider != nil, tail: .menu) }
                }
                if all.contains(where: \.instant) && all.contains(where: { !$0.instant }) {
                    Chip(text: "Instant Only", on: instantOnly) { instantOnly.toggle() }
                }
            }
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
    }

    private func row(_ s: StreamOption, picked: Bool) -> some View {
        Button { onPlay(s, .player) } label: {
            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                HStack(spacing: VeraSpace.xs) {
                    Badge(text: s.quality, tone: .filled)
                    if s.dv { Badge(text: "DOLBY VISION") } else if s.hdr { Badge(text: "HDR") }
                    if !s.source.isEmpty && s.source != "Other" { Badge(text: s.source.uppercased(), tone: s.source == "CAM" ? .danger : .plain) }
                    if !s.codec.isEmpty { Badge(text: s.codec) }
                    Spacer(minLength: 0)
                    if s.instant { Badge(text: "INSTANT", tone: .ok) }
                    else if s.pending { Badge(text: "NOT CACHED", tone: .warn) }
                    else if s.torrent { Badge(text: "TORRENT", tone: .quiet) }
                }
                // the file name, always: it says what the stream really is
                if !s.filename.isEmpty {
                    Text(s.filename).veraFont(.small).foregroundStyle(Dx.text).lineLimit(3).multilineTextAlignment(.leading)
                }
                Text(Array(Set([s.provider, s.site])).filter { !$0.isEmpty }.sorted().joined(separator: " · "))
                    .veraFont(s.filename.isEmpty ? .card : .label)
                    .foregroundStyle(s.filename.isEmpty ? Dx.text : Dx.secondary)
                    .lineLimit(1)
                let facts = [s.sizeText, s.seeds >= 0 ? "\(s.seeds) seeds" : nil, s.langs.filter { !$0.hasPrefix("Not listed") }.joined(separator: ", ").ifEmpty("-"), s.addon != s.provider ? s.addon : nil]
                    .compactMap { $0 }.filter { !$0.isEmpty && $0 != "-" }
                if !facts.isEmpty { Text(facts.joined(separator: " · ")).veraFont(.meta).foregroundStyle(Dx.muted).lineLimit(2) }
                if s.lesser { Text("Upscaled, high frame rate or 3D: may not look as good as it says").veraFont(.meta).foregroundStyle(Dx.quiet) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(VeraSpace.md)
            .background(Dx.raised)
            .veraCard(VeraRadius.control, picked: picked)
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
        .holdMenu(s.quality, meta: [s.provider, s.sizeText].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")) {
            Button { onPlay(s, .player) } label: { Label("Play", systemImage: "play.fill") }
            if stremio.viewer?.kids == false {
                Button { onPlay(s, .otherApp) } label: { Label("Play with External Player", systemImage: "arrow.up.forward.app") }
                Button { onPlay(s, .download) } label: { Label("Download", systemImage: "arrow.down.circle") }
            }
            if !s.filename.isEmpty { Button { UIPasteboard.general.string = s.filename } label: { Label("Copy File Name", systemImage: "doc.on.doc") } }
        }
    }

    @ViewBuilder
    private var status: some View {
        if choices == nil || choices?.settled == false {
            Loading(text: all.isEmpty ? "Finding streams…" : "More addons answering…")
        } else if all.isEmpty {
            EmptyState(symbol: "play.slash", title: "No Streams", text: "Your addons may not have this one yet.")
        } else if shown.isEmpty {
            Text("Nothing matches those filters.").foregroundStyle(Dx.muted).padding()
        }
    }
}
