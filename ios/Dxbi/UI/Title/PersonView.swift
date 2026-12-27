import SwiftUI

/** Someone in a title: who they are, and what else they are in */
struct PersonView: View {
    var ref: PersonRef
    @State private var info: PersonInfo?

    var body: some View {
        TitleScopeGrid(name: ref.name, start: { await VeraShared.shared.grid(person: ref.id, name: ref.name) }) {
            TitleScopeCard(name: info?.name ?? ref.name, lines: info.map(Self.lines) ?? [], story: info?.bio) {
                ZStack {
                    Text(TitleWords.initials(ref.name)).veraFont(.header).foregroundStyle(Dx.muted)
                    if let photo = info?.photo, let url = URL(string: photo) { Art(url: url, maxPixelSize: 384) }
                }
                .frame(width: 58, height: 58)
                .background(Dx.raised, in: .circle)
                .clipShape(.circle)
                .accessibilityHidden(true)
            }
        }
        .task { if info == nil { info = await VeraShared.shared.person(ref) } }
    }

    /** "Born Apr 2, 1987 · Lyon, France", and what they're known for */
    static func lines(_ info: PersonInfo) -> [String] {
        let born = TitleWords.airDate(info.birthday), died = TitleWords.airDate(info.deathday)
        let life: String? = born.map { born in died.map { "\(born) – \($0)" } ?? "Born \(born)" }
        // ("Manhattan, New York City, New York, USA" is "Manhattan, USA")
        let parts = (info.place ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let place = parts.count > 2 ? "\(parts[0]), \(parts[parts.count - 1])" : parts.joined(separator: ", ")
        let first = [life, place].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        return [first, info.department.isEmpty ? "" : "Known for: \(info.department)"].filter { !$0.isEmpty }
    }
}

extension PersonRef {
    /** Someone Search found. Without a TMDB id the engine looks for them by their name */
    init(_ found: SearchPersonShortcut) { self.init(name: found.name, id: found.tmdbId) }
}
