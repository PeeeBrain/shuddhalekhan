import Foundation

/// How you spell: a decayed count of each word you type in Roman letters, which autocorrect reads
/// as a prior over its shipped word list, so "aahe" stays "aahe" for someone who writes it that way
/// and a slip near it is read as it rather than as "ahe".
///
/// Your counts are smoothed by the shipped language model (a Dirichlet prior worth `Parameters.prior`
/// words): P(w) = (count(w) - discount + prior * P_shipped(w)) / (total + prior). A new keyboard
/// behaves exactly as shipped, and each word you use moves only its own cost. The cost goes where
/// `TypingDecoder` and `TapReranker` already read the language model's, so neither is retrained.
///
/// A word teaches with what you did, never with what the keyboard did: `keptWeight` for one left as
/// typed, `chosenWeight` for one you insisted on (undid its autocorrection, retyped or picked it),
/// nothing for an autocorrection you left in place.
nonisolated struct PersonalSpellings: Equatable, Sendable {
    struct Parameters: Equatable, Sendable {
        /// How many of your words the shipped model weighs as much as.
        var prior = 3000.0
        /// Taken off every count, so one unseen word typed once (often a typo) says little.
        var discount = 0.5
        var keptWeight = 1.0
        var chosenWeight = 3.0
        /// Words after which a count is worth half, so old habits fade.
        var halfLife = 10_000.0
        /// Words kept; the least used go first.
        var limit = 2_000
    }

    /// What Typing Intelligence shows of one word.
    struct Use: Equatable, Sendable {
        var word: String
        /// Times it taught, and how many of those you insisted on it.
        var uses: Int
        var insisted: Int
    }

    private struct Entry: Equatable, Sendable, Codable {
        /// Decayed, as of word `at`.
        var count: Double
        var at: Double
        var uses = 0
        var insisted = 0
        /// Those that put it back over an autocorrection.
        var undone = 0
    }

    var parameters = Parameters()
    private var entries: [String: Entry] = [:]
    private var total = 0.0
    private var clock = 0.0
    /// The words that count (`knows`), for the decoder to search beside the model's.
    private(set) var known: Set<String> = []

    init(parameters: Parameters = Parameters()) { self.parameters = parameters }

    /// `word` (lowercase) stood as you typed it; `chosen` when you insisted on it, `undone` by
    /// putting it back over an autocorrection.
    mutating func learn(_ word: String, chosen: Bool = false, undone: Bool = false) {
        guard (2...32).contains(word.count), word.allSatisfy({ $0.isASCII && $0.isLowercase }) else { return }
        let weight = chosen ? parameters.chosenWeight : parameters.keptWeight
        guard weight > 0 else { return }
        clock += 1
        total = total * decay(1) + weight
        let count = count(of: word) + weight
        let old = entries[word]
        entries[word] = Entry(
            count: count, at: clock, uses: (old?.uses ?? 0) + 1,
            insisted: (old?.insisted ?? 0) + (chosen ? 1 : 0), undone: (old?.undone ?? 0) + (undone ? 1 : 0)
        )
        if count > parameters.discount { known.insert(word) }
        if entries.count > parameters.limit { trim() }
    }

    /// Whether you use `word` (lowercase) enough for it to be a word of yours.
    func knows(_ word: String) -> Bool { known.contains(word) }

    /// Whether you put `word` (lowercase) back twice, in whichever keyboard: autocorrect then leaves it
    /// alone even where a rule, not a cost, would change it ("dont").
    func keeps(_ word: String) -> Bool { knows(word) && (entries[word]?.undone ?? 0) >= 2 }

    /// The language model's cost of `word`, `shipped` (-ln P, unigram or after the word before),
    /// with your use of it counted in.
    func cost(of word: String, shipped: Double) -> Double {
        guard known.contains(word) else { return shipped }
        let own = max(0, count(of: word) - parameters.discount)
        return min(shipped, -log((own + parameters.prior * exp(-shipped)) / (total + parameters.prior)))
    }

    /// The words that count, the most used lately first.
    var uses: [Use] {
        known.map { ($0, count(of: $0)) }.sorted { ($1.1, $0.0) < ($0.1, $1.0) }.map { word, _ in
            Use(word: word, uses: entries[word]?.uses ?? 0, insisted: entries[word]?.insisted ?? 0)
        }
    }

    private func count(of word: String) -> Double {
        entries[word].map { $0.count * decay(clock - $0.at) } ?? 0
    }

    private func decay(_ words: Double) -> Double { exp2(-words / parameters.halfLife) }

    /// Drops the least used tenth, so it runs once in many words.
    private mutating func trim() {
        let ranked = entries.keys.map { ($0, count(of: $0)) }.sorted { ($0.1, $0.0) < ($1.1, $1.0) }
        for (word, _) in ranked.prefix(max(1, parameters.limit / 10)) {
            entries[word] = nil
            known.remove(word)
        }
    }
}

nonisolated extension PersonalSpellings: Codable {
    private enum CodingKeys: String, CodingKey { case entries, total, clock }

    /// `parameters` are the app's, not the file's. A word whose count faded below the discount
    /// since it was learned stops counting here.
    init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        entries = try values.decode([String: Entry].self, forKey: .entries)
        total = try values.decode(Double.self, forKey: .total)
        clock = try values.decode(Double.self, forKey: .clock)
        known = Set(entries.keys.filter { count(of: $0) > parameters.discount })
    }

    func encode(to encoder: any Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(entries, forKey: .entries)
        try values.encode(total, forKey: .total)
        try values.encode(clock, forKey: .clock)
    }
}
