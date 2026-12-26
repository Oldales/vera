import PhotosUI
import SwiftUI
import UIKit

/**
 * Choosing a profile picture, show/anime character avatar (`VeraShared` / `phone.veraAvatarShows`),
 * illustrated avatar, colour/emoji tile, or photo from the device's library (matches Android's `VeraAvatarChooser.kt`).
 */
struct PictureChooserView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    var profileId: String
    var profileName: String
    var profiles: ProfilesData
    var currentColour: String?
    var currentIcon: String?
    var sessionGeneration: Int
    var sessionViewerTag: String?
    var onPick: (ProfilePick) -> Void

    private enum Tab: String, CaseIterable, Identifiable {
        case stremio = "Stremio"
        case shows = "Shows"
        case illustrated = "Illustrated"
        case colour = "Colour"
        var id: String { rawValue }
    }

    @State private var selectedTab: Tab
    @State private var query = ""
    @State private var watchedShows: [AvatarShow]?
    @State private var shownCount = 6
    @State private var searchResults: [AvatarShow]?
    @State private var searching = false
    @State private var searchProblem: String?
    @State private var searchTask: Task<Void, Never>?
    @State private var illustrated: [String] = []
    @State private var loadingIllustrated = false
    @State private var pickedPhoto: PhotosPickerItem?
    @State private var loadingPhoto = false
    @State private var photoProblem: String?
    @State private var chosenColour: String
    @State private var chosenIcon: String?
    @State private var chooserActive = true
    @State private var photoTask: Task<Void, Never>?

    private var tabs: [Tab] {
        var list: [Tab] = []
        if !profiles.avatars.isEmpty { list.append(.stremio) }
        list.append(.shows)
        list.append(.illustrated)
        list.append(.colour)
        return list
    }

    private var colourPalette: [String] {
        profiles.colours.isEmpty ? ProfilePolicy.fallbackColours : profiles.colours
    }

    private var picturePalette: [String] {
        profiles.pictures.isEmpty ? ProfilePolicy.fallbackPictures : profiles.pictures
    }

    init(
        profileId: String,
        profileName: String,
        profiles: ProfilesData,
        currentColour: String?,
        currentIcon: String?,
        sessionGeneration: Int,
        sessionViewerTag: String?,
        onPick: @escaping (ProfilePick) -> Void
    ) {
        self.profileId = profileId
        self.profileName = profileName
        self.profiles = profiles
        self.currentColour = currentColour
        self.currentIcon = currentIcon
        self.sessionGeneration = sessionGeneration
        self.sessionViewerTag = sessionViewerTag
        self.onPick = onPick
        let initialTab: Tab = !profiles.avatars.isEmpty ? .stremio : .shows
        _selectedTab = State(initialValue: initialTab)
        let palette = profiles.colours.isEmpty ? ProfilePolicy.fallbackColours : profiles.colours
        _chosenColour = State(initialValue: currentColour ?? palette.first ?? "#e5a93c")
        _chosenIcon = State(initialValue: currentIcon)
    }

    var body: some View {
        VeraSheet(title: "Choose a picture", detents: [.large], done: true) {
            VStack(spacing: 0) {
                ChipRow {
                    ForEach(tabs) { tab in
                        Chip(text: tab.rawValue, on: selectedTab == tab) {
                            selectedTab = tab
                        }
                    }
                }
                .padding(.top, VeraSpace.xs)
                .padding(.bottom, VeraSpace.sm)

                Divider().overlay(Dx.hairline)

                ScrollView {
                    switch selectedTab {
                    case .stremio:
                        stremioGrid
                    case .shows:
                        showsTab
                    case .illustrated:
                        illustratedGrid
                    case .colour:
                        colourAndEmojiPicker
                    }
                }
            }
            .task {
                let gen = sessionGeneration
                let whoTag = sessionViewerTag
                guard stremio.sameProfileSession(gen, viewerTag: whoTag) else {
                    dismiss()
                    return
                }
                loadingIllustrated = true
                async let showsLoad = stremio.veraAvatarShows(viewerId: profileId, expectedGeneration: gen, expectedViewerTag: whoTag)
                async let illustratedLoad = stremio.veraIllustrated(expectedGeneration: gen, expectedViewerTag: whoTag)
                let (loadedShows, loadedIllustrated) = await (showsLoad, illustratedLoad)
                guard chooserActive, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
                watchedShows = loadedShows ?? []
                illustrated = loadedIllustrated
                loadingIllustrated = false
            }
            .onChange(of: stremio.profilesLane.generation) { _, _ in dismiss() }
            .onChange(of: stremio.veraTag(stremio.viewer)) { _, _ in dismiss() }
            .onChange(of: pickedPhoto) { _, item in
                guard let item else { return }
                pickedPhoto = nil
                photoTask?.cancel()
                photoTask = Task { await handlePickedPhoto(item) }
            }
            .onDisappear {
                chooserActive = false
                searchTask?.cancel()
                searchTask = nil
                photoTask?.cancel()
                photoTask = nil
            }
        }
    }

    // MARK: - Shows & Photo Tab (matches Android VeraAvatarChooser.Shows)

    private var showsTab: some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            showSearchBar

            photoBar
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.xs)

            if let photoProblem {
                chooserNote(photoProblem, danger: true)
            }
            if let searchProblem {
                chooserNote(searchProblem, danger: true)
            }

            if searching {
                chooserNote("Searching…")
            } else if let found = searchResults {
                if found.isEmpty {
                    chooserNote("Nothing found.")
                } else {
                    ForEach(found) { show in
                        AvatarCharacterRow(
                            show: show,
                            sessionGeneration: sessionGeneration,
                            sessionViewerTag: sessionViewerTag
                        ) { url in
                            pickImage(url)
                        }
                    }
                }
            } else if let shows = watchedShows {
                if shows.isEmpty {
                    chooserNote("No series or anime watched on this profile yet. Search a show above.")
                } else {
                    ForEach(Array(shows.prefix(shownCount))) { show in
                        AvatarCharacterRow(
                            show: show,
                            sessionGeneration: sessionGeneration,
                            sessionViewerTag: sessionViewerTag
                        ) { url in
                            pickImage(url)
                        }
                    }
                    if shows.count > shownCount {
                        Button("More shows") {
                            VeraHaptics.tick()
                            shownCount += 6
                        }
                        .veraFont(.label)
                        .foregroundStyle(Dx.ivory)
                        .frame(minHeight: VeraSize.touch)
                        .padding(.horizontal, VeraSpace.gutter)
                        .buttonStyle(VeraPressStyle())
                    }
                }
            } else {
                chooserNote("Loading your shows…")
            }
        }
        .padding(.top, VeraSpace.sm)
        .padding(.bottom, VeraSpace.xxl)
    }

    private var showSearchBar: some View {
        HStack(spacing: VeraSpace.sm) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(Dx.muted)
                .accessibilityHidden(true)
            TextField(
                "Search a show or anime",
                text: Binding(
                    get: { query },
                    set: { next in
                        let capped = String(next.prefix(60))
                        query = capped
                        if capped.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            searchTask?.cancel()
                            searchTask = nil
                            searching = false
                            searchResults = nil
                            searchProblem = nil
                        }
                    }
                )
            )
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.search)
            .onSubmit { runSearch() }
            .accessibilityLabel("Search a show or anime")
            if !query.isEmpty {
                Button {
                    query = ""
                    searchTask?.cancel()
                    searchTask = nil
                    searching = false
                    searchResults = nil
                    searchProblem = nil
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 16))
                        .foregroundStyle(Dx.muted)
                        .frame(width: VeraSize.touch, height: VeraSize.touch)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .veraField()
        .padding(.horizontal, VeraSpace.gutter)
    }

    private var photoBar: some View {
        HStack {
            PhotosPicker(selection: $pickedPhoto, matching: .images, photoLibrary: .shared()) {
                HStack(spacing: VeraSpace.sm) {
                    if loadingPhoto {
                        ProgressView().tint(Dx.text)
                    } else {
                        Image(systemName: "photo")
                            .font(.system(size: 15, weight: .semibold))
                            .accessibilityHidden(true)
                    }
                    Text(loadingPhoto ? "Preparing photo…" : "Use your own photo")
                        .veraFont(.label)
                }
                .foregroundStyle(Dx.text)
                .padding(.horizontal, VeraSpace.lg)
                .frame(minHeight: VeraSize.touch)
                .background(Dx.raised, in: .capsule)
                .overlay(Capsule().strokeBorder(Dx.border))
                .contentShape(.capsule)
            }
            .disabled(loadingPhoto)
            .accessibilityLabel("Use your own photo")
            Spacer()
        }
    }

    private func chooserNote(_ text: String, danger: Bool = false) -> some View {
        Text(text)
            .veraFont(.small)
            .foregroundStyle(danger ? Dx.danger : Dx.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.xs)
    }

    private func runSearch() {
        searchTask?.cancel()
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !term.isEmpty else {
            searching = false
            searchResults = nil
            searchProblem = nil
            return
        }
        let gen = sessionGeneration
        let whoTag = sessionViewerTag
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        searching = true
        searchProblem = nil
        searchTask = Task {
            let found = await stremio.veraAvatarSearch(term, expectedGeneration: gen, expectedViewerTag: whoTag)
            guard chooserActive, !Task.isCancelled, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            guard query.trimmingCharacters(in: .whitespacesAndNewlines) == term else { return }
            searching = false
            if let found {
                searchProblem = nil
                searchResults = found
            } else {
                searchResults = nil
                searchProblem = "Couldn't search right now."
            }
        }
    }

    // MARK: - Stremio & Illustrated Tabs

    private var stremioGrid: some View {
        VStack(alignment: .leading, spacing: VeraSpace.md) {
            LazyVGrid(
                columns: [GridItem(.adaptive(minimum: 76, maximum: 92), spacing: VeraSpace.md)],
                spacing: VeraSpace.md
            ) {
                ForEach(Array(profiles.avatars.enumerated()), id: \.offset) { index, rawURL in
                    AvatarPictureTile(urlString: rawURL, name: nil, label: "Stremio picture \(index + 1)") {
                        pickImage(rawURL)
                    }
                }
            }
            Text(
                profiles.canManage
                    ? "Stremio's own: this profile shows it in Stremio's apps too."
                    : "Shows in Vera. Stremio's own apps keep the picture the main profile set."
            )
            .veraFont(.small)
            .foregroundStyle(Dx.muted)
        }
        .padding(VeraSpace.gutter)
    }

    private var illustratedGrid: some View {
        VStack(alignment: .leading, spacing: VeraSpace.md) {
            if loadingIllustrated && illustrated.isEmpty {
                Loading(text: "Loading pictures…")
            } else if illustrated.isEmpty {
                EmptyState(
                    symbol: "photo.on.rectangle.angled",
                    title: "No illustrated pictures",
                    text: "Pick a colour and emoji, or use your own photo instead."
                )
            } else {
                LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: 76, maximum: 92), spacing: VeraSpace.md)],
                    spacing: VeraSpace.md
                ) {
                    ForEach(Array(illustrated.enumerated()), id: \.offset) { index, rawURL in
                        AvatarPictureTile(urlString: rawURL, name: nil, label: "Illustrated picture \(index + 1)") {
                            pickImage(rawURL)
                        }
                    }
                }
            }
        }
        .padding(VeraSpace.gutter)
    }

    private func pickImage(_ url: String) {
        guard chooserActive, stremio.sameProfileSession(sessionGeneration, viewerTag: sessionViewerTag) else { return }
        VeraHaptics.tick()
        onPick(.image(url))
        dismiss()
    }

    // MARK: - Colour & Emoji Tab

    private var colourAndEmojiPicker: some View {
        VStack(alignment: .leading, spacing: VeraSpace.xl) {
            HStack {
                Spacer()
                ProfileAvatarView(
                    name: profileName,
                    colour: chosenColour,
                    icon: chosenIcon,
                    image: nil,
                    size: 104,
                    radius: 104 / 5
                )
                Spacer()
            }
            .padding(.top, VeraSpace.xs)

            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                Text("COLOUR")
                    .veraFont(.label)
                    .foregroundStyle(Dx.muted)
                    .accessibilityAddTraits(.isHeader)
                LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: 48, maximum: 56), spacing: VeraSpace.md)],
                    spacing: VeraSpace.md
                ) {
                    ForEach(colourPalette, id: \.self) { hex in
                        let selected = chosenColour.caseInsensitiveCompare(hex) == .orderedSame
                        Button {
                            VeraHaptics.tick()
                            chosenColour = hex
                        } label: {
                            ZStack {
                                ViewerFace(viewer: Viewer(id: "", name: "", rgb: veraHex(hex)), size: 44)
                                    .overlay(Circle().strokeBorder(selected ? Dx.ivory : Dx.border, lineWidth: selected ? 3 : 1))
                                if selected {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 16, weight: .bold))
                                        .foregroundStyle(Dx.ink(on: veraHex(hex) ?? VeraAccent.shared.rgb))
                                        .accessibilityHidden(true)
                                }
                            }
                            .frame(width: VeraSize.touch + 4, height: VeraSize.touch + 4)
                            .contentShape(.circle)
                        }
                        .buttonStyle(VeraPressStyle())
                        .accessibilityLabel("Colour \(hex)")
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
            }

            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                HStack {
                    Text("EMOJI")
                        .veraFont(.label)
                        .foregroundStyle(Dx.muted)
                        .accessibilityAddTraits(.isHeader)
                    Spacer()
                    if chosenIcon != nil {
                        Button("Use initial") {
                            VeraHaptics.tick()
                            chosenIcon = nil
                        }
                        .veraFont(.label)
                        .foregroundStyle(Dx.ivory)
                        .frame(minHeight: VeraSize.touch)
                    }
                }
                LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: 48, maximum: 56), spacing: VeraSpace.sm)],
                    spacing: VeraSpace.sm
                ) {
                    ForEach(picturePalette, id: \.self) { emoji in
                        let selected = chosenIcon == emoji
                        let shape = RoundedRectangle(cornerRadius: VeraRadius.control)
                        Button {
                            VeraHaptics.tick()
                            chosenIcon = selected ? nil : emoji
                        } label: {
                            Text(emoji)
                                .veraFont(.editorial)
                                .frame(width: 48, height: 48)
                                .background(selected ? Dx.fillStrong : Dx.raised, in: shape)
                                .overlay(shape.strokeBorder(selected ? Dx.ivory : Dx.border, lineWidth: selected ? 2 : 1))
                        }
                        .buttonStyle(VeraPressStyle())
                        .accessibilityLabel("Emoji \(emoji)")
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
            }

            VeraButton(label: "Use this picture", kind: .primary, wide: true) {
                guard chooserActive, stremio.sameProfileSession(sessionGeneration, viewerTag: sessionViewerTag) else { return }
                onPick(.tile(colour: chosenColour, icon: chosenIcon))
                dismiss()
            }
        }
        .padding(VeraSpace.gutter)
    }

    // MARK: - Photo Library Encoding

    private func handlePickedPhoto(_ item: PhotosPickerItem) async {
        let gen = sessionGeneration
        let whoTag = sessionViewerTag
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        photoProblem = nil
        loadingPhoto = true
        let data = try? await item.loadTransferable(type: Data.self)
        let encoded: String? = await Task.detached(priority: .userInitiated) {
            guard let data, let image = UIImage(data: data) else { return nil }
            return ProfilePolicy.encodeProfilePhoto(image)
        }.value
        guard chooserActive, !Task.isCancelled, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        loadingPhoto = false
        if let encoded {
            onPick(.photo(encoded))
            dismiss()
        } else {
            photoProblem = "Couldn't read that photo. Try another."
        }
    }
}

