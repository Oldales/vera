import SwiftUI

/** A production company's or a network's titles */
struct StudioView: View {
    var ref: StudioRef
    @State private var info: StudioInfo?

    private var kind: TitleBrand.Kind { ref.network ? .network : .company }

    var body: some View {
        TitleScopeGrid(name: ref.name, start: { await VeraShared.shared.grid(studio: ref.id, kind, name: ref.name) }) {
            TitleScopeCard(name: info?.name ?? ref.name, lines: Self.lines(ref, info), story: info?.description) {
                TitleBrandFace(name: ref.name, logo: info?.logo, widest: 104).accessibilityHidden(true)
            }
        }
        .task { if info == nil { info = await VeraShared.shared.studio(kind, id: ref.id, name: ref.name) } }
    }

    /** "Bristol, England · GB", and what the grid holds */
    static func lines(_ ref: StudioRef, _ info: StudioInfo?) -> [String] {
        let home = info?.headquarters ?? ""
        let country = info?.country.flatMap { home.localizedCaseInsensitiveContains($0) ? nil : $0 } ?? ""
        let place = [home, country].filter { !$0.isEmpty }.joined(separator: " · ")
        return [place, ref.network ? "Series on \(ref.name)" : "Films and series from \(ref.name)"].filter { !$0.isEmpty }
    }
}

/** A company's logo on its tile, all in white (many are dark), or its name */
struct TitleBrandFace: View {
    var name: String
    var logo: String?
    var widest: CGFloat = 240

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.control)
        ZStack {
            if let logo, let url = URL(string: logo) {
                Rectangle().fill(Dx.text).mask { Art(url: url, contentMode: .fit, maxPixelSize: 384, waiting: Color.clear) }
            } else {
                // (on the narrow tile a name takes two lines, and shrinks a little before it loses letters)
                Text(name.uppercased())
                    .veraFont(.micro)
                    .foregroundStyle(Dx.text)
                    .multilineTextAlignment(.center)
                    .lineLimit(widest < 240 ? 2 : 1)
                    .minimumScaleFactor(0.75)
            }
        }
        .padding(.horizontal, VeraSpace.md)
        .padding(.vertical, widest < 240 ? VeraSpace.xs : VeraSpace.sm)
        .frame(minWidth: 84, maxWidth: widest)
        .fixedSize(horizontal: true, vertical: false)
        .frame(height: 40)
        .background(Dx.raised, in: shape)
        .overlay(shape.strokeBorder(Dx.borderStrong))
    }
}
