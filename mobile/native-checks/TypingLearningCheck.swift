import Foundation

// KeyboardLanguage's layout tables read these; their real homes need UIKit and the keyboard engine.
enum KoreanKeyboardExperiment { static let isEnabled = false }
enum FrenchTyping { static let key = "\u{00B4}" }

@main
struct TypingLearningCheck {
  static func main() {
    func keep(_ word: String) -> TypingJournalCorrection {
      TypingJournalCorrection(kind: .undone, typed: "the", final: word, at: 0, language: "en")
    }
    func fix(_ typo: String, to word: String) -> TypingJournalCorrection {
      TypingJournalCorrection(kind: .picked, typed: typo, final: word, at: 0, language: "en")
    }

    // Kept twice, in any sessions: autocorrect leaves it alone and it is your own word.
    var corrections = [keep("teh"), keep("teh")]
    precondition(TypingLearning.derive(from: corrections).rejected == ["teh"])

    // One fix since then is not enough to forget it.
    corrections.append(fix("teh", to: "the"))
    precondition(TypingLearning.derive(from: corrections).rejected == ["teh"])

    // Fixed into another word twice since you last kept it: forgotten, and the fix is learned.
    corrections.append(fix("teh", to: "the"))
    var learning = TypingLearning.derive(from: corrections)
    precondition(learning.rejected.isEmpty && learning.forgotten == ["teh"])
    precondition(learning.typos == ["teh": "the"])

    // Keeping it once more takes it back, and the fix is not applied.
    corrections.append(keep("teh"))
    learning = TypingLearning.derive(from: corrections)
    precondition(learning.rejected == ["teh"] && learning.forgotten.isEmpty)
    precondition(learning.typos.isEmpty)

    // Tapping what you typed keeps it too, and erasing it for another word (a change of mind,
    // not a slip) never forgets it.
    let retyped = { (typo: String, word: String) in
      TypingJournalCorrection(kind: .retyped, typed: typo, final: word, at: 0, language: "en")
    }
    let kept = TypingJournalCorrection(kind: .keptTyped, typed: "nah", final: "nahi", at: 0, language: "en")
    learning = TypingLearning.derive(from: [kept, kept, retyped("nahi", "theek"), retyped("nahi", "theek")])
    precondition(learning.rejected == ["nahi"] && learning.forgotten.isEmpty)

    // Fixes from before you kept it never forget it.
    learning = TypingLearning.derive(from: [fix("nahi", to: "nah"), fix("nahi", to: "nah"), keep("nahi"), keep("nahi")])
    precondition(learning.rejected == ["nahi"])
    precondition(learning.typos.isEmpty)
  }
}
