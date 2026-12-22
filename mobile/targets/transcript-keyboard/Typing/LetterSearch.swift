import CoreGraphics
import Foundation

/// The dictionary's words that a swipe's letter probabilities (`SwipeNet`) spell, best first. It
/// walks the typing model's sorted word list, so words that begin alike share the work, and leaves
/// a beginning as soon as nothing that starts with it can be likely enough. A doubled letter is
/// swiped as one, and an apostrophe not at all.
nonisolated struct LetterSearch {
    /// How much the word before counts beside the letters.
    static let languageWeight = 0.7
    /// The least probable beginning followed, and the same for a scrawl that spells no word above it.
    private static let floor: Float = 1e-6, scrawlFloor: Float = 1e-9
    /// A beginning's keys, at most.
    private static let deepest = 39

    let words: SwipeDecoder
    private let model: TypingDecoderModel
    /// Each letter code's key, 0 to 25; -1 for the apostrophe.
    private let key: [Int]

    init(_ words: SwipeDecoder) {
        self.words = words
        let model = words.model
        self.model = model
        key = model.characters.indices.map { code in
            guard code > 0, let ascii = model.characters[Int(model.baseCodes[code])].asciiValue, (97...122).contains(ascii) else { return -1 }
            return Int(ascii) - 97
        }
    }

    /// `letters`: `SwipeNet.read`'s probabilities.
    func decode(_ letters: [Float], previous: String?, limit: Int) -> [SwipeDecoder.Candidate] {
        let before = previous.flatMap { model.index(of: $0.lowercased()) }
        var found = find(letters, after: before, floor: Self.floor)
        // A word left out costs at least -ln(floor), so one found under that is the best there is.
        if (found.lazy.map(\.cost).min() ?? .infinity) > -log(Double(Self.floor)) {
            found = find(letters, after: before, floor: Self.scrawlFloor)
        }
        var best: [(cost: Double, id: Int)] = []
        for f in found where best.count < limit || f.cost < best[best.count - 1].cost {
            best.insert(f, at: best.firstIndex { $0.cost > f.cost } ?? best.count)
            if best.count > limit { best.removeLast() }
        }
        return best.map { SwipeDecoder.Candidate(text: $0.id >= 0 ? model.word($0.id) : words.extraWords.texts[-1 - $0.id], cost: $0.cost) }
    }

    /// Every word spelled with at least `floor`, as its index in the model or -1 - n for extra word n.
    private func find(_ letters: [Float], after before: Int?, floor: Float) -> [(cost: Double, id: Int)] {
        let steps = SwipeNet.steps, extra = words.extraWords, never = words.neverSuggest
        var found: [(cost: Double, id: Int)] = []
        // Row r: the probability, by step, of having spelled a beginning's first r keys and no more.
        withUnsafeTemporaryAllocation(of: Float.self, capacity: (Self.deepest + 1) * steps) { rows in letters.withUnsafeBufferPointer { p in
            let rows = rows.baseAddress!, blank = p.baseAddress!
            var none: Float = 1
            for t in 0..<steps { none *= blank[t]; rows[t] = none }
            /// Spells one more key from `row` into the next; the probability it was ever spelled.
            @inline(__always) func spell(_ k: Int, from row: Int) -> Float {
                let y = blank + (k + 1) * steps, parent = rows + row * steps, own = parent + steps
                var into: Float = row == 0 ? 1 : 0, rested: Float = 0, held: Float = 0, mass: Float = 0
                for t in 0..<steps {
                    let arrives = into * y[t]
                    mass += arrives
                    let stays = held * y[t] + arrives
                    rested = (rested + held) * blank[t]
                    held = stays
                    own[t] = rested + held
                    into = parent[t]
                }
                return mass
            }
            func cost(_ row: Int) -> Double { -log(Double(rows[(row + 1) * steps - 1]) + 1e-38) }
            func visit(_ lo: Int, _ hi: Int, depth: Int, row: Int, last: Int) {
                var i = lo
                if model.length(i) == depth {
                    if row >= 2, !words.extraIndices.contains(i), !never.words.contains(i), !never.follows(i, after: before) {
                        found.append((cost(row) + Self.languageWeight * modelCost(i, after: before), i))
                    }
                    i += 1
                }
                while i < hi {
                    let code = model.byte(i, depth)
                    let end = hi - i == 1 ? hi : model.narrow(i, hi, depth: depth, byte: code).1
                    let k = key[code]
                    if k < 0 || k == last {
                        visit(i, end, depth: depth + 1, row: row, last: last)
                    } else if row < Self.deepest - 1, spell(k, from: row) >= floor {
                        visit(i, end, depth: depth + 1, row: row + 1, last: k)
                    }
                    i = end
                }
            }
            visit(0, model.wordCount, depth: 0, row: 0, last: -1)
            for n in 0..<extra.count {
                if let word = extra.modelIndex[n], never.words.contains(word) || never.follows(word, after: before) { continue }
                var row = 0, last = -1, likely = true
                for code in extra.codes[n] where key[Int(code)] >= 0 && key[Int(code)] != last {
                    last = key[Int(code)]
                    guard row < Self.deepest - 1, spell(last, from: row) >= floor else { likely = false; break }
                    row += 1
                }
                if likely, row >= 2 { found.append((cost(row) + Self.languageWeight * extraCost(n, after: before), -1 - n)) }
            }
        } }
        return found
    }

    private func modelCost(_ word: Int, after previous: Int?) -> Double {
        let backoff = 0.92 + model.unigramCost(word)
        guard let previous, let pair = model.bigramCost(previous, word) else { return backoff }
        return min(pair, backoff)
    }

    /// As `SwipeDecoder` weighs a contraction: by its first word after the word before.
    private func extraCost(_ n: Int, after previous: Int?) -> Double {
        let extra = words.extraWords
        var own = 0.92 + extra.costs[n]
        if let head = extra.heads[n], let previous {
            let alone = 0.92 + model.unigramCost(head)
            own += (model.bigramCost(previous, head) ?? alone + words.parameters.contractionMissingPair) - alone
        }
        return extra.modelIndex[n].map { min(own, modelCost($0, after: previous)) } ?? own
    }
}

