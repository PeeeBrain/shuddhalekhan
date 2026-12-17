import CoreGraphics
import Foundation

// Simulated typists type words sampled from the English model's own word list, tap by tap on
// an iPhone's letters page. The keys under their taps decide what was typed, and every word is
// read by Spatial autocorrect twice on the same taps: with the stock key centres, and with Adaptive
// touch's learned ones, as `AutocorrectEngine` reads them. Adaptive touch learns as the keyboard
// teaches it: words left as typed, picked suggestions, and undone false corrections.
//
// It fails when Adaptive touch makes more false corrections than the stock centres, when it
// doesn't help a typist who taps off centre, or when Reset Tap Learning leaves centres in use.

struct RNG {
    var state: UInt64

    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }

    mutating func uniform() -> Double { Double(next() >> 11) / Double(1 << 53) }

    mutating func gaussian() -> Double {
        let u = max(uniform(), 1e-12), v = uniform()
        return (-2 * log(u)).squareRoot() * cos(2 * .pi * v)
    }
}

/// Where a typist's taps land: the key's centre, moved by `aim` (in keycaps), plus noise (in key pitches).
struct Typist {
    var name: String
    var aim: (KeyboardKey) -> CGVector

    func tap(_ key: KeyboardKey, _ layout: KeyboardLayout, noise: Double, _ rng: inout RNG) -> CGPoint {
        let a = aim(key)
        let pitch = CGSize(width: layout.letterWidth + layout.metrics.gap, height: layout.metrics.keyHeight + layout.metrics.rowGap)
        return CGPoint(
            x: key.frame.midX + a.dx * key.frame.width + rng.gaussian() * noise * pitch.width,
            y: key.frame.midY + a.dy * key.frame.height + rng.gaussian() * noise * pitch.height
        )
    }
}

/// The model's 20,000 commonest plain words of two letters or more, sampled by frequency.
struct Corpus {
    var words: [String] = []
    var cumulative: [Double] = []

    init(model: TypingDecoderModel) {
        var scored: [(word: String, cost: Double)] = []
        for i in 0..<model.wordCount {
            let w = model.word(i)
            guard w.count >= 2, w.count <= 12, w.allSatisfy({ $0 >= "a" && $0 <= "z" }) else { continue }
            scored.append((w, model.unigramCost(i)))
        }
        scored.sort { $0.cost < $1.cost }
        var sum = 0.0
        for (word, cost) in scored.prefix(20_000) {
            sum += exp(-cost)
            words.append(word)
            cumulative.append(sum)
        }
    }

    func sample(_ rng: inout RNG) -> String {
        let r = rng.uniform() * cumulative.last!
        var lo = 0, hi = cumulative.count - 1
        while lo < hi {
            let mid = (lo + hi) / 2
            if cumulative[mid] < r { lo = mid + 1 } else { hi = mid }
        }
        return words[lo]
    }
}

struct Tally {
    var words = 0, mistyped = 0, recovered = 0, offered = 0, wrongFix = 0, clean = 0, falseFix = 0, errors = 0
    /// Words this reading got right and the stock one wrong, and the reverse.
    var fixed = 0, broken = 0
    /// Words this reading corrected that the stock one left alone, right or wrong.
    var unbacked = 0

    /// `stockFix`: what the stock reading put in, nil for none; leave it out for the stock reading itself.
    mutating func add(intended: String, typed: String, decision: TypingDecoder.Decision?, stockFix: String?? = .none) {
        words += 1
        let fix = decision?.replacement
        let stockRight = stockFix.map { ($0 ?? typed) == intended }
        if case .some(nil) = stockFix, fix != nil { unbacked += 1 }
        let right = (fix ?? typed) == intended
        if !right { errors += 1 }
        if let stockRight {
            if right && !stockRight { fixed += 1 }
            if stockRight && !right { broken += 1 }
        }
        if typed == intended {
            clean += 1
            if fix != nil { falseFix += 1 }
        } else {
            mistyped += 1
            if fix == intended { recovered += 1 } else if fix != nil { wrongFix += 1 }
            if fix == intended || decision?.readings.contains(where: { $0.text == intended }) == true { offered += 1 }
        }
    }

    static func + (a: Tally, b: Tally) -> Tally {
        Tally(
            words: a.words + b.words, mistyped: a.mistyped + b.mistyped, recovered: a.recovered + b.recovered,
            offered: a.offered + b.offered, wrongFix: a.wrongFix + b.wrongFix, clean: a.clean + b.clean,
            falseFix: a.falseFix + b.falseFix, errors: a.errors + b.errors, fixed: a.fixed + b.fixed, broken: a.broken + b.broken,
            unbacked: a.unbacked + b.unbacked
        )
    }

