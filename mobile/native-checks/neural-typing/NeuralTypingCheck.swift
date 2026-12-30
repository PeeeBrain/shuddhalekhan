// Holds the keyboard's neural typing to what was measured before it shipped, over the bundled
// word list, networks and the keyboard's own sources (see run.sh):
//   check <Resources> <margins.tsv> <swipes.tsv>    the checks
//   check replay <Resources> <swipes.tsv> <out.tsv>  reads swipes for keyboard-bench-style scoring
import CoreGraphics
import Foundation

@MainActor final class AutocorrectEngine {
    var reranker: TapReranker?
    static let englishContractions = ["don't", "I'm", "they're"]
    func isOwnCapitals(_ word: String, typed: String) -> Bool {
        word.dropFirst().contains(where: \.isUppercase) && !typed.dropFirst().contains(where: \.isUppercase)
    }
}

struct Swipe {
    var id: String, previous: String?, word: String, path: [CGPoint], times: [Double]

    /// id, word before, word, then points "x,y,t" in key pitches from Q's centre and seconds.
    init(_ line: Substring, keys: TypingDecoder.Keys) {
        let f = line.split(separator: "\t", omittingEmptySubsequences: false), q = keys.centres["q"]!
        (id, previous, word) = (String(f[0]), f[1].isEmpty ? nil : String(f[1]), String(f[2]))
        let points = f[3].split(separator: " ").map { $0.split(separator: ",").map { Double($0)! } }
        path = points.map { CGPoint(x: Double(q.x) + $0[0] * Double(keys.pitch.width), y: Double(q.y) + $0[1] * Double(keys.pitch.height)) }
        times = points.map { $0[2] }
    }
}

@main @MainActor struct NeuralTypingCheck {
    static func lines(_ path: String) -> [Substring] { try! String(contentsOfFile: path, encoding: .utf8).split(separator: "\n") }

    static func main() {
        let args = Array(CommandLine.arguments.dropFirst()), replays = args[0] == "replay", folder = URL(fileURLWithPath: args[replays ? 1 : 0])
        guard let model = TypingDecoderModel(url: folder.appendingPathComponent("multilingual.typingmodel")) else { fatalError("no word list") }
        guard let net = SwipeNet(url: folder.appendingPathComponent("swipe.net")) else { fatalError("no swipe network") }
        guard let reranker = TapReranker(url: folder.appendingPathComponent("multilingual.reranker"), model: model) else {
            fatalError("multilingual.reranker was not made for multilingual.typingmodel: run keyboard-bench/ship.ts")
        }
        let keys = TypingDecoder.Keys(layout: KeyboardLayout(width: 402))!
        var swiper = SwipeDecoder(model: model), extra = SwipeDecoder.ExtraWords()
        extra.add(AutocorrectEngine.englishContractions, cost: { SwipeDecoder.costOfContraction($0) }, model: model, contractions: true)
        swiper.extraWords = extra
        if replays { return replay(args, swiper, net, keys) }

        // The scores Swift gives are the ones the network was trained and measured with (ship.ts).
        for line in lines(args[1]) {
            let f = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init), wanted = f[4].split(separator: "|").map { $0.split(separator: ",") }
            let readings = wanted.map { TypingDecoder.Reading(text: String($0[0]), cost: Double($0[1])!) }
            let got = reranker.margins(typed: f[1], literalCost: Double(f[3])!, isWord: f[2] == "1", readings: readings, context: f[0].split(separator: " ").map(String.init))
            for (margin, want) in zip(got, wanted) {
                precondition(abs(margin - Float(want[2])!) < 0.01, "\(f[1]) -> \(want[0]): \(margin), not \(want[2])")
            }
        }

