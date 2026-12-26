import SwiftUI
import UIKit

/**
 * A key's text field, hidden or shown. It's one UITextField for both, so Show and Hide keep the keyboard, the caret and
 * what was typed (SwiftUI has two fields for that, and changing one for the other drops all three). A shown key can be
 * edited but not copied: the recovery key has a Copy of its own, which stays on this phone and runs out.
 */
struct SecretField: UIViewRepresentable {
    @Environment(\.isEnabled) private var enabled
    /** What VoiceOver calls it */
    var label: String
    var prompt: String
    @Binding var text: String
    var shown: Bool

    func makeCoordinator() -> Coordinator { Coordinator($text) }

    func makeUIView(context: Context) -> Field {
        let field = Field()
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Coordinator.edited(_:)), for: .editingChanged)
        field.isSecureTextEntry = true
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.smartInsertDeleteType = .no
        field.returnKeyType = .done
        field.textDragInteraction?.isEnabled = false
        field.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: VeraType.body.uiFont())
        field.adjustsFontForContentSizeCategory = true
        field.textColor = UIColor(Dx.text)
        field.tintColor = UIColor(Dx.accent)
        // (as wide as the row leaves it, however long the key is: it scrolls sideways)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        return field
    }

    func updateUIView(_ field: Field, context: Context) {
        context.coordinator.text = $text
        field.attributedPlaceholder = NSAttributedString(string: prompt, attributes: [.foregroundColor: UIColor(Dx.quiet)])
        field.accessibilityLabel = label
        if field.isEnabled != enabled { field.isEnabled = enabled }
        if field.text != text { field.text = text }
        if field.isSecureTextEntry == shown { field.isSecureTextEntry = !shown }
    }

    /** [now] with [typed] in place of [range], and where the caret goes */
    static func replacing(_ now: String, _ range: NSRange, with typed: String) -> (text: String, caret: Int)? {
        guard let place = Range(range, in: now) else { return nil }
        let line = typed.filter { !$0.isNewline }
        return (now.replacingCharacters(in: place, with: line), range.location + line.utf16.count)
    }

    final class Field: UITextField {
        static let allowed: [Selector] = [
            #selector(UIResponderStandardEditActions.paste(_:)),
            #selector(UIResponderStandardEditActions.select(_:)),
            #selector(UIResponderStandardEditActions.selectAll(_:)),
            #selector(UIResponderStandardEditActions.delete(_:)),
        ]

        override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
            Self.allowed.contains(action) && super.canPerformAction(action, withSender: sender)
        }
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var text: Binding<String>

        init(_ text: Binding<String>) { self.text = text }

        @objc func edited(_ field: UITextField) { text.wrappedValue = field.text ?? "" }

        // (left to itself, a field that was just hidden wipes the whole key at the next letter)
        func textField(_ field: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
            guard field.isSecureTextEntry, let next = SecretField.replacing(field.text ?? "", range, with: string) else { return true }
            field.text = next.text
            if let caret = field.position(from: field.beginningOfDocument, offset: next.caret) {
                field.selectedTextRange = field.textRange(from: caret, to: caret)
            }
            text.wrappedValue = next.text
            return false
        }

        func textFieldShouldReturn(_ field: UITextField) -> Bool {
            field.resignFirstResponder()
            return false
        }
    }
}
