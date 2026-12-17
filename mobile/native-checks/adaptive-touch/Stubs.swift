import CoreGraphics
import Foundation

// What the replay's keyboard files name but never run here: UIKit-bound settings, the
// typing journal and the autocorrect engine stay out of the build.
nonisolated enum KoreanKeyboardExperiment {
    static var isEnabled: Bool { false }
}
nonisolated enum FrenchTyping { static let key = "\u{00B4}" }
nonisolated struct TypingJournalKeyStats {
    var count = 0
    var meanOffset: CGVector { .zero }
}
nonisolated enum KeyboardBridge { static let appGroup = "adaptive-touch-replay" }
nonisolated struct KeyboardTextTarget { var isSecureTextEntry: Bool? }
nonisolated enum TypingJournal {
    static func allows(field: KeyboardFieldKind, target: KeyboardTextTarget) -> Bool { false }
}
nonisolated enum AutocorrectEngine {
    static func currentToken(in before: String?) -> String? { nil }
}
