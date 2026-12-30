import Foundation

/// Settings › Keyboard › Learn My Spellings, on by default, and Erase Learned Spellings. The app
/// sends them like Learn Where I Tap's (`AdaptiveTouchSettings`). What was learned is not here.
struct SpellingSettings {
    fileprivate enum Key {
        static let disabled = "personalSpellings.disabled"
        static let resetAt = "personalSpellings.resetAt"
    }

    private let defaults: UserDefaults?

    init(defaults: UserDefaults? = UserDefaults(suiteName: KeyboardBridge.appGroup)) { self.defaults = defaults }

    var isEnabled: Bool {
        get { !(defaults?.bool(forKey: Key.disabled) ?? false) }
        nonmutating set { defaults?.set(!newValue, forKey: Key.disabled) }
    }

    /// When Erase Learned Spellings last ran: a keyboard holding older spellings drops them.
    var resetAt: TimeInterval {
        get { defaults?.double(forKey: Key.resetAt) ?? 0 }
        nonmutating set { defaults?.set(newValue, forKey: Key.resetAt) }
    }
}

/// Learn My Spellings for one keyboard process: what it learned (`SpellingProfile`) and the last
/// word still open to change (`SpellingEvidence`). With Full Access the profile lives in a protected
/// file in the keyboard's own container, out of backups; without, in memory until the keyboard closes.
@MainActor
final class SpellingLearning {
    static let saveEvery = 100

    private static var shared: SpellingLearning?
    private static let writer = DispatchQueue(label: "com.shuddhalekhan.mobile.keyboard.spellings.writer", qos: .utility)

    /// The one instance this process uses while the setting is on; nil while it is off.
    static func sharedIfEnabled(settings: SpellingSettings = SpellingSettings(), persistent: Bool) -> SpellingLearning? {
        guard settings.isEnabled else {
            shared?.save()
            shared = nil
            return nil
        }
        let file = persistent ? defaultURL : nil
        if let shared, shared.file == file {
            shared.applyResetIfNeeded()
            return shared
        }
        shared?.save()
        let learning = SpellingLearning(file: file, settings: settings)
        shared = learning
        return learning
    }

    static var current: SpellingLearning? { shared }

    /// Erase Learned Spellings ran in the app at `time`; whether that is news. Erases the file even
    /// while the setting is off.
    @discardableResult
    static func reset(at time: TimeInterval, settings: SpellingSettings = SpellingSettings()) -> Bool {
        guard time > settings.resetAt else { return false }
        settings.resetAt = time
        if let shared {
            shared.applyResetIfNeeded()
        } else if let url = defaultURL {
            removeAfterWrites(url)
        }
        return true
    }

    private static var defaultURL: URL? {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("PersonalSpellings", isDirectory: true).appendingPathComponent("spellings.json")
    }

    /// Nil keeps it in memory.
    let file: URL?
    private let settings: SpellingSettings
    private(set) var profile = SpellingProfile()
    private var evidence = SpellingEvidence()
    private var unsaved = 0
    /// The spellings autocorrect should read changed.
    var onChange: (() -> Void)?

    init(file: URL?, settings: SpellingSettings = SpellingSettings()) {
        self.file = file
        self.settings = settings
        let resetAt = settings.resetAt
        if let file, let data = try? Data(contentsOf: file) {
            if let saved = try? JSONDecoder().decode(SpellingProfile.self, from: data), saved.generation >= resetAt {
                profile = saved
            } else {
                try? FileManager.default.removeItem(at: file)
            }
        }
        profile.generation = max(profile.generation, resetAt)
    }

    // MARK: - What you did (`SpellingEvidence`)

    func finish(
        _ token: String?, before: String?, isTyped: Bool, corrected: String? = nil, picked: String? = nil, change: SpellingEvidence.Change? = nil
    ) {
        settle(evidence.finish(token, before: before, isTyped: isTyped, corrected: corrected, picked: picked, change: change))
    }

