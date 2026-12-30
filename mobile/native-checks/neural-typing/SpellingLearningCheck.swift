import Foundation

nonisolated enum KeyboardBridge { static let appGroup = "spelling-learning-check" }

/// Learn My Spellings: what typing teaches, what it keeps, and what Typing Intelligence is told.
@MainActor enum SpellingLearningCheck {
    /// A text field and the calls the keyboard's engine makes while typing into it.
    @MainActor private struct Typist {
        let learning: SpellingLearning
        var text = ""

        /// `word` letter by letter, then a space that leaves `corrected` in its place.
        mutating func type(_ word: String, corrected: String? = nil, isTyped: Bool = true, change: SpellingEvidence.Change? = nil) {
            text += word
            end(word, corrected: corrected, isTyped: isTyped, change: change)
        }

        mutating func end(_ word: String, corrected: String? = nil, isTyped: Bool, change: SpellingEvidence.Change? = nil) {
            learning.finish(word, before: text, isTyped: isTyped, corrected: corrected, change: change)
            text = text.dropLast(corrected == nil ? 0 : word.count) + (corrected ?? "") + " "
        }

        /// `typing`: how many letters the keys still know of the word being typed.
        mutating func delete(_ count: Int, typing: Int = 0) {
            for i in 0..<count {
                learning.willDelete(before: text, isTyping: i < typing)
                text.removeLast()
            }
        }

        mutating func pick(_ replacement: String, for word: String, isTyped: Bool = true) {
            learning.finish(word, before: text, isTyped: isTyped, picked: replacement)
            text = text.dropLast(word.count) + replacement + " "
        }

        /// Delete takes the space, then the strip puts back `original`.
        mutating func revert(_ corrected: String, to original: String) {
            delete(1)
            text = text.dropLast(corrected.count) + original
            learning.reverted(to: original, before: text)
        }
    }

    private static func waitUntil(_ what: String, _ condition: () -> Bool) {
        let deadline = Date() + 10
        while !condition() {
            precondition(Date() < deadline, "timed out: \(what)")
            usleep(1_000)
        }
    }

