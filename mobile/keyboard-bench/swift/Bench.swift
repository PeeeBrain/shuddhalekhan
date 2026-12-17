// Drives the keyboard's own decoders, compiled unchanged from `targets/transcript-keyboard/Typing`,
// over synthetic taps and swipes of held-out sentences, and logs every decision as one JSON line.
// The touches are synthetic: each word's taps and swipe come from a generator seeded by the
// sentence, so every model reads the very same touches. The swipe generator is a port of Hex's
// (android/benchmark/typing/swipe_paths.py, MIT, anomalyco/hex at f38e9fc).
//
//     bench <model.typingmodel> <sentences.tsv> <tap|swipe> <noise> <out.jsonl>
//
// sentences.tsv: set, sentence id, then the sentence's words separated by spaces.

import CoreGraphics
import Foundation
#if canImport(Glibc)
import Glibc
#endif

struct SplitMix64 {
    var state: UInt64
    init(_ seed: UInt64) { state = seed &+ 0x9E37_79B9_7F4A_7C15 }
    mutating func next() -> UInt64 {
        state = state &+ 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
    mutating func unit() -> Double { Double(next() >> 11) / Double(UInt64(1) << 53) }
    mutating func uniform(_ a: Double, _ b: Double) -> Double { a + (b - a) * unit() }
    mutating func gaussian() -> Double {
        let u1 = max(unit(), 1e-12), u2 = unit()
        return (-2 * log(u1)).squareRoot() * cos(2 * Double.pi * u2)
    }
}

/// FNV-1a, so a sentence's seed is the same on every platform and run.
func seed(_ text: String) -> UInt64 {
    var h: UInt64 = 0xCBF2_9CE4_8422_2325
    for b in text.utf8 { h = (h ^ UInt64(b)) &* 0x100_0000_01B3 }
    return h
}

/// Tap spread as a share of the key pitch. Typical fingers land within a key most of the time;
/// sloppy ones (thumbs on the move) miss a neighbour often.
let tapNoise: [String: (x: Double, y: Double)] = ["typical": (0.2, 0.18), "sloppy": (0.3, 0.27)]

struct SwipeNoise {
    var sloppiness = 0.25, offset = 0.08, via = 0.22, start = 0.18, end = 0.22, cut = 0.5
    var overshoot = (-0.1, 0.35), tremor = 0.025, rate = 120.0, speed = (0.6, 1.5)
}

let swipeNoise: [String: SwipeNoise] = [
    "typical": SwipeNoise(),
    "sloppy": SwipeNoise(offset: 0.15, via: 0.36, start: 0.3, end: 0.42, cut: 0.8, overshoot: (-0.25, 0.7), tremor: 0.055, speed: (0.45, 1.2)),
]

func length(_ x: Double, _ y: Double) -> Double { (x * x + y * y).squareRoot() }

/// Hex's swipeTimed in key pitches: via points around each key, rounded corners, an overshoot
/// or a trim at the end, a slow wobble, sampled in time on a minimum-jerk profile.
func swipe(_ centres: [(Double, Double)], _ n: SwipeNoise, _ s: Double, _ rng: inout SplitMix64, onLetter: (Double, Double) -> Bool) -> ([(Double, Double)], [Double]) {
    let m = centres.count
    let ox = rng.gaussian() * n.offset * s, oy = rng.gaussian() * n.offset * s
    var via: [(Double, Double)] = []
    for (j, (cx, cy)) in centres.enumerated() {
        let sd = (j == 0 ? n.start : j == m - 1 ? n.end : n.via) * s
        let gx = rng.gaussian() * sd
        var v = ((cx + ox) + gx, (cy + oy) + rng.gaussian() * sd)
        var tries = 0
        while j == 0, !onLetter(v.0, v.1), tries < 50 {
            let gx = rng.gaussian() * sd
            v = ((cx + ox * 0.5) + gx, (cy + oy * 0.5) + rng.gaussian() * sd)
            tries += 1
        }
        if j == 0, !onLetter(v.0, v.1) { v = (cx, cy) }
        via.append(v)
    }
    var path = [via[0]], anchors = [0]
    func lineTo(_ p: (Double, Double)) {
        let a = path[path.count - 1]
        let steps = max(1, Int(length(p.0 - a.0, p.1 - a.1) / 0.05))
        for k in 1...steps { path.append((a.0 + (p.0 - a.0) * (Double(k) / Double(steps)), a.1 + (p.1 - a.1) * (Double(k) / Double(steps)))) }
    }
    if m > 2 {
        for j in 1..<(m - 1) {
            let a = via[j - 1], b = via[j], c = via[j + 1]
            let lin = length(b.0 - a.0, b.1 - a.1), lout = length(c.0 - b.0, c.1 - b.1)
            guard lin > 1e-6, lout > 1e-6 else { lineTo(b); anchors.append(path.count - 1); continue }
            let d = min(0.45 * min(lin, lout), n.cut * min(s, 1.8) * rng.uniform(0.4, 1.4) * 0.6)
            let pin = (b.0 - (b.0 - a.0) * (d / lin), b.1 - (b.1 - a.1) * (d / lin))
            let pout = (b.0 + (c.0 - b.0) * (d / lout), b.1 + (c.1 - b.1) * (d / lout))
            lineTo(pin)
            for k in 1...12 {
                let t = Double(k) / 12, wa = (1 - t) * (1 - t), wb = 2 * (1 - t) * t, wc = t * t
                path.append((pin.0 * wa + b.0 * wb + pout.0 * wc, pin.1 * wa + b.1 * wb + pout.1 * wc))
                if k == 6 { anchors.append(path.count - 1) }
            }
        }
    }
    lineTo(via[m - 1])
    let e = rng.uniform(n.overshoot.0, n.overshoot.1) * s
    if path.count >= 2 {
        let t = path[max(0, path.count - 6)], last = path[path.count - 1]
        let dx = last.0 - t.0, dy = last.1 - t.1, dl = length(dx, dy)
        if dl > 1e-6 {
            if e > 0 {
                lineTo((last.0 + dx * (e / dl), last.1 + dy * (e / dl)))
            } else {
                var trimmed = 0.0
                let keep = anchors[anchors.count - 1] + (path.count - 1 - anchors[anchors.count - 1]) / 2
                while path.count - 1 > keep, trimmed < -e {
                    trimmed += length(path[path.count - 1].0 - path[path.count - 2].0, path[path.count - 1].1 - path[path.count - 2].1)
                    path.removeLast()
                }
            }
        }
    }
    anchors.append(path.count - 1)
    var arc = [0.0]
    for i in 1..<path.count { arc.append(arc[i - 1] + length(path[i].0 - path[i - 1].0, path[i].1 - path[i - 1].1)) }
    let total = arc[arc.count - 1]
    if n.tremor > 0, total > 0 {
        let amp = n.tremor * s, l1 = rng.uniform(1.2, 3.0), l2 = rng.uniform(0.5, 1.2)
        let p1 = rng.uniform(0, 2 * Double.pi), p2 = rng.uniform(0, 2 * Double.pi)
        var wobbled = path
        if path.count > 2 {
            for i in 1..<(path.count - 1) {
                let dx = path[i + 1].0 - path[i - 1].0, dy = path[i + 1].1 - path[i - 1].1, dl = length(dx, dy)
                guard dl > 1e-9 else { continue }
                let fade = min(1, arc[i] / 0.3, (total - arc[i]) / 0.3)
                let w = amp * fade * (sin(2 * Double.pi * arc[i] / l1 + p1) + 0.5 * sin(2 * Double.pi * arc[i] / l2 + p2))
                wobbled[i] = (path[i].0 + (-dy / dl) * w, path[i].1 + (dx / dl) * w)
            }
        }
        path = wobbled
    }
    let speed = rng.uniform(n.speed.0, n.speed.1)
    var times = [0.0]
    for k in 1..<anchors.count { times.append(times[k - 1] + (0.08 + 0.05 * (arc[anchors[k]] - arc[anchors[k - 1]])) * speed) }
    func position(_ u: Double) -> (Double, Double) {
        var lo = 0, hi = arc.count - 1
        while lo < hi - 1 { let mid = (lo + hi) / 2; if arc[mid] <= u { lo = mid } else { hi = mid } }
        let span = arc[hi] - arc[lo]
        let t = span > 0 ? min(1, max(0, (u - arc[lo]) / span)) : 0
        return (path[lo].0 + (path[hi].0 - path[lo].0) * t, path[lo].1 + (path[hi].1 - path[lo].1) * t)
    }
    var out: [(Double, Double)] = [], stamps: [Double] = []
    let end = times[times.count - 1]
    var t = 0.0, k = 1
    while t < end {
        while k < times.count - 1, t > times[k] { k += 1 }
        let span = max(1e-9, times[k] - times[k - 1]), tau = (t - times[k - 1]) / span
        let stretch = arc[anchors[k]] - arc[anchors[k - 1]]
        let t3 = tau * tau * tau, t4 = t3 * tau, t5 = t4 * tau
        out.append(position(arc[anchors[k - 1]] + max(0, min(stretch, stretch * (10 * t3 - 15 * t4 + 6 * t5)))))
        stamps.append(t)
        t += 1 / n.rate
    }
    out.append(path[path.count - 1])
    stamps.append(end)
    return (out, stamps)
}

func now() -> UInt64 { DispatchTime.now().uptimeNanoseconds }

/// The process's peak resident memory. On Linux `ru_maxrss` keeps the parent's peak across
/// exec, so read this process's own high-water mark.
func maxRSSKilobytes() -> Int {
    #if os(Linux)
    let status = (try? String(contentsOfFile: "/proc/self/status", encoding: .utf8)) ?? ""
    let line = status.split(separator: "\n").first { $0.hasPrefix("VmHWM:") } ?? ""
    return Int(line.split(separator: " ").dropFirst().first ?? "") ?? 0
    #else
    var usage = rusage()
    getrusage(RUSAGE_SELF, &usage)
    return Int(usage.ru_maxrss) / 1024
    #endif
}

func json(_ value: Any) -> String {
    String(decoding: try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), as: UTF8.self)
}

