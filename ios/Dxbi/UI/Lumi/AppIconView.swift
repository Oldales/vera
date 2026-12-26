import SwiftUI

/** Which icon the app has on the Home Screen (Settings -> Look & sound -> App icon). */
struct AppIconView: View {
    @Environment(Stremio.self) private var stremio
    @State private var look = VeraLumiLook.shared
    @State private var busyId: String?

    private var selectedId: String { VeraAppIcon.resolveId(look.appIcon) }

    var body: some View {
        VeraList {
            Section {
                ForEach(VeraAppIcon.options) { option in
                    let isSelected = option.id == selectedId
                    Button {
                        select(option)
                    } label: {
                        AppIconOptionRow(
                            option: option,
                            selected: isSelected,
                            busy: busyId == option.id
                        )
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.98))
                    .disabled(busyId != nil)
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            } footer: {
                SectionNote(text: "Change Vera's Home Screen icon on this device.")
            }
        }
        .navigationTitle("App icon")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            let live = VeraAppIcon.currentSystemId()
            if live != look.appIcon {
                look.appIcon = live
            }
        }
    }

    private func select(_ option: VeraAppIcon.Option) {
        guard busyId == nil, option.id != selectedId else { return }
        VeraHaptics.tick()
        busyId = option.id
        Task {
            let ok = await VeraAppIcon.choose(option.id)
            busyId = nil
            if !ok {
                stremio.show("Couldn't change the app icon.")
            }
        }
    }
}

/** Shared row layout for `AppIconView` and unit-test visual verification sheets. */
struct AppIconOptionRow: View {
    var option: VeraAppIcon.Option
    var selected: Bool
    var busy: Bool = false

    var body: some View {
        let tile = RoundedRectangle(cornerRadius: VeraRadius.grid, style: .continuous)
        HStack(spacing: VeraSpace.md) {
            Image(option.previewAssetName)
                .resizable()
                .scaledToFill()
                .frame(width: VeraSize.touch, height: VeraSize.touch)
                .clipShape(tile)
                .overlay(tile.strokeBorder(Dx.hairline))
                .accessibilityHidden(true)

            Text(option.label)
                .veraFont(.body)
                .foregroundStyle(Dx.text)
                .multilineTextAlignment(.leading)

            Spacer(minLength: VeraSpace.sm)

            if busy {
                ProgressView().tint(Dx.muted)
            } else if selected {
                Image(systemName: "checkmark")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Dx.accent)
                    .accessibilityHidden(true)
            }
        }
        .frame(minHeight: VeraSize.button)
        .contentShape(.rect)
    }
}