// MARK: - Character Row & Paced-Retry Avatar Tile

/** One show's character avatars in a horizontal row, loaded lazily as shown */
private struct AvatarCharacterRow: View {
    @Environment(Stremio.self) private var stremio

    var show: AvatarShow
    var sessionGeneration: Int
    var sessionViewerTag: String?
    var onPick: (String) -> Void

    @State private var faces: [AvatarFace]?
    @State private var failed = false

    var body: some View {
        Group {
            if let faces, faces.isEmpty {
                EmptyView()
            } else {
                VStack(alignment: .leading, spacing: VeraSpace.xs) {
                    Text(show.name)
                        .veraFont(.control)
                        .foregroundStyle(Dx.text)
                        .lineLimit(1)
                        .padding(.horizontal, VeraSpace.gutter)
                        .padding(.top, VeraSpace.md)
                        .accessibilityAddTraits(.isHeader)

                    if failed {
                        Text("Couldn't load the characters.")
                            .veraFont(.small)
                            .foregroundStyle(Dx.muted)
                            .padding(.horizontal, VeraSpace.gutter)
                            .padding(.vertical, VeraSpace.xs)
                    } else if let faces {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(alignment: .top, spacing: VeraSpace.md) {
                                ForEach(faces) { face in
                                    AvatarPictureTile(urlString: face.picture, name: face.name, label: face.name) {
                                        onPick(face.picture)
                                    }
                                }
                            }
                            .padding(.horizontal, VeraSpace.gutter)
                            .padding(.vertical, VeraSpace.xs)
                        }
                    } else {
                        Text("Loading…")
                            .veraFont(.small)
                            .foregroundStyle(Dx.muted)
                            .padding(.horizontal, VeraSpace.gutter)
                            .padding(.vertical, VeraSpace.xs)
                    }
                }
            }
        }
        .task(id: show.key) {
            faces = nil
            failed = false
            let loaded = await stremio.veraAvatarFaces(show, expectedGeneration: sessionGeneration, expectedViewerTag: sessionViewerTag)
            guard !Task.isCancelled, stremio.sameProfileSession(sessionGeneration, viewerTag: sessionViewerTag) else { return }
            if let loaded {
                failed = false
                faces = loaded
            } else {
                failed = true
            }
        }
    }
}

