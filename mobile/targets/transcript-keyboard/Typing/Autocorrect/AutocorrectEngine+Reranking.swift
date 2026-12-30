import CoreGraphics

/// Autocorrect with `TapReranker`: the network, not the decoder's margins, says whether space
/// changes the word and to what. Used only with the word list the network was trained for.
@MainActor
extension AutocorrectEngine {
    /// Spatial autocorrect's decision for `token`, as the network makes it: the best reading that
    /// scores past its threshold above what you typed, and the strip's readings by score. Nil
    /// leaves it to the decoder's own decision where the network was never taught to judge: when
    /// that puts in two words for a missed space ("ofthe"), an apostrophe ("theyre") or one of your
    /// own words, or what you typed is yours. After a Hindi or Marathi word it may only add the
    /// space or apostrophe, not change letters too ("kasa ahes" is not "kasa she's"). As there, no
    /// `isOwnCapitals` reading goes in, nor one that `baseline` (the centres without Adaptive
    /// touch's) wouldn't put in too.
    func rerankedDecision(
        _ reranker: TapReranker, _ decoder: TypingDecoder, taps: [CGPoint], typed token: String,
        context: [String], valid: Bool, keys: TypingDecoder.Keys, baseline: TypingDecoder.Keys?
    ) -> TypingDecoder.Decision? {
        let typed = token.lowercased(), model = decoder.model
        guard let letters = model.encode(typed), decoder.userWords.index(of: letters) == nil else { return nil }
        let isWord = valid || model.index(ofCodes: letters) != nil
        func judges(_ text: String) -> Bool {
            text.allSatisfy(\.isLetter) && (model.index(of: text.lowercased()) != nil || decoder.personal?.knows(text.lowercased()) == true)
        }
        /// The decoder's readings with the network's scores, best first.
        func read(_ keys: TypingDecoder.Keys) -> (decision: TypingDecoder.Decision, scored: [(reading: TypingDecoder.Reading, margin: Float)])? {
            guard let decision = decoder.decide(taps: taps, typed: typed, previous: context.last, literalIsValid: valid, keys: keys) else { return nil }
            let margins = reranker.margins(typed: typed, literalCost: decision.literalCost, isWord: isWord, readings: decision.readings, context: context, personal: decoder.personal)
            return (decision, zip(decision.readings, margins).map { ($0, $1) }.sorted { $0.margin > $1.margin })
        }
        guard let first = read(keys) else { return nil }
        var decision = first.decision
        if let replacement = decision.replacement, !judges(replacement) {
            let onlyAdds = replacement.allSatisfy(\.isLetter) || replacement.lowercased().filter(\.isLetter) == typed
            if onlyAdds || !(context.last.map(reranker.isIndic) ?? false) { return nil }
        }
        var passing = first.scored.filter { $0.margin > reranker.threshold && judges($0.reading.text) && !isOwnCapitals($0.reading.text, typed: token) }
        if !passing.isEmpty, let baseline {
            let allowed = read(baseline)?.scored.filter { $0.margin > reranker.threshold }.map(\.reading.text) ?? []
            passing.removeAll { !allowed.contains($0.reading.text) }
        }
        decision.replacement = passing.first?.reading.text
        decision.readings = first.scored.map(\.reading)
        return decision
    }

    /// Whether `word` and the word before it are both more Hindi's or Marathi's than English's:
    /// then a spelling the English dictionary has only as a name is an ordinary word.
    func isIndicInContext(_ word: String, after previous: String?) -> Bool {
        guard let reranker, let previous else { return false }
        return reranker.isIndic(word) && reranker.isIndic(previous)
    }
}