    func line(_ label: String) -> String {
        func pct(_ a: Int, _ b: Int) -> String { b == 0 ? "-" : String(format: "%.2f%%", 100 * Double(a) / Double(b)) }
        var out = "  \(label.padding(toLength: 10, withPad: " ", startingAt: 0))word errors \(pct(errors, words))"
            + " | mistaps recovered \(pct(recovered, mistyped)), offered \(pct(offered, mistyped)), wrongly fixed \(pct(wrongFix, mistyped))"
            + " | false corrections \(falseFix)/\(clean)"
        if fixed + broken > 0 { out += " | vs stock: \(fixed) fixed, \(broken) broken" }
        if unbacked > 0 { out += " | \(unbacked) corrected where stock left the word" }
        return out
    }
}

@MainActor
struct Replay {
    let decoder: TypingDecoder
    let layout: KeyboardLayout
    let stock: TypingDecoder.Keys
    let letterKeys: [Character: KeyboardKey]
    let corpus: Corpus
    let noise: Double

    /// Spatial autocorrect as `AutocorrectEngine.decoderDecision` reads taps (with `literalIsValid`
    /// left to the model): the personal centres decide, and a replacement stands only when the stock
    /// centres correct the word too and clear that replacement by the margin. `guarded: false` drops
    /// both checks, to show what they cost.
    func decide(taps: [CGPoint], typed: String, previous: String?, personal: TypingDecoder.Keys?, guarded: Bool = true) -> TypingDecoder.Decision? {
        let stockDecision = decoder.decide(taps: taps, typed: typed, previous: previous, literalIsValid: false, keys: stock)
        guard let personal, personal != stock else { return stockDecision }
        var decision = decoder.decide(taps: taps, typed: typed, previous: previous, literalIsValid: false, keys: personal)
        guard guarded, let replacement = decision?.replacement else { return decision }
        if stockDecision?.replacement == nil {
            decision?.replacement = nil
            return decision
        }
        func clears(_ reading: String) -> Bool? {
            decoder.replaces(with: reading, taps: taps, typed: typed, previous: previous, literalIsValid: false, keys: stock)
        }
        switch clears(replacement) {
        case true?:
            break
        case false?:
            let readings = decision?.readings ?? []
            decision?.replacement = readings.lazy.map(\.text).first { $0 != replacement && clears($0) == true }
        case nil:
            decision?.replacement = stockDecision?.replacement
        }
        return decision
    }

    /// Taps for `word`, and the letters the keys under them typed. A tap off the letter keys is
    /// tapped again, as the typist would.
    func type(_ word: String, by typist: Typist, _ rng: inout RNG) -> (taps: [CGPoint], typed: String) {
        var taps: [CGPoint] = [], typed = ""
        for c in word {
            while true {
                let p = typist.tap(letterKeys[c]!, layout, noise: noise, &rng)
                guard let hit = layout.hitTest(p)?.character, hit.count == 1, hit.first!.isLetter else { continue }
                taps.append(p)
                typed += hit.lowercased()
                break
            }
        }
        return (taps, typed)
    }