/**
 * One 80×80 avatar tile with automatic paced backoff retries (`AvatarTileRetry`, `AvatarTilePacer`) for rate-limited
 * hosts like DiceBear, a delayed spinner (>300ms), and tap-to-retry after automatic retries are exhausted.
 */
private struct AvatarPictureTile: View {
    var urlString: String
    var name: String?
    var label: String
    var onPick: () -> Void

    @State private var state = AvatarTileState()
    @State private var image: UIImage?
    @State private var slow = false

    private var url: URL? { URL(string: urlString) }

    var body: some View {
        let isFailed = state.phase == .failed
        Button {
            if AvatarTileRetry.tapPicks(state) {
                onPick()
            } else {
                VeraHaptics.tick()
                state = AvatarTileRetry.tapped(state)
            }
        } label: {
            VStack(spacing: VeraSpace.xs) {
                ZStack {
                    if let image {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFill()
                            .frame(width: 80, height: 80, alignment: .top)
                    } else {
                        Rectangle().fill(Dx.placeholder)
                    }

                    if isFailed {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundStyle(Dx.muted)
                            .accessibilityHidden(true)
                    } else if image == nil && (state.phase == .waiting || (state.phase == .loading && slow)) {
                        ProgressView().tint(Dx.muted)
                    }
                }
                .frame(width: 80, height: 80)
                .clipShape(.rect(cornerRadius: VeraRadius.sheet))
                .overlay(RoundedRectangle(cornerRadius: VeraRadius.sheet).strokeBorder(Dx.hairline))

                if let name, !name.isEmpty {
                    Text(name)
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                        .lineLimit(1)
                        .frame(width: 80)
                }
            }
        }
        .buttonStyle(VeraPressStyle())
        .accessibilityLabel(name?.isEmpty == false ? (name ?? label) : label)
        .accessibilityValue(isFailed ? "Didn't load" : "")
        .accessibilityHint(isFailed ? "Retry" : "")
        .onChange(of: urlString) { _, _ in
            state = AvatarTileState()
            image = nil
            slow = false
        }
        .task(id: "\(urlString)#\(state.attempt)#\(state.phase)") {
            await driveLoad()
        }
    }

