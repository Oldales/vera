import SwiftUI

/** A production company's or a network's titles */
struct StudioView: View {
    var ref: StudioRef
    /** The list to start with (Search's studios open at Films); nil: all of theirs */
    var grid: BrowseGrid?
    @State private var info: StudioInfo?

    private var kind: TitleBrand.Kind { ref.network ? .network : .company }

    var body: some View {
        TitleScopeGrid(name: ref.name, start: { await list() }) {
            TitleScopeCard(name: info?.name ?? ref.name, lines: Self.lines(ref, info), story: info?.description) {
                // (its name is beside the tile already: a symbol until there's a logo, and as wide, so nothing moves)
                TitleBrandFace(name: ref.name, logo: info?.logo, symbol: "building.2", width: 104).accessibilityHidden(true)
            }
        }
        .task { if info == nil { info = await VeraShared.shared.studio(kind, id: ref.id, name: ref.name) } }
    }

    private func list() async -> BrowseGrid? {
        if let grid { return grid }
        return await VeraShared.shared.grid(studio: ref.id, kind, name: ref.name)
    }

    /** "Bristol, England · GB", and what the grid holds */
    static func lines(_ ref: StudioRef, _ info: StudioInfo?) -> [String] {
        let home = info?.headquarters ?? ""
        let country = info?.country.flatMap { home.localizedCaseInsensitiveContains($0) ? nil : $0 } ?? ""
        let place = [home, country].filter { !$0.isEmpty }.joined(separator: " · ")
        return [place, ref.network ? "Series on \(ref.name)" : "Films and series from \(ref.name)"].filter { !$0.isEmpty }
    }
}

extension StudioRef {
    /** The studio or network a grid of Search's is about (`SearchBrand.grid`); nil when it's about something else */
    init?(_ grid: BrowseGrid) {
        guard let base = grid.fields.object("base"), let name = base.object("brand")?.text("name") else { return nil }
        let network = base.int("network"), company = base.int("company")
        guard network > 0 || company > 0 else { return nil }
        self.init(name: name, id: network > 0 ? network : company, network: network > 0)
    }
}

/** A company's logo on its tile, all in white (many are dark), or its name, or [symbol] where the name is told already */
struct TitleBrandFace: View {
    var name: String
    var logo: String?
    var symbol: String?
    /** Always this wide; nil: as wide as what's in it */
    var width: CGFloat?

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.control)
        ZStack {
            if let logo, let url = URL(string: logo) {
                Rectangle().fill(Dx.text).mask { Art(url: url, contentMode: .fit, maxPixelSize: 384, waiting: Color.clear) }
            } else if let symbol {
                Image(systemName: symbol).font(.system(size: VeraSize.icon)).foregroundStyle(Dx.secondary)
            } else {
                Text(name.uppercased()).veraFont(.micro).foregroundStyle(Dx.text).lineLimit(1)
            }
        }
        .padding(.horizontal, VeraSpace.md)
        .padding(.vertical, VeraSpace.sm)
        .frame(minWidth: width ?? 84, maxWidth: width ?? 240)
        .fixedSize(horizontal: true, vertical: false)
        .frame(height: 40)
        .background(Dx.raised, in: shape)
        .overlay(shape.strokeBorder(Dx.borderStrong))
    }
}
