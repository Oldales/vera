import SwiftUI

/** Customise Home: which catalog rows show, and in what order */
struct CustomiseHomeView: View {
    @Environment(Stremio.self) private var stremio
    @State private var keys: [String] = []
    @State private var hidden: Set<String> = []

    var body: some View {
        let byKey = Dictionary(stremio.allRows.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        VeraList {
            Section {
                ForEach(keys, id: \.self) { key in
                    if let row = byKey[key] {
                        Toggle(isOn: Binding(get: { !hidden.contains(key) }, set: { on in if on { hidden.remove(key) } else { hidden.insert(key) }; save() })) {
                            VStack(alignment: .leading) {
                                Text(stremio.layout.names[key] ?? row.heading)
                                Text(row.addon).veraFont(.meta).foregroundStyle(Dx.muted)
                            }
                        }
                    }
                }
                .onMove { from, to in keys.move(fromOffsets: from, toOffset: to); save() }
                .tint(Dx.accent)
            } footer: {
                SectionNote("Drag to reorder. Vera saves this to your profile, so your other devices follow it.")
            }
        }
        .environment(\.editMode, .constant(.active))
        .navigationTitle("Customise Home")
        .onAppear {
            let all = stremio.allRows.map(\.key)
            keys = stremio.layout.order.filter(all.contains) + all.filter { !stremio.layout.order.contains($0) }
            hidden = stremio.layout.hidden
        }
    }

    private func save() {
        var layout = stremio.layout
        layout.order = keys
        layout.hidden = hidden
        stremio.saveLayout(layout)
    }
}
