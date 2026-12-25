import SwiftUI

/** The picture over an empty page's words. Lane 7 draws little Lumi here; until then it's the page's own [symbol] */
struct LumiMark: View {
    var symbol: String
    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 34, weight: .medium))
            .foregroundStyle(Dx.muted)
            .frame(width: 72, height: 72)
            .background(Dx.surface, in: .circle)
            .overlay(Circle().strokeBorder(Dx.hairline))
            .accessibilityHidden(true)
    }
}
