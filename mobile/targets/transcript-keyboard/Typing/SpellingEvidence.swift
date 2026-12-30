import Foundation

/// Follows the last finished word until the next one shows it stood, so a slip you go back to fix
/// teaches nothing and what you put in its place teaches more. In memory only.
///
/// A word teaches by what you did, never by what the keyboard did: left as typed (`kept`), put back
/// over an autocorrection, retyped or picked (`chosen`), or nothing (`corrected`, and swiped words).
nonisolated struct SpellingEvidence {
    enum Kind: Equatable, Sendable { case kept, chosen, corrected }

    /// A word your spellings changed the outcome of.
    struct Change: Equatable, Sendable, Codable {
        var typed: String
        /// What space would have left without them, and what it left.
        var without: String
        var with: String
        /// False once you went back and changed it.
        var stood = true
    }

    struct Word: Equatable, Sendable {
        /// Lowercase, as the field shows it.
        var text: String
        var kind: Kind
        /// It took the place of a finished word you went back to.
        var fixed = false
        /// Put back over an autocorrection.
        var undone = false
        var change: Change?
    }

    /// What finishing a word settled: an earlier word that stood, and a change you took back.
    struct Outcome: Equatable, Sendable {
        var stood: Word?
        var takenBack: Change?
    }

    private var pending: Word?
    /// The finished word you deleted into, until you finish what replaces it, and the text before it:
    /// a word finished elsewhere (the cursor moved, the message was sent) replaces nothing.
    /// `restored`: what the strip put back in its place, until you change that too.
    private var reopened: (word: Word, place: String, restored: String?)?

    /// `token`, the word `before` ends in, ended. `isTyped`: its every letter came from a key just now.
    /// `corrected`: what autocorrect put in its place; `picked`: the suggestion you tapped for it.
    mutating func finish(
        _ token: String?, before: String?, isTyped: Bool, corrected: String? = nil, picked: String? = nil, change: Change? = nil
    ) -> Outcome {
        guard let token = token?.lowercased() else {
            reopened = nil
            return Outcome()
        }
        let open = reopened.flatMap { $0.place == Self.place(of: token, in: before) ? $0 : nil }
        let was = open?.word
        guard isTyped || was != nil || picked != nil else {
            // Its space or mark was only replaced; else a word these keys didn't type (swiped, moved to).
            return pending?.text == token ? Outcome() : interrupt()
        }
        reopened = nil
        let text = (corrected ?? picked)?.lowercased() ?? token
        if let was, was.text == text, picked == nil {
            // Back as it was.
            let stood = pending
            pending = was
            return Outcome(stood: stood)
        }
        var word = Word(text: text, kind: .kept, fixed: was != nil, change: change)
        if picked != nil || was != nil { word.kind = .chosen }
        // Only a capital added is still your spelling.
        if text != token, picked == nil { word.kind = .corrected }
        word.undone = word.kind == .chosen && open?.restored == text
        var back = was?.change
        back?.stood = false
        let stood = pending
        pending = word
        return Outcome(stood: stood, takenBack: back)
    }

    /// Delete is about to take the last character of `before`; `isTyping` while it is a letter of a
    /// word these keys are still typing.
    mutating func willDelete(before: String?, isTyping: Bool) {
        guard let before, let last = before.last else { return forget() }
        if reopened != nil {
            reopened?.restored = nil
            // Past its start: whatever comes next is another word.
            if !last.isLetter, last != "'" { reopened = nil }
            return
        }
        guard !isTyping, last.isLetter, let word = pending, Self.ends(before, with: word.text) else { return }
        reopened = (word, Self.place(of: word.text, in: before), nil)
        pending = nil
    }

    /// A letter key typed: what the strip put back is only part of a word now.
    mutating func willType() { reopened?.restored = nil }

    /// The strip put `original` back over the last autocorrection; `before` ends in it now.
    mutating func reverted(to original: String, before: String?) {
        // Only its last word is still open: a revert may put back the word before it too.
        let last = original.split(separator: " ").last.map(String.init) ?? original
        reopened = (pending ?? Word(text: "", kind: .corrected), Self.place(of: last, in: before), last.lowercased())
        pending = nil
    }

    /// Something else was typed (a swipe, a text replacement) or the keyboard is leaving: the last word stood,
    /// or what the strip put back in its place.
    mutating func interrupt() -> Outcome {
        defer { forget() }
        if let reopened, let restored = reopened.restored {
            var back = reopened.word.change
            back?.stood = false
            return Outcome(stood: Word(text: restored, kind: .chosen, fixed: true, undone: true), takenBack: back)
        }
        return Outcome(stood: pending)
    }

    /// The text can't be followed any more: the last word teaches nothing.
    mutating func forget() {
        pending = nil
        reopened = nil
    }

    /// The end of the text before `word`, which `before` ends in.
    private static func place(of word: String, in before: String?) -> String {
        String((before ?? "").dropLast(word.count).suffix(24))
    }

    private static func ends(_ text: String, with word: String) -> Bool {
        let text = text.lowercased()
        guard text.hasSuffix(word) else { return false }
        return text.dropLast(word.count).last.map { !$0.isLetter && $0 != "'" } ?? true
    }
}

/// Everything Learn My Spellings keeps: how you spell, and how it is going, for Typing Intelligence.
/// Single words and counts; never sentences, times or where you typed.
nonisolated struct SpellingProfile: Equatable, Sendable, Codable {
    /// `size` words in a row, and how many of them you went back to change.
    struct Block: Equatable, Sendable, Codable {
        static let size = 250
        var words = 0
        var fixed = 0
    }

    static let blockLimit = 12
    static let changeLimit = 12
    /// In UTF-8, so a full report fits a request. Longer text says nothing useful in a list of words.
    static let changeBytes = 40

    /// The Erase Learned Spellings this was learned after.
    var generation: Double = 0
    var spellings = PersonalSpellings()
    /// Words finished, those your spellings changed the outcome of, and the changes you took back.
    var words = 0
    var changed = 0
    var takenBack = 0
    /// The first block, then the latest ones.
    private(set) var blocks: [Block] = []
    /// The latest first.
    private(set) var changes: [SpellingEvidence.Change] = []

    /// Counts what `outcome` settled; whether it taught a spelling.
    mutating func settle(_ outcome: SpellingEvidence.Outcome) -> Bool {
        if let back = outcome.takenBack { record(back) }
        guard let word = outcome.stood else { return false }
        words += 1
        if blocks.last.map({ $0.words >= Block.size }) ?? true {
            blocks.append(Block())
            // The first stays, to compare with.
            if blocks.count > Self.blockLimit { blocks.remove(at: 1) }
        }
        blocks[blocks.count - 1].words += 1
        if word.fixed { blocks[blocks.count - 1].fixed += 1 }
        if let change = word.change { record(change) }
        guard word.kind != .corrected else { return false }
        spellings.learn(word.text, chosen: word.kind == .chosen, undone: word.undone)
        return true
    }

    private mutating func record(_ change: SpellingEvidence.Change) {
        changed += 1
        if !change.stood { takenBack += 1 }
        // Counted, but not listed: autocorrect's two words for a missed space.
        guard [change.typed, change.without, change.with].allSatisfy({ $0.utf8.count <= Self.changeBytes && !$0.contains(" ") }) else { return }
        changes.insert(change, at: 0)
        if changes.count > Self.changeLimit { changes.removeLast() }
    }
}