    static func run(_ model: TypingDecoderModel) {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("spellings-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let suite = "spelling-learning-check-\(UUID().uuidString)", defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let settings = SpellingSettings(defaults: defaults), file = folder.appendingPathComponent("spellings.json")
        func typist() -> Typist { Typist(learning: SpellingLearning(file: nil, settings: settings)) }
        func use(_ word: String, _ typist: Typist) -> PersonalSpellings.Use? { typist.learning.profile.spellings.uses.first { $0.word == word } }
        precondition(settings.isEnabled, "on until you turn it off")

        // A word teaches once the next one shows it stood.
        var t = typist()
        t.type("Aahey")
        precondition(use("aahey", t) == nil, "the last word is still open to change")
        t.type("mala")
        precondition(use("aahey", t) == .init(word: "aahey", uses: 1, insisted: 0), "a word left as typed teaches, capital or not")

        // A slip you go back to fix teaches what you put in its place, and counts as a word you fixed.
        t = typist()
        t.type("nahu")
        t.delete(2)
        t.text += "i"
        t.end("nahi", isTyped: false)
        t.type("yaar")
        precondition(use("nahu", t) == nil && use("nahi", t)?.insisted == 1, "the retyped word teaches, not the slip")
        precondition(t.learning.profile.blocks.first == .init(words: 1, fixed: 1), "one word, fixed")

        // Autocorrect's own word teaches nothing; putting yours back teaches it.
        t = typist()
        t.type("aahey", corrected: "ahe")
        t.type("mala")
        precondition(use("ahe", t) == nil && use("aahey", t) == nil, "an autocorrection is not evidence")
        t.type("aahey", corrected: "ahe")
        t.revert("ahe", to: "aahey")
        t.end("aahey", isTyped: false)
        t.type("ka")
        precondition(use("aahey", t)?.insisted == 1 && use("ahe", t) == nil, "undoing an autocorrection insists on your spelling")

        // Undone, then sent or the keyboard closed before a space: it still stood, unless you deleted into it.
        t = typist()
        t.type("aahey", corrected: "ahe", change: .init(typed: "aahey", without: "aahey", with: "ahe"))
        t.revert("ahe", to: "aahey")
        t.learning.interrupt()
        precondition(use("aahey", t)?.insisted == 1 && t.learning.profile.takenBack == 1, "the spelling you put back teaches when sent")
        precondition(!t.learning.profile.spellings.keeps("aahey"), "one undo may be a slip")
        t.type("aahey", corrected: "ahe")
        t.revert("ahe", to: "aahey")
        t.end("aahey", isTyped: false)
        t.type("ka")
        precondition(t.learning.profile.spellings.keeps("aahey"), "two undos keep it, in whichever keyboard")
        t = typist()
        t.type("aahey", corrected: "ahe")
        t.revert("ahe", to: "aahey")
        t.learning.willType()
        t.text += "s"
        t.learning.interrupt()
        precondition(use("aahey", t) == nil, "a spelling you went on to extend does not")
        t = typist()
        t.type("aahey", corrected: "ahe")
        t.revert("ahe", to: "aahey")
        t.delete(1)
        t.learning.interrupt()
        precondition(use("aahey", t) == nil, "a spelling you went on to delete does not")

        // Swiped words, and words the cursor only passed, teach nothing; a slip typed elsewhere fixes nothing.
        t = typist()
        t.type("kasa", isTyped: false)
        t.type("aahes")
        precondition(use("kasa", t) == nil, "a swiped word teaches nothing")
        t.delete(2)
        t.text = "new message "
        t.type("pudhe")
        t.type("ja")
        precondition(use("pudhe", t) == .init(word: "pudhe", uses: 1, insisted: 0), "a word typed elsewhere is not a fix")

        // A deleted space typed again, or a mark swapped for it, is still one word.
        t = typist()
        t.type("mala")
        t.delete(1)
        t.end("mala", isTyped: false)
        t.type("ka")
        precondition(t.learning.profile.words == 1 && use("mala", t)?.uses == 1, "one word, once")
        t.text += "pahi"
        t.pick("pahije", for: "pahi")
        t.type("na")
        precondition(use("pahije", t)?.insisted == 1 && use("pahi", t) == nil, "a picked suggestion teaches its word")

        // What your spellings changed, and one you took back.
        t = typist()
        t.type("aahey", change: .init(typed: "aahey", without: "ahe", with: "aahey"))
        t.type("kay", corrected: "kaay", change: .init(typed: "kay", without: "kay", with: "kaay"))
        t.revert("kaay", to: "kay")
        t.end("kay", isTyped: false)
        t.type("re")
        let seen = t.learning.profile
        precondition(seen.changed == 2 && seen.takenBack == 1 && seen.changes.map(\.stood) == [false, true], "both changes, one taken back")
        t.type("kaykarto", corrected: "kay karto", change: .init(typed: "kaykarto", without: "kaykarto", with: "kay karto"))
        t.type("re")
        precondition(t.learning.profile.changed == 3 && t.learning.profile.changes.count == 2, "two words are counted, never kept")

        // Kept across keyboards, dropped by Erase Learned Spellings, and never written back after it.
        var kept = Typist(learning: SpellingLearning(file: file, settings: settings))
        for _ in 0..<12 { kept.type("aahey") }
        kept.learning.interrupt()
        kept.learning.save()
        waitUntil("the file is written") { FileManager.default.fileExists(atPath: file.path) }
        let reopened = SpellingLearning(file: file, settings: settings)
        precondition(reopened.profile == kept.learning.profile && reopened.profile.spellings.knows("aahey"), "the next keyboard knows it")
        kept.type("mala")
        settings.resetAt = 1_800_000_000
        kept.type("ka")
        kept.learning.save()
        // Deleted on the queue that writes, so after any write still waiting there.
        waitUntil("the file is erased") { !FileManager.default.fileExists(atPath: file.path) }
        precondition(!kept.learning.profile.spellings.knows("aahey") && !kept.learning.profile.spellings.knows("mala") && kept.learning.profile.generation == 1_800_000_000, "erased in use")
        precondition(!SpellingLearning(file: file, settings: settings).profile.spellings.knows("aahey"), "erased on disk")

        // Typing Intelligence: your words, the listed ones you moved, and a full report that fits a request.
        var full = typist()
        precondition(model.index(of: "mala") != nil, "pick another word the list has")
        for _ in 0..<30 { full.type("mala") }
        for i in 0..<3_200 {
            let letters = String(String(i, radix: 26).map { Character(UnicodeScalar(97 + UInt8(Int(String($0), radix: 26)!))) })
            let word = "qxz" + String(repeating: "k", count: 29 - letters.count) + letters
            full.type(word, change: .init(typed: String(repeating: "\"", count: 40), without: String(repeating: "é", count: 20), with: word))
        }
        for i in 0..<60 { full.type(model.word(i * 40)) }
        let report = SpellingLearning.report(full.learning, model: model, settings: settings)
        precondition(report.isValid && report.enabled && report.inUse && !report.saved)
        precondition(report.own.count == 40 && report.expected.count == 20 && report.blocks.count == 12 && report.changes.count == 12, "a full report")
        precondition(report.expected.contains { $0.word == "mala" && $0.uses == 30 }, "a listed word you use more than most is expected more")
        let request = KeyboardSession.Request(token: String(repeating: "t", count: 44), command: nil, spellings: report)
        let data = KeyboardSession.encode(request)!
        precondition(KeyboardSession.decodeRequest(data, token: request.token, now: 0)?.spellings == report, "a full report fits a request (\(data.count) bytes)")
        let off = SpellingLearning.report(nil, model: nil, settings: settings)
        precondition(off.isValid && !off.enabled && !off.inUse && off.resetAt == 1_800_000_000, "off still confirms the erase")
        let start = Date(), saved = try! JSONEncoder().encode(full.learning.profile), encoded = Date()
        _ = try! JSONDecoder().decode(SpellingProfile.self, from: saved)
        print("spelling learning: ok (full report \(data.count) bytes; full profile \(saved.count) bytes, "
            + "saves in \(Int(encoded.timeIntervalSince(start) * 1000)) ms, opens in \(Int(Date().timeIntervalSince(encoded) * 1000)) ms)")
    }
}