    func willDelete(before: String?, isTyping: Bool) { evidence.willDelete(before: before, isTyping: isTyping) }
    func willType() { evidence.willType() }
    func reverted(to original: String, before: String?) { evidence.reverted(to: original, before: before) }
    func interrupt() { settle(evidence.interrupt()) }
    func forget() { evidence.forget() }

    private func settle(_ outcome: SpellingEvidence.Outcome) {
        guard outcome != SpellingEvidence.Outcome() else { return }
        applyResetIfNeeded()
        if profile.settle(outcome) { onChange?() }
        unsaved += 1
        if unsaved >= Self.saveEvery { save() }
    }

    // MARK: - Storage

    private func applyResetIfNeeded() {
        let resetAt = settings.resetAt
        guard resetAt > profile.generation else { return }
        profile = SpellingProfile(generation: resetAt)
        evidence.forget()
        unsaved = 0
        if let file { Self.removeAfterWrites(file) }
        onChange?()
    }

    /// Deletes on the writer's queue, so a save already queued can't write it back.
    private static func removeAfterWrites(_ url: URL) {
        writer.async { try? FileManager.default.removeItem(at: url) }
    }

    /// Writes the profile off the main thread, never over a newer reset.
    func save() {
        applyResetIfNeeded()
        guard let file, unsaved > 0 else { return }
        unsaved = 0
        let profile = profile
        Self.writer.async { [weak self] in
            guard let data = try? JSONEncoder().encode(profile), KeyboardPrivateFile.write(data, to: file) else {
                Task { @MainActor [weak self] in
                    guard let self, self.profile.generation == profile.generation else { return }
                    self.unsaved = max(1, self.unsaved)
                }
                return
            }
        }
    }

    /// Blocks until queued writes finished (checks).
    static func waitForWrites() { writer.sync {} }
}

extension SpellingLearning {
    /// What Typing Intelligence shows. `learning` is nil while the setting is off; `model` is the word
    /// list autocorrect reads your spellings with, nil where it doesn't (another language, or Hindi
    /// and Marathi Typing off).
    static func report(
        _ learning: SpellingLearning?, model: TypingDecoderModel?, settings: SpellingSettings = SpellingSettings()
    ) -> KeyboardSession.Spellings {
        learning?.applyResetIfNeeded()
        let profile = learning?.profile ?? SpellingProfile(generation: settings.resetAt)
        var report = KeyboardSession.Spellings(
            enabled: learning != nil, saved: learning?.file != nil, inUse: learning != nil && model != nil, resetAt: profile.generation,
            words: profile.words, learned: profile.spellings.known.count, changed: profile.changed, takenBack: profile.takenBack,
            blockWords: SpellingProfile.Block.size,
            blocks: profile.blocks.map { .init(words: $0.words, fixed: $0.fixed) },
            changes: profile.changes.map { .init(typed: $0.typed, without: $0.without, with: $0.with, stood: $0.stood) }
        )
        guard let model else { return report }
        func word(_ use: PersonalSpellings.Use) -> KeyboardSession.Spellings.Word { .init(word: use.word, uses: use.uses, insisted: use.insisted) }
        // By use as well as by how far the cost moved: a rare word typed once moves furthest.
        var listed: [(use: PersonalSpellings.Use, gain: Double)] = []
        for use in profile.spellings.uses {
            if let index = model.index(of: use.word) {
                let shipped = model.unigramCost(index)
                listed.append((use, Double(use.uses) * (shipped - profile.spellings.cost(of: use.word, shipped: shipped))))
            } else if report.own.count < KeyboardSession.Spellings.maxOwn {
                report.own.append(word(use))
            }
        }
        report.expected = listed.sorted { $0.gain > $1.gain }.prefix(KeyboardSession.Spellings.maxExpected).filter { $0.gain > 0 }.map { word($0.use) }
        return report
    }
}