    private func driveLoad() async {
        switch state.phase {
        case .shown, .failed:
            return
        case .waiting:
            let nowMs = Int64(ProcessInfo.processInfo.systemUptime * 1000)
            let waitUntil = AvatarTilePacer.shared.reserve(
                nowMs: nowMs,
                earliestMs: nowMs + AvatarTileRetry.backoffMs(failures: state.failures)
            )
            let delayMs = max(0, waitUntil - nowMs)
            if delayMs > 0 {
                try? await Task.sleep(for: .milliseconds(delayMs))
            }
            guard !Task.isCancelled else { return }
            state = AvatarTileRetry.retryDue(state)
        case .loading:
            guard let url else {
                state = AvatarTileState(phase: .failed, failures: AvatarTileRetry.maxAuto + 1, attempt: state.attempt)
                return
            }
            if let hit = VeraImageCache.shared.cached(url, maxPixelSize: 384) {
                image = hit
                state = AvatarTileRetry.loaded(state)
                return
            }
            slow = false
            let slowTask = Task {
                try? await Task.sleep(for: .milliseconds(300))
                if !Task.isCancelled { slow = true }
            }
            let loaded = await VeraImageCache.shared.load(url, maxPixelSize: 384)
            slowTask.cancel()
            guard !Task.isCancelled else { return }
            if let loaded {
                image = loaded
                state = AvatarTileRetry.loaded(state)
            } else {
                state = AvatarTileRetry.failed(state)
            }
        }
    }
}
