// Types simulated people's messages, in order, through the keyboard's own tap decision (decoder,
// reranker, `PersonalSpellings`) and learns as the keyboard does from what each person leaves,
// undoes and retypes. Every arm reads the same taps. See personal.ts.
//
//     personal <Resources> <people.tsv> <typical|sloppy> <out.jsonl> <arm>...
//
// people.tsv: person, then the message's words. An arm is "off" (today's keyboard) or
// "prior=3000,discount=0.5,kept=1,chosen=3,half=10000".

import CoreGraphics
import Foundation

@MainActor final class AutocorrectEngine {
    var reranker: TapReranker?
    func isOwnCapitals(_ word: String, typed: String) -> Bool {
        word.dropFirst().contains(where: \.isUppercase) && !typed.dropFirst().contains(where: \.isUppercase)
    }
}

struct SplitMix64 {
    var state: UInt64
    init(_ text: String) {
        var h: UInt64 = 0xCBF2_9CE4_8422_2325
        for b in text.utf8 { h = (h ^ UInt64(b)) &* 0x100_0000_01B3 }
        state = h
    }
    mutating func unit() -> Double {
        state = state &+ 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return Double((z ^ (z >> 31)) >> 11) / Double(UInt64(1) << 53)
    }
    mutating func gaussian() -> Double { (-2 * log(max(unit(), 1e-12))).squareRoot() * cos(2 * Double.pi * unit()) }
}

/// The share of wrong words a person notices and repairs; the rest stand, typos included.
let noticed = ProcessInfo.processInfo.environment["PERSONAL_NOTICED"].flatMap(Double.init) ?? 0.8
/// Messages before the keyboard closes and forgets what it was only told not to correct this time.
let sessionMessages = 10

struct Tally: Codable { var words = 0, wrong = 0, clean = 0, broken = 0, mistyped = 0, fixed = 0, unknown = 0, unknownWrong = 0 }

@main @MainActor struct PersonalBench {
    static func main() throws {
        let args = Array(CommandLine.arguments.dropFirst()), folder = URL(fileURLWithPath: args[0])
        let spread = args[2] == "sloppy" ? (x: 0.3, y: 0.27) : (x: 0.2, y: 0.18)
        guard let model = TypingDecoderModel(url: folder.appendingPathComponent("multilingual.typingmodel")),
              // UITextChecker's English, which this machine lacks: the stock English word list.
              let english = TypingDecoderModel(url: folder.appendingPathComponent("en.typingmodel")),
              let reranker = TapReranker(url: folder.appendingPathComponent("multilingual.reranker"), model: model) else { fatalError("resources") }
        let keys = TypingDecoder.Keys(layout: KeyboardLayout(width: 402))!
        let engine = AutocorrectEngine()
        engine.reranker = reranker
        let pw = Double(keys.pitch.width), ph = Double(keys.pitch.height)
        let letters = keys.centres.sorted { $0.key < $1.key }
        var people: [String: [[String]]] = [:]
        for line in try String(contentsOfFile: args[1], encoding: .utf8).split(separator: "\n") {
            let f = line.split(separator: "\t")
            people[String(f[0]), default: []].append(f[1].split(separator: " ").map(String.init))
        }
        var out = ""
        for (person, messages) in people.sorted(by: { $0.key < $1.key }) { for arm in args.dropFirst(4) {
            var decoder = TypingDecoder(model: model)
            if arm != "off" {
                var p = PersonalSpellings.Parameters()
                for setting in arm.split(separator: ",") {
                    let kv = setting.split(separator: "="), value = Double(kv[1])!
                    switch kv[0] {
                    case "prior": p.prior = value
                    case "discount": p.discount = value
                    case "kept": p.keptWeight = value
                    case "chosen": p.chosenWeight = value
                    case "half": p.halfLife = value
                    default: fatalError("unknown setting \(kv[0])")
                    }
                }
                decoder.personal = PersonalSpellings(parameters: p)
            }
            // `LearnedWordsStore`: kept twice over an autocorrection, a word is never corrected again.
            var keeps: [String: Int] = [:], learned: Set<String> = [], suppressed: Set<String> = []
            // By how many words the person had typed: the first 500, to 2,000, and after.
            var tallies = [Tally(), Tally(), Tally()], typedSoFar = 0, micros: [Double] = []
            for (at, message) in messages.enumerated() {
                if at % sessionMessages == 0 { suppressed = [] }
                var context: [String] = []
                for (pos, target) in message.enumerated() {
                    var rng = SplitMix64("\(person)/\(at)/\(pos)/\(target)")
                    var taps: [CGPoint] = [], typed = ""
                    for c in target {
                        let centre = keys.centres[c]!
                        let p = CGPoint(x: Double(centre.x) + rng.gaussian() * spread.x * pw, y: Double(centre.y) + rng.gaussian() * spread.y * ph)
                        taps.append(p)
                        typed.append(letters.min { hypot(Double($0.value.x - p.x) / pw, Double($0.value.y - p.y) / ph) < hypot(Double($1.value.x - p.x) / pw, Double($1.value.y - p.y) / ph) }!.key)
                    }
                    let notices = rng.unit() < noticed
                    typedSoFar += 1
                    var result = typed
                    if target.count >= 2 {
                        let start = DispatchTime.now().uptimeNanoseconds
                        if !suppressed.contains(typed), !learned.contains(typed) {
                            let valid = english.index(of: typed) != nil
                            let decision = engine.rerankedDecision(reranker, decoder, taps: taps, typed: typed, context: context, valid: valid, keys: keys, baseline: nil)
                                ?? decoder.decide(taps: taps, typed: typed, previous: context.last, literalIsValid: valid, keys: keys)
                            result = decision?.replacement?.lowercased() ?? typed
                        }
                        let kept = result == typed
                        if result == target {
                            if kept { decoder.personal?.learn(typed) }
                        } else if notices {
                            if typed == target {
                                keeps[typed, default: 0] += 1
                                suppressed.insert(typed)
                                if keeps[typed]! >= 2, learned.insert(typed).inserted { decoder.userWords = TypingDecoder.UserWords(Array(learned), model: model) }
                            }
                            decoder.personal?.learn(target, chosen: true)
                        } else if kept {
                            decoder.personal?.learn(typed)
                        }
                        micros.append(Double(DispatchTime.now().uptimeNanoseconds - start) / 1000)
                        let phase = typedSoFar <= 500 ? 0 : typedSoFar <= 2000 ? 1 : 2, unknown = model.index(of: target) == nil
                        tallies[phase].words += 1
                        if result != target { tallies[phase].wrong += 1 }
                        if unknown { tallies[phase].unknown += 1; if result != target { tallies[phase].unknownWrong += 1 } }
                        if typed == target {
                            tallies[phase].clean += 1
                            if result != target { tallies[phase].broken += 1 }
                        } else {
                            tallies[phase].mistyped += 1
                            if result == target { tallies[phase].fixed += 1 }
                        }
                    }
                    context.append(notices || result == target ? target : result)
                    if context.count > TapReranker.contextWords { context.removeFirst() }
                }
            }
            micros.sort()
            struct Line: Encodable { var person: String, arm: String, phases: [Tally], p50us: Double, p95us: Double }
            let line = Line(person: person, arm: arm, phases: tallies, p50us: micros[micros.count / 2], p95us: micros[micros.count * 95 / 100])
            out += String(decoding: try JSONEncoder().encode(line), as: UTF8.self) + "\n"
        } }
        try out.write(toFile: args[3], atomically: true, encoding: .utf8)
    }
}
