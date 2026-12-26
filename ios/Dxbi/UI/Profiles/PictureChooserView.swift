import PhotosUI
import SwiftUI
import UIKit

/**
 * Choosing a profile picture, colour, emoji, or photo from the device's library
 * (matches Android's `VeraAvatarChooser.kt` + colour/emoji picker; character catalog from
 * shared engine's avatar client will plug in as the "Shows" tab once PRs #98/#99/#101 land).
 */
struct PictureChooserView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    var profileName: String
    var profiles: ProfilesData
    var currentColour: String?
    var currentIcon: String?
    var onPick: (ProfilePick) -> Void

    private enum Tab: String, CaseIterable, Identifiable {
        case stremio = "Stremio"
        case illustrated = "Illustrated"
        case colour = "Colour"
        var id: String { rawValue }
    }

    @State private var selectedTab: Tab
    @State private var illustrated: [String] = []
    @State private var loadingIllustrated = false
    @State private var pickedPhoto: PhotosPickerItem?
    @State private var loadingPhoto = false
    @State private var photoProblem: String?
    @State private var chosenColour: String
    @State private var chosenIcon: String?
    @State private var sessionGeneration = 0
    @State private var sessionViewerTag: String?
    @State private var chooserActive = true
    @State private var photoTask: Task<Void, Never>?

    private var tabs: [Tab] {
        var list: [Tab] = []
        if !profiles.avatars.isEmpty { list.append(.stremio) }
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
        profileName: String,
        profiles: ProfilesData,
        currentColour: String?,
        currentIcon: String?,
        onPick: @escaping (ProfilePick) -> Void
    ) {
        self.profileName = profileName
        self.profiles = profiles
        self.currentColour = currentColour
        self.currentIcon = currentIcon
        self.onPick = onPick
        let initialTab: Tab = !profiles.avatars.isEmpty ? .stremio : .illustrated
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

                photoBar
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.bottom, VeraSpace.sm)

                if let photoProblem {
                    Text(photoProblem)
                        .veraFont(.small)
                        .foregroundStyle(Dx.danger)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, VeraSpace.gutter)
                        .padding(.bottom, VeraSpace.sm)
                }

                Divider().overlay(Dx.hairline)

                ScrollView {
                    switch selectedTab {
                    case .stremio:
                        stremioGrid
                    case .illustrated:
                        illustratedGrid
                    case .colour:
                        colourAndEmojiPicker
                    }
                }
            }
            .task {
                let gen = stremio.profilesLane.generation
                let whoTag = stremio.veraTag(stremio.viewer)
                sessionGeneration = gen
                sessionViewerTag = whoTag
                loadingIllustrated = true
                let urls = await stremio.veraIllustrated()
                guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
                illustrated = urls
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
                photoTask?.cancel()
                photoTask = nil
            }
        }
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

    private var stremioGrid: some View {
        VStack(alignment: .leading, spacing: VeraSpace.md) {
            LazyVGrid(
                columns: [GridItem(.adaptive(minimum: 76, maximum: 92), spacing: VeraSpace.md)],
                spacing: VeraSpace.md
            ) {
                ForEach(Array(profiles.avatars.enumerated()), id: \.offset) { index, rawURL in
                    pictureTile(url: rawURL, label: "Stremio picture \(index + 1)")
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
                        pictureTile(url: rawURL, label: "Illustrated picture \(index + 1)")
                    }
                }
            }
        }
        .padding(VeraSpace.gutter)
    }

    private func pictureTile(url: String, label: String) -> some View {
        Button {
            VeraHaptics.tick()
            onPick(.image(url))
            dismiss()
        } label: {
            Art(url: URL(string: url), contentMode: .fill, maxPixelSize: 384)
                .frame(width: 80, height: 80, alignment: .top)
                .clipShape(.rect(cornerRadius: VeraRadius.sheet))
                .overlay(RoundedRectangle(cornerRadius: VeraRadius.sheet).strokeBorder(Dx.hairline))
        }
        .buttonStyle(VeraPressStyle())
        .accessibilityLabel(label)
    }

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
                onPick(.tile(colour: chosenColour, icon: chosenIcon))
                dismiss()
            }
        }
        .padding(VeraSpace.gutter)
    }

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