nonisolated extension SwipeDecoder {
    /// The network's share of a word's cost beside its shape's, chosen on validation swipes.
    private static let netShare = 0.7
    /// Words each reader brings, whatever the caller asks for.
    private static let listed = 12

    /// `decode` with the network's reading beside the shape's: the words either lists, by their
    /// weighted costs. A word only one lists costs the other a nat over the worst it lists. Without
    /// a network, or on keys it doesn't know, the shape alone.
    func decode(_ path: [CGPoint], times: [TimeInterval], keys: TypingDecoder.Keys, previous: String?, limit: Int, net: SwipeNet?) -> [Candidate] {
        guard let letters = net?.read(path, times: times, keys: keys) else {
            return decode(path, times: times, keys: keys, previous: previous, limit: limit)
        }
        let spelled = LetterSearch(self).decode(letters, previous: previous, limit: Self.listed)
        let drawn = decode(path, times: times, keys: keys, previous: previous, limit: Self.listed)
        let unspelled = (spelled.last?.cost ?? 0) + 1, undrawn = (drawn.map(\.cost).max() ?? 0) + 1
        var costs: [String: (net: Double, shape: Double)] = [:]
        for c in spelled { costs[c.text] = (c.cost, undrawn) }
        for c in drawn { costs[c.text] = (costs[c.text]?.net ?? unspelled, c.cost) }
        return costs
            .map { Candidate(text: $0.key, cost: Self.netShare * $0.value.net + (1 - Self.netShare) * $0.value.shape) }
            .sorted { ($0.cost, $0.text) < ($1.cost, $1.text) }
            .prefix(limit).map { $0 }
    }
}
