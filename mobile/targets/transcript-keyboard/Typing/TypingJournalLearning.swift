// Adapted from Hex's iOS keyboard (https://github.com/anomalyco/hex, MIT), ios/HEXShared/FullKeyboard/TypingJournalLearning.swift at f38e9fc.
// See Typing/NOTICE.md.

import Foundation

nonisolated struct TypingJournalKeyStats: Codable, Equatable, Sendable {
    var count = 0
    /// Sums of the tap's offset from the keycap centre, in keycap widths and heights.
    var dx = 0.0
    var dy = 0.0
}

nonisolated struct TypingJournalCorrection: Codable, Equatable, Sendable {
    enum Kind: String, Codable, Sendable {
        /// You erased a word and typed another.
        case retyped
        /// Autocorrect replaced it on space.
        case autocorrected
        /// You undid autocorrect with one backspace.
        case undone
        /// You tapped a suggestion.
        case picked
        /// You tapped what you typed instead of the autocorrection space would apply, or the
        /// strip's first other word (`typed`; the word itself when the strip had none).
        case keptTyped
    }

    var kind: Kind
    var typed: String
    var final: String
    var at: TimeInterval
    /// The keyboard language it was typed in (`KeyboardLanguage.rawValue`); nil for a
    /// journal written before corrections carried one. It marks the language either way
    /// (`Learn each language separately`).
    var language: String? = nil
}

nonisolated struct TypingJournalSnapshot: Codable, Equatable, Sendable {
    static let correctionLimit = 2000
    static let dictationFixLimit = 1000
    static let dictationOutcomeLimit = 500

    var keys: [String: TypingJournalKeyStats] = [:]
    var corrections: [TypingJournalCorrection] = []
    /// Word-level (heard → meant) pairs from dictations, with counts.
    var dictationFixes: [TypingJournalDictationFix] = []
    /// What happened to each dictation (kept, edited, …), without its text.
    var dictationOutcomes: [TypingJournalDictationOutcome] = []

    var tapCount: Int { keys.values.reduce(0) { $0 + $1.count } }

    var isEmpty: Bool {
        tapCount == 0 && corrections.isEmpty && dictationFixes.isEmpty && dictationOutcomes.isEmpty
    }
}

extension TypingJournalSnapshot {
    private enum CodingKeys: String, CodingKey {
        case keys, corrections, dictationFixes, dictationOutcomes
    }

    /// Journals written before dictation learning have only keys and corrections.
    nonisolated init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        keys = try container.decodeIfPresent([String: TypingJournalKeyStats].self, forKey: .keys) ?? [:]
        corrections = try container.decodeIfPresent([TypingJournalCorrection].self, forKey: .corrections) ?? []
        dictationFixes = try container.decodeIfPresent([TypingJournalDictationFix].self, forKey: .dictationFixes) ?? []
        dictationOutcomes = try container.decodeIfPresent([TypingJournalDictationOutcome].self, forKey: .dictationOutcomes) ?? []
    }
}

