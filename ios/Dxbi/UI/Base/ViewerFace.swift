import SwiftUI
import UIKit

/** A viewer's face: their picture, else the icon or first letter they have, on their own colour */
struct ViewerFace: View {
    var viewer: Viewer
    var size: CGFloat = 40
    /** nil: a circle */
    var radius: CGFloat?

    var body: some View {
        let rgb = viewer.rgb ?? VeraAccent.shared.rgb
        Text(viewer.mark)
            .font(.custom(VeraType.screen.name, fixedSize: size * 0.42))
            .foregroundStyle(Dx.ink(on: rgb))
            .frame(width: size, height: size)
            .background(Color(hex: rgb))
            .overlay(alignment: .top) {
                if let url = viewer.picture { Art(url: url, maxPixelSize: 384, waiting: .clear).frame(width: size, height: size, alignment: .top) }
            }
            .clipShape(.rect(cornerRadius: radius ?? size / 2))
            .accessibilityHidden(true)
    }
}

extension Viewer {
    /** The same face as a picture, for the tab bar (which takes nothing else): [photo] once it's here */
    func tabIcon(_ photo: UIImage? = nil) -> UIImage {
        let size = CGSize(width: 28, height: 28)
        let rgb = rgb ?? VeraAccent.shared.rgb
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            let all = CGRect(origin: .zero, size: size)
            UIBezierPath(ovalIn: all).addClip()
            UIColor(Color(hex: rgb)).setFill()
            UIBezierPath(rect: all).fill()
            if let photo, photo.size.width > 0, photo.size.height > 0 {
                let grown = max(size.width / photo.size.width, size.height / photo.size.height)
                let drawn = CGSize(width: photo.size.width * grown, height: photo.size.height * grown)
                photo.draw(in: CGRect(x: (size.width - drawn.width) / 2, y: 0, width: drawn.width, height: drawn.height))
            } else {
                let text = NSAttributedString(string: mark, attributes: [.font: VeraType.screen.uiFont(14), .foregroundColor: UIColor(Dx.ink(on: rgb))])
                let box = text.size()
                text.draw(at: CGPoint(x: (size.width - box.width) / 2, y: (size.height - box.height) / 2))
            }
        }
        // (its own colours, not the bar's tint)
        return image.withRenderingMode(.alwaysOriginal)
    }
}
