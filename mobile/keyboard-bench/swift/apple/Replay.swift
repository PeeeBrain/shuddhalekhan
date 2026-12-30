// Types `apple/taps.ts`' messages on the keyboard's own tap decision, for `apple/compare.ts`:
//
//     replay <Resources> <taps.tsv> <none|shipped|personal> <out.tsv>
//
// Nobody repairs anything, as on Apple's side: a wrong word stays and is the next word's context.

import CoreGraphics
import Foundation

@MainActor final class AutocorrectEngine {
    var reranker: TapReranker?
    func isOwnCapitals(_ word: String, typed: String) -> Bool {
        word.dropFirst().contains(where: \.isUppercase) && !typed.dropFirst().contains(where: \.isUppercase)
    }
}

@main @MainActor struct Replay {
    static func main() throws {
        let args = Array(CommandLine.arguments.dropFirst()), folder = URL(fileURLWithPath: args[0]), arm = args[2]
        guard let model = TypingDecoderModel(url: folder.appendingPathComponent("multilingual.typingmodel")),
              // UITextChecker's English, which Linux lacks: the stock English word list.
              let english = TypingDecoderModel(url: folder.appendingPathComponent("en.typingmodel")),
              let reranker = TapReranker(url: folder.appendingPathComponent("multilingual.reranker"), model: model) else { fatalError("resources") }
        let keys = TypingDecoder.Keys(layout: KeyboardLayout(width: 402))!, engine = AutocorrectEngine()
        engine.reranker = reranker
        let pw = Double(keys.pitch.width), ph = Double(keys.pitch.height), letters = keys.centres.sorted { $0.key < $1.key }
        var decoder = TypingDecoder(model: model), out = ""
        if arm == "personal" { decoder.personal = PersonalSpellings() }
        for line in try String(contentsOfFile: args[1], encoding: .utf8).split(separator: "\n") {
            let f = line.split(separator: "\t")
            var text: [String] = []
            for (word, offsets) in zip(f[1].split(separator: " "), f[2].split(separator: " ")) {
                let taps = zip(word, offsets.split(separator: ";")).map { letter, offset in
                    let d = offset.split(separator: ",").map { Double($0)! }, centre = keys.centres[letter]!
                    return CGPoint(x: Double(centre.x) + d[0] * pw, y: Double(centre.y) + d[1] * ph)
                }
                let typed = String(taps.map { p in
                    letters.min { hypot(Double($0.value.x - p.x) / pw, Double($0.value.y - p.y) / ph) < hypot(Double($1.value.x - p.x) / pw, Double($1.value.y - p.y) / ph) }!.key
                })
                var result = typed
                if arm != "none", typed.count >= 2 {
                    let valid = english.index(of: typed) != nil, context = text.flatMap { $0.lowercased().split(separator: " ").map(String.init) }.suffix(TapReranker.contextWords)
                    let decision = engine.rerankedDecision(reranker, decoder, taps: taps, typed: typed, context: Array(context), valid: valid, keys: keys, baseline: nil)
                        ?? decoder.decide(taps: taps, typed: typed, previous: context.last, literalIsValid: valid, keys: keys)
                    result = decision?.replacement ?? typed
                    if result == typed { decoder.personal?.learn(typed) }
                }
                text.append(result)
            }
            out += "\(f[0])\t\(text.joined(separator: " "))\n"
        }
        try out.write(toFile: args[3], atomically: true, encoding: .utf8)
    }
}