/// A word-level dictation change with how often you made it. Holds at most three words a
/// side and a word of context on each, never the dictation itself.
nonisolated struct TypingJournalDictationFix: Codable, Equatable, Sendable {
    var kind: DictationEditPair.Kind
    /// As the speech model heard it.
    var heard: String
    /// As the keyboard inserted it, after cleanup, formatting, spelling, and learned fixes.
    var inserted: String
    /// As you left it.
    var meant: String
    var count: Int
    /// Times you showed this fix is wrong: you kept the heard words in a dictation you
    /// corrected, changed the fix back, or fixed the other way round.
    var contradictions: Int
    var before: String?
    var after: String?
    var lastAt: TimeInterval
    /// The language it was dictated in (`LanguageLearning.dictationCode`); nil for a journal
    /// written before fixes carried one, and for a fix made in more than one language.
    var language: String? = nil

    var isSubstitution: Bool { kind == .substituted || kind == .redictated }

    /// Folds one dictation into the records: contradictions first-hand from what you kept
    /// or took back, then a count for each pair.
    static func merging(
        _ result: DictationEditResult,
        into records: [TypingJournalDictationFix],
        at now: TimeInterval,
        language: String? = nil
    ) -> [TypingJournalDictationFix] {
        var records = records
        for pair in result.pairs {
            let heardKey = DictationText.phraseKey(pair.heard)
            let insertedKey = DictationText.phraseKey(pair.inserted)
            if pair.kind == .substituted || pair.kind == .redictated {
                // Putting back what was heard, or a case change that isn't a capital, teaches nothing.
                guard pair.meant != pair.heard,
                      heardKey != DictationText.phraseKey(pair.meant) || pair.meant.contains(where: \.isUppercase)
                else { continue }
            }
            if let index = records.firstIndex(where: {
                $0.kind == pair.kind && $0.meant == pair.meant
                    && DictationText.phraseKey($0.heard) == heardKey
                    && DictationText.phraseKey($0.inserted) == insertedKey
            }) {
                records[index].count += 1
                records[index].lastAt = now
                records[index].before = pair.before
                records[index].after = pair.after
                // Fixed in two languages: it belongs to every one of them.
                if records[index].language != language { records[index].language = nil }
            } else {
                records.append(TypingJournalDictationFix(
                    kind: pair.kind, heard: pair.heard, inserted: pair.inserted, meant: pair.meant,
                    count: 1, contradictions: 0, before: pair.before, after: pair.after, lastAt: now,
                    language: language
                ))
            }
        }

        for index in records.indices where records[index].isSubstitution
            && (records[index].language == nil || records[index].language == language) {
            if contradicts(result, records[index]) {
                records[index].contradictions += 1
            }
        }

        if records.count > TypingJournalSnapshot.dictationFixLimit {
            let drop = records.indices
                .sorted { (records[$0].count, records[$0].lastAt) < (records[$1].count, records[$1].lastAt) }
                .prefix(records.count - TypingJournalSnapshot.dictationFixLimit)
            for index in drop.sorted(by: >) { records.remove(at: index) }
        }
        return records
    }

    private static func contradicts(_ result: DictationEditResult, _ fix: TypingJournalDictationFix) -> Bool {
        let heardKey = DictationText.phraseKey(fix.heard)
        let meantKey = DictationText.phraseKey(fix.meant)
        let heardRun = heardKey.split(separator: " ").map(String.init)
        if heardKey != meantKey, result.keptHeard.contains(where: { $0.containsRun(heardRun) }) {
            return true
        }
        for pair in result.pairs where pair.kind == .substituted || pair.kind == .redictated {
            let pairHeard = DictationText.phraseKey(pair.heard)
            let pairInserted = DictationText.phraseKey(pair.inserted)
            let pairMeant = DictationText.phraseKey(pair.meant)
            // The keyboard applied this fix and you changed it to something else (not just extended
            // it, as with a possessive).
            let pairLetters = DictationText.letters(pair.meant)
            let fixLetters = DictationText.letters(fix.meant)
            let extended = pairLetters.count > fixLetters.count && pairLetters.hasPrefix(fixLetters)
            let changedFix = pairHeard == heardKey && pairInserted == meantKey && pair.meant != fix.meant && !extended
            // You fixed it the other way round.
            let reversed = pairMeant == heardKey && pairMeant != meantKey
                && (pairInserted == meantKey || pairHeard == meantKey)
            if changedFix || reversed { return true }
        }
        return false
    }
}

nonisolated struct TypingJournalDictationOutcome: Codable, Equatable, Sendable {
    var outcome: DictationOutcome
    var words: Int
    var changedWords: Int
    var at: TimeInterval
}

extension TypingJournalSnapshot {
    /// Fixes the keyboard applies to dictation, before the ones you switched off.
    var learnedDictationFixes: [DictationLearnedFix] {
        DictationLearningRule.learned(from: dictationFixes)
    }

    /// Every language's learned fixes, one per id: with Learn each language separately on, a
    /// fix made only in one language is listed too, and one made in two is listed once. A
    /// journal with no tagged fixes is the shared list.
    func learnedDictationFixesByLanguage() -> [DictationLearnedFix] {
        let languages = Set(dictationFixes.compactMap(\.language))
        guard !languages.isEmpty else { return learnedDictationFixes }
        var fixes: [DictationLearnedFix] = []
        var seen: Set<String> = []
        for language in languages.sorted() {
            for fix in DictationLearningRule.learned(
                from: dictationFixes.filter { $0.language == nil || $0.language == language }
            ) where seen.insert(fix.id).inserted {
                fixes.append(fix)
            }
        }
        return fixes
    }

