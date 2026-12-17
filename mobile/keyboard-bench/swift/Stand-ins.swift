// The few keyboard types the decoders and layout name that live in UIKit files; the benchmark
// never uses them past these shapes.
import CoreGraphics

nonisolated struct TypingJournalKeyStats: Sendable {
    var count = 0
    var dx = 0.0
    var dy = 0.0
    var meanOffset: CGVector { count == 0 ? .zero : CGVector(dx: dx / Double(count), dy: dy / Double(count)) }
}

/// The benchmark types English only, never on the Korean keyboard.
nonisolated enum KoreanKeyboardExperiment {
    static var isEnabled: Bool { false }
}

/// French's apostrophe key, as `CzechTyping.swift` has it (that file also extends the UIKit engine).
nonisolated enum FrenchTyping {
    static let key = "\u{00B4}"
}