    /// `words` words in sessions of 60; Adaptive touch learns from what the user then does.
    func run(_ words: Int, typist: Typist, touch: AdaptiveTouch, seed: UInt64) -> (stock: Tally, adaptive: Tally, unguarded: Tally) {
        var rng = RNG(state: seed)
        var stock = Tally(), adaptive = Tally(), unguarded = Tally()
        var text = ""
        var previous: String?
        for n in 0..<words {
            if n % 60 == 0 {
                touch.beginSession()
                text = ""
                previous = nil
            }
            let intended = corpus.sample(&rng)
            let (taps, typed) = type(intended, by: typist, &rng)
            let offsets = touch.offsets(for: layout)
            let personal = offsets.isEmpty ? nil : TypingDecoder.Keys(layout: layout, offsets: offsets)
            let s = decide(taps: taps, typed: typed, previous: previous, personal: nil)
            let a = decide(taps: taps, typed: typed, previous: previous, personal: personal)
            stock.add(intended: intended, typed: typed, decision: s)
            adaptive.add(intended: intended, typed: typed, decision: a, stockFix: .some(s?.replacement))
            unguarded.add(
                intended: intended, typed: typed,
                decision: decide(taps: taps, typed: typed, previous: previous, personal: personal, guarded: false), stockFix: .some(s?.replacement)
            )

            for (i, c) in typed.enumerated() { touch.typed(String(c), down: taps[i], slid: false) }
            let before = text + typed
            if let fix = a?.replacement {
                touch.finish(token: typed, corrected: fix, before: before)
                if fix != intended, typed == intended {
                    // A false correction, undone: what was typed stays.
                    touch.undone(original: typed)
                    touch.finish(token: typed, before: before)
                } else if fix != intended {
                    // Wrongly fixed: erased and typed again, which teaches nothing.
                    touch.forget()
                }
            } else if typed == intended {
                touch.finish(token: typed, before: before)
            } else if a?.readings.contains(where: { $0.text == intended }) == true {
                touch.picked(token: typed, replacement: intended, overCorrection: false, before: before)
            } else {
                touch.forget()
            }
            // Whatever happened, the field ends with the word meant.
            text += intended + " "
            previous = intended
        }
        return (stock, adaptive, unguarded)
    }
}

@main
struct AdaptiveTouchReplay {
    @MainActor static func main() {
        let args = CommandLine.arguments
        guard args.count >= 2, let model = TypingDecoderModel(url: URL(fileURLWithPath: args[1])) else {
            print("usage: replay <en.typingmodel> [learnWords] [testWords] [seeds] [noisePitches]")
            exit(2)
        }
        let learnWords = args.count > 2 ? Int(args[2])! : 3000
        let testWords = args.count > 3 ? Int(args[3])! : 2000
        let seeds = args.count > 4 ? Int(args[4])! : 2
        let noise = args.count > 5 ? Double(args[5])! : 0.2

        let layout = KeyboardLayout(width: 402)  // iPhone 17 Pro, portrait
        var letterKeys: [Character: KeyboardKey] = [:]
        for key in layout.keys {
            if let c = key.character, c.count == 1, c.first!.isLetter { letterKeys[Character(c.lowercased())] = key }
        }
        let replay = Replay(
            decoder: TypingDecoder(model: model), layout: layout, stock: TypingDecoder.Keys(layout: layout)!,
            letterKeys: letterKeys, corpus: Corpus(model: model), noise: noise
        )
        let middle = layout.width / 2
        let onCentre = Typist(name: "on centre") { _ in .zero }
        let lowRight = Typist(name: "low and right") { _ in CGVector(dx: 0.18, dy: 0.22) }
        let inward = Typist(name: "thumbs reach inward") { k in CGVector(dx: k.frame.midX < middle ? 0.22 : -0.22, dy: 0.15) }
        // A grip change: learned low, then taps on centre.
        let low = Typist(name: "low") { _ in CGVector(dx: 0, dy: 0.25) }
        // Who Adaptive touch learns from, who then types, and whether they tap off centre.
        let scenarios: [(learner: Typist, tester: Typist, offCentre: Bool)] = [
            (onCentre, onCentre, false),
            (lowRight, lowRight, true),
            (inward, inward, true),
            (low, onCentre, false),
        ]

        print("Typing noise \(noise) key pitch; Adaptive touch learns \(learnWords) words, then \(testWords) words are read, \(seeds) seeds.")
        var failures: [String] = []
        for (index, (learner, tester, offCentre)) in scenarios.enumerated() {
            var stock = Tally(), adaptive = Tally(), unguarded = Tally()
            var inUse = 0
            for seed in 0..<seeds {
                let defaults = UserDefaults(suiteName: "adaptive-touch-replay.\(index).\(seed).\(ProcessInfo.processInfo.processIdentifier)")!
                let touch = AdaptiveTouch(storage: .memory, settings: AdaptiveTouchSettings(defaults: defaults))
                _ = replay.run(learnWords, typist: learner, touch: touch, seed: UInt64(1000 * seed + 100 + index))
                let test = replay.run(testWords, typist: tester, touch: touch, seed: UInt64(1000 * seed + 900 + index))
                stock = stock + test.stock
                adaptive = adaptive + test.adaptive
                unguarded = unguarded + test.unguarded
                if touch.isActive { inUse += 1 }
            }
            let name = learner.name == tester.name ? learner.name : "\(learner.name), then \(tester.name)"
            print("\(name) (\(stock.mistyped * 100 / max(1, stock.words))% of words mistyped; learned centres in use after \(inUse)/\(seeds) runs)")
            print(stock.line("stock"))
            print(adaptive.line("adaptive"))
            print(unguarded.line("unguarded"))
            if adaptive.falseFix > stock.falseFix { failures.append("\(name): more false corrections than stock") }
            if adaptive.unbacked > 0 { failures.append("\(name): corrected \(adaptive.unbacked) words stock left alone") }
            if offCentre, adaptive.fixed <= adaptive.broken { failures.append("\(name): no better than stock") }
        }

        // Reset Tap Learning reaches a keyboard that is running, and centres it learned stop.
        let defaults = UserDefaults(suiteName: "adaptive-touch-replay.reset.\(ProcessInfo.processInfo.processIdentifier)")!
        let settings = AdaptiveTouchSettings(defaults: defaults)
        settings.isEnabled = true
        if let touch = AdaptiveTouch.sharedIfEnabled(settings: settings, persistent: false) {
            _ = replay.run(learnWords, typist: lowRight, touch: touch, seed: 7)
            let learned = !touch.offsets(for: layout).isEmpty
            failures += reportProblems(AdaptiveTouch.report(touch, settings: settings), aim: (18, 22), active: true)
            let resetAt = Date().timeIntervalSince1970
            let applied = AdaptiveTouch.reset(at: resetAt, settings: settings)
            if !learned { failures.append("reset: nothing learned to reset") }
            if !applied || touch.isActive || !touch.offsets(for: layout).isEmpty { failures.append("reset: learned centres still in use") }
            if AdaptiveTouch.reset(at: resetAt, settings: settings) { failures.append("reset: the same reset applied twice") }
            let afterReset = AdaptiveTouch.report(touch, settings: settings)
            if afterReset.resetAt != resetAt || afterReset.taps != 0 || afterReset.keys?.landTaps.contains(where: { $0 > 0 }) != false {
                failures.append("report: still shows what was learned before the reset")
            }
        } else {
            failures.append("reset: Adaptive touch did not start")
        }

        let off = AdaptiveTouch.report(nil, settings: settings)
        if off.enabled || off.keys != nil || off.taps != 0 { failures.append("report: shows learning while off") }

        if failures.isEmpty {
            print("OK")
        } else {
            failures.forEach { print("FAIL \($0)") }
            exit(1)
        }
    }