    /// `language` keeps a dictation's fixes to those made in it and the ones never tagged
    /// (`Learn each language separately`); nil keeps every language's.
    func dictationCorrections(disabled: Set<String>, language: String? = nil) -> [DictationCorrection] {
        let fixes = if let language {
            DictationLearningRule.learned(from: dictationFixes.filter { $0.language == nil || $0.language == language })
        } else {
            learnedDictationFixes
        }
        return fixes.filter { !disabled.contains($0.id) }.map(\.correction)
    }

    func count(of outcome: DictationOutcome) -> Int {
        dictationOutcomes.reduce(0) { $0 + ($1.outcome == outcome ? 1 : 0) }
    }
}

/// What the keys learn from your corrections: typos you fix the same way, and
/// autocorrections you keep turning down.
nonisolated struct TypingLearning: Equatable, Sendable {
    static let minimumCount = 2

    /// Lowercased typo → the word you fixed it to, at least twice and only that way.
    var typos: [String: String] = [:]
    /// Lowercased words you kept as typed at least twice (undoing autocorrect with
    /// backspace, or tapping what you typed), in any keyboard session: autocorrect never
    /// rewrites them again, and swipe typing offers them as your own words (tap typing never
    /// corrects other words into them). One you then fix into another word twice since you
    /// last kept it is forgotten.
    var rejected: Set<String> = []
    /// Lowercased words you kept, then fixed into another word twice since: no longer yours,
    /// in the journal or the words autocorrect learned to leave alone (`LearnedWordsStore`).
    var forgotten: Set<String> = []

    static func derive(from corrections: [TypingJournalCorrection]) -> TypingLearning {
        var rejections: [String: Int] = [:]
        // Where in `corrections` each word was last kept.
        var lastKept: [String: Int] = [:]
        for (index, correction) in corrections.enumerated() where correction.kind == .undone || correction.kind == .keptTyped {
            let word = correction.final.lowercased()
            rejections[word, default: 0] += 1
            lastKept[word] = index
        }

        // typo → lowercased word → (spelling, count)
        var fixes: [String: [String: (spelling: String, count: Int)]] = [:]
        // Times you fixed a kept word into another one since you last kept it.
        var fixedSinceKept: [String: Int] = [:]
        for (index, correction) in corrections.enumerated()
            where (correction.kind == .retyped || correction.kind == .picked) && correction.teaches {
            let typo = correction.typed.lowercased()
            let word = correction.final.lowercased()
            guard typo.count >= 2, isWord(typo), isWord(word), typo != word,
                  !word.hasPrefix(typo) // a completion, not a fix
            else { continue }
            if let kept = lastKept[typo], index > kept { fixedSinceKept[typo, default: 0] += 1 }
            var entry = fixes[typo, default: [:]][word] ?? (spelling: correction.final, count: 0)
            entry.count += 1
            // Prefer the spelling without a sentence-start capital.
            if correction.final == word { entry.spelling = word }
            fixes[typo, default: [:]][word] = entry
        }
        let forgotten = Set(fixedSinceKept.keys.filter { fixedSinceKept[$0, default: 0] >= minimumCount })
        let rejected = Set(rejections.keys.filter { rejections[$0, default: 0] >= minimumCount && !forgotten.contains($0) })

        var typos: [String: String] = [:]
        for (typo, words) in fixes where words.count == 1 && !rejected.contains(typo) {
            guard let only = words.first, only.value.count >= minimumCount,
                  fixes[only.key]?[typo] == nil // you never fixed it the other way round
            else { continue }
            typos[typo] = only.value.spelling
        }
        return TypingLearning(typos: typos, rejected: rejected, forgotten: forgotten)
    }

    /// Whether a word you erased (`typed`) is plausibly a slip of the one you typed in its place
    /// (`final`), so the pair may teach a fix. Plausible: the same word with other capitals or
    /// an apostrophe ("Im" → "I'm"); or, both two letters or more, starting alike (the same
    /// letter, a neighbouring key, or its first letter missed or one typed before it) and at
    /// most one slip for every four letters of `final` (at least one), where a neighbouring
    /// key, a missing accent, two letters swapped and a doubled or undoubled letter count half
    /// ("Ciry" → "City", "Diaxuss" → "Discuss"). A change of mind ("Sunda" → "Saturday",
    /// "is" → "this") or an unfinished word finished ("reqe" → "request") is no slip.
    /// Neighbours are on `language`'s own layout (`KeyboardLanguage.rawValue`; English when
    /// unknown).
    static func isSlip(typed: String, final: String, language: String? = nil) -> Bool {
        func plain(_ word: String) -> [Character] { Array(word.lowercased().filter { $0 != "'" && $0 != "’" }) }
        let a = plain(typed), b = plain(final)
        if a == b { return true }
        guard a.count >= 2, b.count >= 2, a.allSatisfy(\.isLetter), b.allSatisfy(\.isLetter) else { return false }
        let keys = keyCoordinates[KeyboardLanguage(rawValue: language ?? "") ?? .english] ?? [:]
        func near(_ x: Character, _ y: Character) -> Bool {
            if x == y || base(x) == base(y) { return true }
            guard let p = keys[x], let q = keys[y] else { return false }
            return hypot(p.0 - q.0, p.1 - q.1) <= 1.6
        }
        guard near(a[0], b[0]) || a[0] == b[1] || a[1] == b[0] else { return false }
        return slipCost(a, b, near: near) <= max(1, Double(b.count) / 4)
    }

    /// The weighted edit distance `isSlip` bounds: 0.5 for a neighbouring key or an accent, two
    /// letters swapped, or a doubled letter added or dropped; 1 for any other change.
    private static func slipCost(_ a: [Character], _ b: [Character], near: (Character, Character) -> Bool) -> Double {
        func step(_ s: [Character], _ i: Int) -> Double { i > 0 && s[i] == s[i - 1] ? 0.5 : 1 }
        var d = Array(repeating: Array(repeating: 0.0, count: b.count + 1), count: a.count + 1)
        for i in 1...a.count { d[i][0] = d[i - 1][0] + step(a, i - 1) }
        for j in 1...b.count { d[0][j] = d[0][j - 1] + step(b, j - 1) }
        for i in 1...a.count {
            for j in 1...b.count {
                let substitution = a[i - 1] == b[j - 1] ? 0 : near(a[i - 1], b[j - 1]) ? 0.5 : 1
                var cost = min(d[i - 1][j - 1] + substitution, d[i - 1][j] + step(a, i - 1), d[i][j - 1] + step(b, j - 1))
                if i > 1, j > 1, a[i - 1] == b[j - 2], a[i - 2] == b[j - 1] { cost = min(cost, d[i - 2][j - 2] + 0.5) }
                d[i][j] = cost
            }
        }
        return d[a.count][b.count]
    }

    private static func base(_ c: Character) -> Unicode.Scalar? {
        String(c).decomposedStringWithCanonicalMapping.unicodeScalars.first
    }

    /// Each language's letters on its own layout, for `isSlip`'s neighbouring keys.
    private static let keyCoordinates: [KeyboardLanguage: [Character: (Double, Double)]] = Dictionary(
        uniqueKeysWithValues: KeyboardLanguage.allCases.map { ($0, $0.keyCoordinates()) }
    )

    private static func isWord(_ text: String) -> Bool {
        !text.isEmpty && text.allSatisfy { $0.isLetter || $0 == "'" || $0 == "’" }
    }
}

extension TypingJournalCorrection {
    /// Whether this correction may be counted, listed and learned from: a word you erased and
    /// retyped only when it was a slip of the new one (`TypingLearning.isSlip`), so a change of
    /// mind ("Sunda" → "Saturday") teaches nothing, in a journal written before this check too.
    var teaches: Bool {
        kind != .retyped || TypingLearning.isSlip(typed: typed, final: final, language: language)
    }
}