@main
struct Bench {
    static func main() throws {
        let args = CommandLine.arguments
        guard [6, 7].contains(args.count), ["tap", "swipe"].contains(args[3]), tapNoise[args[4]] != nil, swipeNoise[args[4]] != nil else {
            FileHandle.standardError.write("usage: bench <model> <sentences.tsv> <tap|swipe> <typical|sloppy> <out.jsonl> [dictionary.txt]\n".data(using: .utf8)!)
            exit(2)
        }
        let mode = args[3], noise = args[4]
        // What UITextChecker would call a word, one per line. Without it a literal is valid only
        // when the model has it, as if the system dictionary knew nothing the model doesn't.
        let dictionary: Set<String>? = args.count == 7
            ? Set(try String(contentsOfFile: args[6], encoding: .utf8).split(separator: "\n").map(String.init)) : nil
        let rssBefore = maxRSSKilobytes()
        let loadStart = now()
        guard let model = TypingDecoderModel(url: URL(fileURLWithPath: args[1])) else { fatalError("cannot load \(args[1])") }
        let loadMicros = Double(now() - loadStart) / 1000
        // An iPhone 17 Pro's portrait letters page, the keyboard's own geometry.
        let layout = KeyboardLayout(width: 402)
        guard let keys = TypingDecoder.Keys(layout: layout) else { fatalError("no letter keys") }
        let decoder = TypingDecoder(model: model)
        var swiper = SwipeDecoder(model: model)
        // As `SwipeTyping.syncWords` does for an English model, with none of your own words.
        var extra = SwipeDecoder.ExtraWords()
        extra.add(AutocorrectEngine.englishContractions, cost: { SwipeDecoder.costOfContraction($0) }, model: model, contractions: true)
        swiper.extraWords = extra
        // The LM cost the swiper gives a contraction, as SwipeDecoder.lmCost (private) works it
        // out, so the rerankers start from it rather than the model's own cost for the word.
        let missingPair = swiper.parameters.contractionMissingPair
        let extraIndex = Dictionary(extra.texts.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        func extraLMCost(_ text: String, after previous: Int?) -> Double? {
            guard let i = extraIndex[text] else { return nil }
            func ownModel(_ word: Int) -> Double {
                let backoff = 0.92 + model.unigramCost(word)
                guard let previous, let bigram = model.bigramCost(previous, word) else { return backoff }
                return min(bigram, backoff)
            }
            var own = 0.92 + extra.costs[i]
            if let head = extra.heads[i], let previous {
                let alone = 0.92 + model.unigramCost(head)
                own += (model.bigramCost(previous, head) ?? alone + missingPair) - alone
            }
            return extra.modelIndex[i].map { min(own, ownModel($0)) } ?? own
        }
        let pw = Double(keys.pitch.width), ph = Double(keys.pitch.height)
        let letters = keys.centres.map { (letter: $0.key, x: Double($0.value.x), y: Double($0.value.y)) }
        func nearest(_ x: Double, _ y: Double) -> (Character, Double) {
            var best = letters[0], bestD = Double.infinity
            for l in letters {
                let d = ((l.x - x) / pw) * ((l.x - x) / pw) + ((l.y - y) / ph) * ((l.y - y) / ph)
                if d < bestD { best = l; bestD = d }
            }
            return (best.letter, bestD)
        }
        let sentences = try String(contentsOfFile: args[2], encoding: .utf8).split(separator: "\n")
        FileManager.default.createFile(atPath: args[5], contents: nil)
        let out = FileHandle(forWritingAtPath: args[5])!
        var lines: [String] = []
        var calls: [Double] = []
        for line in sentences {
            let fields = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
            let (set, id) = (fields[0], fields[1])
            let words = fields[2].split(separator: " ").map(String.init)
            var rng = SplitMix64(seed("\(mode)/\(noise)/\(set)/\(id)"))
            let sloppiness = exp(rng.gaussian() * (swipeNoise[noise]!.sloppiness))
            for (pos, word) in words.enumerated() {
                let previous = pos > 0 ? words[pos - 1] : nil
                var record: [String: Any] = ["set": set, "id": id, "pos": pos, "target": word]
                let letterKeys = word.filter { $0 != "'" }
                if mode == "tap" {
                    let spread = tapNoise[noise]!
                    var taps: [CGPoint] = [], typed = ""
                    for c in letterKeys {
                        guard let centre = keys.centres[c] else { continue }
                        let p = CGPoint(x: Double(centre.x) + rng.gaussian() * spread.x * pw, y: Double(centre.y) + rng.gaussian() * spread.y * ph)
                        taps.append(p)
                        typed.append(nearest(Double(p.x), Double(p.y)).0)
                    }
                    // The decoder reads letters only; a word with an apostrophe or a letter
                    // without a key is typed but never decided (the keyboard does the same).
                    guard letterKeys == word, typed.count == word.count else { record["skip"] = true; lines.append(json(record)); continue }
                    let valid = dictionary?.contains(typed) ?? (model.index(of: typed) != nil)
                    let start = now()
                    let decision = decoder.decide(taps: taps, typed: typed, previous: previous, literalIsValid: valid, keys: keys)
                    let micros = Double(now() - start) / 1000
                    calls.append(micros)
                    record["typed"] = typed
                    record["valid"] = valid
                    record["us"] = micros
                    if let decision {
                        record["literal"] = decision.literalCost
                        if let r = decision.replacement { record["replacement"] = r }
                        record["readings"] = decision.readings.map { [$0.text, $0.cost] as [Any] }
                    }
                } else {
                    var seq: [(Double, Double)] = []
                    for c in letterKeys {
                        guard let centre = keys.centres[c] else { seq = []; break }
                        let p = (Double(centre.x) / pw, Double(centre.y) / ph)
                        if seq.last.map({ $0 == p }) != true { seq.append(p) }
                    }
                    guard seq.count >= 2 else { record["skip"] = true; lines.append(json(record)); continue }
                    let (points, stamps) = swipe(seq, swipeNoise[noise]!, sloppiness, &rng) { x, y in
                        nearest(x * pw, y * ph).1 <= 0.5 * 0.5 * 2
                    }
                    let path = points.map { CGPoint(x: $0.0 * pw, y: $0.1 * ph) }
                    let start = now()
                    let candidates = swiper.decode(path, times: stamps, keys: keys, previous: previous, limit: 4)
                    let micros = Double(now() - start) / 1000
                    calls.append(micros)
                    record["us"] = micros
                    let previousWord = previous.flatMap { model.index(of: $0.lowercased()) }
                    record["candidates"] = candidates.map { c in
                        extraLMCost(c.text, after: previousWord).map { [c.text, c.cost, $0] as [Any] } ?? [c.text, c.cost] as [Any]
                    }
                }
                lines.append(json(record))
            }
            if lines.count > 2000 { out.write((lines.joined(separator: "\n") + "\n").data(using: .utf8)!); lines.removeAll() }
        }
        calls.sort()
        let p = { (q: Double) in calls.isEmpty ? 0 : calls[min(calls.count - 1, Int(q * Double(calls.count)))] }
        lines.append(json(["summary": [
            "mode": mode, "noise": noise, "calls": calls.count, "p50us": p(0.5), "p95us": p(0.95), "p99us": p(0.99),
            "loadus": loadMicros, "modelBytes": model.byteCount, "words": model.wordCount, "pairs": model.bigramCount,
            "rssBeforeKB": rssBefore, "maxRSSKB": maxRSSKilobytes(),
        ] as [String: Any]]))
        out.write((lines.joined(separator: "\n") + "\n").data(using: .utf8)!)
        try out.close()
    }
}