    /// Settings › Keyboard › Typing Intelligence draws this report: it must cross the session as a
    /// valid request, and its average landing points must show where the typist aimed (hundredths
    /// of a keycap), with personal centres moved the same way.
    static func reportProblems(_ report: KeyboardSession.TapLearning, aim: (x: Int, y: Int), active: Bool) -> [String] {
        var problems: [String] = []
        let token = String(repeating: "a", count: 44)
        guard let data = KeyboardSession.encode(KeyboardSession.Request(token: token, command: nil, tapLearning: report)) else {
            return ["report: does not encode"]
        }
        if data.count > KeyboardSession.maxRequestBytes { problems.append("report: \(data.count) bytes, over the request limit") }
        if KeyboardSession.decodeRequest(data, token: token, now: KeyboardSession.nowMs())?.tapLearning != report {
            problems.append("report: rejected by the app or changed on the way")
        }
        guard let keys = report.keys, keys.letters.count == 26 else { return problems + ["report: no letter keys"] }
        if !report.enabled || report.saved || report.active != active || report.taps < report.neededTaps {
            problems.append("report: wrong status \(report)")
        }
        var w = 0, x = 0, y = 0, cx = 0, cy = 0
        for i in keys.letters.indices where keys.landTaps[i] > 0 {
            w += keys.landTaps[i]
            x += keys.landX[i] * keys.landTaps[i]
            y += keys.landY[i] * keys.landTaps[i]
            cx += keys.centreX[i]
            cy += keys.centreY[i]
        }
        guard w > 0 else { return problems + ["report: no taps behind any key"] }
        let mean = (x: x / w, y: y / w)
        print("report: \(data.count) bytes, \(report.taps) taps; average landing \(mean.x), \(mean.y) hundredths for aim \(aim.x), \(aim.y); centres moved \(cx / 26), \(cy / 26)")
        if abs(mean.x - aim.x) > 5 || abs(mean.y - aim.y) > 5 { problems.append("report: average landing \(mean) is not where the typist aimed") }
        if cx <= 0 || cy <= 0 { problems.append("report: personal centres did not move toward the taps") }
        return problems
    }
}