        // Taps, as autocorrect decides them. `slip`: letters hit on the way from one key to the next.
        let engine = AutocorrectEngine()
        engine.reranker = reranker
        var decoder = TypingDecoder(model: model)
        func fix(_ typed: String, after context: [String], valid: Bool = false, toward: [Int: (Character, Double)] = [:]) -> TypingDecoder.Decision? {
            let taps = typed.enumerated().map { i, letter in
                let own = keys.centres[letter]!
                guard let (other, share) = toward[i], let centre = keys.centres[other] else { return own }
                return CGPoint(x: own.x + (centre.x - own.x) * share, y: own.y + (centre.y - own.y) * share)
            }
            return engine.rerankedDecision(reranker, decoder, taps: taps, typed: typed, context: context, valid: valid, keys: keys, baseline: nil)
        }
        precondition(fix("nahi", after: ["main", "ghar"])?.replacement == nil, "a Hindi word stays as typed")
        precondition(fix("yoi", after: ["i", "will", "see"], toward: [2: ("u", 0.45)])?.replacement == "you", "an English slip is fixed")
        precondition(fix("nahu", after: ["mujhe", "ye"], toward: [3: ("i", 0.45)])?.replacement == "nahi", "a Hindi slip is fixed to Hindi")
        precondition(fix("ofthe", after: ["one"]) == nil, "a missed space is the decoder's to fix")
        precondition(fix("ahes", after: ["kasa"]).map { $0.replacement == nil } == true, "a Marathi word the list lacks is not an English contraction")
        precondition(fix("theyre", after: ["kasa"]) == nil, "a contraction that lacks only its apostrophe is the decoder's to fix")
        decoder.userWords = TypingDecoder.UserWords(["Yoi"], model: model)
        precondition(fix("yoi", after: ["i", "will", "see"], toward: [2: ("u", 0.45)]) == nil, "your own word is the decoder's to keep")
        decoder.userWords = TypingDecoder.UserWords()

        // Your spellings: a word the list lacks is kept and corrected to once you use it, and one typo is not a habit.
        precondition(model.index(of: "aahey") == nil, "pick another word the list lacks")
        precondition(fix("aahwy", after: ["kasa"], toward: [3: ("e", 0.45)])?.replacement != "aahey", "unknown before you use it")
        var spellings = PersonalSpellings()
        for _ in 0..<20 { spellings.learn("aahey") }
        decoder.personal = spellings
        precondition(fix("aahey", after: ["kasa"])?.replacement == nil, "your spelling stays as typed")
        precondition(fix("aahwy", after: ["kasa"], toward: [3: ("e", 0.45)])?.replacement == "aahey", "a slip near your spelling is fixed to it")
        var once = PersonalSpellings()
        once.learn("yoi")
        decoder.personal = once
        precondition(fix("yoi", after: ["i", "will", "see"], toward: [2: ("u", 0.45)])?.replacement == "you", "a typo you left once is still fixed")
        decoder.personal = nil
        precondition(fix("aahwy", after: ["kasa"], toward: [3: ("e", 0.45)])?.replacement != "aahey", "erasing your spellings forgets them")
        precondition(engine.isIndicInContext("mala", after: "aaj") && !engine.isIndicInContext("delhi", after: "in"), "names keep capitals in English")

        // Swipes: the network's words, and nothing it may not offer.
        for line in lines(args[2]) {
            let s = Swipe(line, keys: keys)
            func read(_ decoder: SwipeDecoder) -> [String] { decoder.decode(s.path, times: s.times, keys: keys, previous: s.previous, limit: 8, net: net).map(\.text) }
            precondition(read(swiper).first == s.word, "\(s.word) reads as \(read(swiper))")
            var blocked = swiper
            blocked.neverSuggest = TypingDecoder.NeverSuggest([s.word], model: model)
            precondition(!read(blocked).contains(s.word), "\(s.word) is offered though blocked")
        }
        precondition(SwipeNet.fits(keys) && SwipeNet.fits(TypingDecoder.Keys(layout: KeyboardLayout(width: 852))!), "QWERTY, upright and sideways")
        var azerty = keys
        (azerty.centres["q"], azerty.centres["a"]) = (keys.centres["a"], keys.centres["q"])
        precondition(!SwipeNet.fits(azerty), "another arrangement is read by shape alone")
        SpellingLearningCheck.run(model)
        print("neural typing: ok")
    }

    static func replay(_ args: [String], _ swiper: SwipeDecoder, _ net: SwipeNet, _ keys: TypingDecoder.Keys) {
        var out = "", times: [Double] = []
        for line in lines(args[2]) {
            let s = Swipe(line, keys: keys), start = Date()
            let words = swiper.decode(s.path, times: s.times, keys: keys, previous: s.previous, limit: 4, net: net)
            times.append(Date().timeIntervalSince(start) * 1000)
            out += "\(s.id)\t\(s.previous ?? "")\t\(s.word)\t\(swiper.model.index(of: s.word) == nil ? 1 : 0)\t" + words.map { "\($0.text.lowercased()) \($0.cost)" }.joined(separator: "|") + "\n"
        }
        try! out.write(toFile: args[3], atomically: true, encoding: .utf8)
        times.sort()
        print("\(times.count) swipes, ms: p50 \(times[times.count / 2]), p99 \(times[times.count * 99 / 100])")
    }
}
