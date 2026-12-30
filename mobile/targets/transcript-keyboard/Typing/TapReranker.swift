import Foundation

/// Decides whether space changes a tapped word, and to which of Spatial autocorrect's readings,
/// for the dictionary that also has romanized Hindi and Marathi: a small network (one layer of
/// rectified units) that scores what you typed and each reading from their costs, how they are
/// spelled, and whether they belong to the language of the words before. `TypingDecoder`'s own
/// fixed margins were tuned for English alone.
///
/// Trained by `keyboard-bench/train.ts`, which also writes its file; `keyboard-bench/rerank.ts`
/// computes the same inputs, and the two must stay alike.
nonisolated final class TapReranker: Sendable {
    /// Words before the one typed that say which language it is in.
    static let contextWords = 4
    /// A candidate's own inputs, and those of the whole decision.
    private static let own = 19, inputs = 27
    private static let header = 28
    private static let languagesPerWord = 2

    let model: TypingDecoderModel
    /// How far a reading must score above what you typed to replace it.
    let threshold: Float
    private let hidden: Int
    /// Hidden units by inputs, their biases, then the score's weight for each unit and own input.
    private let weights: [Float]
    /// -ln P(letter | the two before), 28 by 28 by 28, 0 being a word's start and end.
    private let spelling: [Float]
    /// How much each word is Hindi's and Marathi's rather than English's, -127 to 127.
    private let languages: Data

    /// The reranker in the keyboard's bundle (`Resources/multilingual.reranker`), mapped once; nil
    /// when the build has none for `multilingual.typingmodel`.
    @MainActor static let bundled: TapReranker? = {
        guard let model = TypingDecoderModel.bundled(TypingDecoderModel.multilingual),
              let url = Bundle.main.url(forResource: TypingDecoderModel.multilingual, withExtension: "reranker") else { return nil }
        return TapReranker(url: url, model: model)
    }()

    init?(url: URL, model: TypingDecoderModel) {
        guard let file = try? Data(contentsOf: url, options: .alwaysMapped), file.count > Self.header else { return nil }
        func u32(_ at: Int) -> Int { file.withUnsafeBytes { Int($0.loadUnaligned(fromByteOffset: at, as: UInt32.self)) } }
        func floats(_ at: Int, _ count: Int) -> [Float] {
            file.withUnsafeBytes { raw in (0..<count).map { raw.loadUnaligned(fromByteOffset: at + 4 * $0, as: Float.self) } }
        }
        // "SHTR" v1, for the dictionary it was trained on.
        guard u32(0) == 0x5254_4853, u32(4) == 1, u32(8) == model.wordCount, u32(12) == model.bigramCount, u32(20) == Self.inputs else { return nil }
        let hidden = u32(16), size = hidden * (Self.inputs + 2) + Self.own, letters = 28 * 28 * 28
        let spellingAt = Self.header + 4 * size, languagesAt = spellingAt + 4 * letters
        guard (1...256).contains(hidden), file.count == languagesAt + Self.languagesPerWord * model.wordCount else { return nil }
        self.model = model
        self.hidden = hidden
        threshold = floats(24, 1)[0]
        weights = floats(Self.header, size)
        spelling = floats(spellingAt, letters)
        languages = file[languagesAt...]
    }

    /// How far each of `readings` scores above `typed` (both lowercase), in order. `context`: the
    /// words just before, the nearest last (`AutocorrectEngine.previousWords`). `personal`: the
    /// spellings the costs were worked out with; a word only you use is read as one of the
    /// language being typed.
    func margins(
        typed: String, literalCost: Double, isWord: Bool, readings: [TypingDecoder.Reading], context: [String], personal: PersonalSpellings? = nil
    ) -> [Float] {
        func own(_ word: String) -> Bool { personal?.knows(word) == true }
        func personalized(_ cost: Double, _ word: String) -> Double { personal?.cost(of: word, shipped: cost) ?? cost }
        var hindi: Float = 0, marathi: Float = 0, known: Float = 0, previous: Int?
        for word in context.suffix(Self.contextWords) {
            previous = model.index(of: word)
            guard let previous else { continue }
            let share = share(previous)
            hindi += share.hindi
            marathi += share.marathi
            known += 1
        }
        if known > 0 { hindi /= known; marathi /= known }

        let parameters = TypingDecoder.Parameters()
        let unknown = parameters.unknownCost, literalUnknown = isWord ? parameters.unknownValidCost : unknown
        let literal = model.index(of: typed), typedBytes = Array(typed.utf8)
        let literalLM = personalized(languageCost(literal, after: previous, unknown: literalUnknown), typed), literalSpelling = spell(typedBytes)
        let least = readings.reduce(literalCost) { min($0, $1.cost) }, count = Float(readings.count + 1)
        let shared: [Float] = [
            hindi, marathi, known / 4, literal == nil && !own(typed) ? 1 : 0, literalSpelling, Float(literalLM / 10),
            !context.isEmpty && previous == nil ? 1 : 0, count / 4,
        ]
        func score(_ text: String, cost: Double, rank: Int) -> Float {
            let isLiteral = rank == 0, bytes = Array(text.utf8)
            let halves = text.split(separator: " ", maxSplits: 1).map(String.init)
            let word = isLiteral ? literal : model.index(of: halves[0])
            let second = halves.count > 1 ? model.index(of: halves[1]) : nil
            let none = isLiteral ? literalUnknown : unknown
            // Splits are costed by the shipped model alone (`TypingDecoder.splitReadings`).
            func mine(_ cost: Double) -> Double { halves.count > 1 ? cost : personalized(cost, text) }
            let lm = isLiteral ? literalLM
                : mine(languageCost(word, after: previous, unknown: none)) + (halves.count > 1 ? languageCost(second, after: word, unknown: none) : 0)
            let unigram = mine(word.map { model.unigramCost($0) } ?? none)
            let isKnown = word != nil || own(text)
            var language: (hindi: Float, marathi: Float) = word.map { share($0) } ?? (isKnown ? (hindi, marathi) : (0, 0))
            if let second {
                let other = share(second)
                language = ((language.hindi + other.hindi) / 2, (language.marathi + other.marathi) / 2)
            }
            let substitutions = isLiteral || bytes.count != typedBytes.count ? 0 : zip(bytes, typedBytes).count { $0 != $1 }
            let x: [Float] = [
                Float((cost - least) / 10), isLiteral ? 1 : 0, isLiteral && isWord ? 1 : 0, Float(lm / 10), Float(unigram / 10),
                Float(bytes.count) / 10, halves.count > 1 ? 1 : 0, Float(rank) / 4, isKnown ? 0 : 1,
                isKnown && lm < unigram + 0.9 ? 1 : 0, Float((cost - Self.languageWeight * lm) / 10),
                language.hindi, language.marathi, language.hindi * hindi, language.marathi * marathi,
                isLiteral ? literalSpelling : spell(bytes), Float(bytes.count - typedBytes.count) / 4,
                bytes.first == typedBytes.first ? 1 : 0, Float(substitutions) / 4,
            ] + shared
            let bias = hidden * Self.inputs, last = bias + hidden, direct = last + hidden
            var y: Float = 0
            for i in 0..<Self.own { y += weights[direct + i] * x[i] }
            for j in 0..<hidden {
                var sum = weights[bias + j]
                for i in 0..<Self.inputs { sum += weights[j * Self.inputs + i] * x[i] }
                y += max(sum, 0) * weights[last + j]
            }
            return y
        }
        let kept = score(typed, cost: literalCost, rank: 0)
        return readings.enumerated().map { score($1.text.lowercased(), cost: $1.cost, rank: $0 + 1) - kept }
    }

    /// Whether `word` is more Hindi's or Marathi's than English's.
    func isIndic(_ word: String) -> Bool {
        guard let share = model.index(of: word.lowercased()).map({ share($0) }) else { return false }
        return share.hindi > 0 || share.marathi > 0
    }

    /// The language weight of the English decoder's costs, which the network was trained on.
    private static let languageWeight = TypingDecoder.Parameters.tuned(for: "en").lmWeight

    private func share(_ word: Int) -> (hindi: Float, marathi: Float) {
        languages.withUnsafeBytes { raw in
            let raw = raw.bindMemory(to: Int8.self), at = Self.languagesPerWord * word
            return (Float(raw[at]) / 127, Float(raw[at + 1]) / 127)
        }
    }

    private func languageCost(_ word: Int?, after previous: Int?, unknown: Double) -> Double {
        guard let word else { return unknown }
        let backoff = 0.92 + model.unigramCost(word)
        guard let previous, let pair = model.bigramCost(previous, word) else { return backoff }
        return min(pair, backoff)
    }

    /// The mean cost of a letter of `text`, its end included.
    private func spell(_ text: [UInt8]) -> Float {
        var a = 0, b = 0, sum: Float = 0
        for i in 0...text.count {
            let c = i == text.count ? 0 : (97...122).contains(text[i]) ? Int(text[i]) - 96 : 27
            sum += spelling[(a * 28 + b) * 28 + c]
            (a, b) = (b, c)
        }
        return sum / Float(text.count + 1)
    }
}
