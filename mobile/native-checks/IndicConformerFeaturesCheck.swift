import Foundation

// Run by scripts/build-ios.sh on macOS: swiftc IndicConformerFeatures.swift IndicConformerFeaturesCheck.swift.
// The expected values come from a NumPy port of NeMo's front end, which matches sherpa-onnx's Marathi accuracy on FLEURS.
@main
struct IndicConformerFeaturesCheck {
  static func main() {
    // Deterministic noise, with a 440 Hz tone over the first quarter second.
    var seed: UInt64 = 1
    let samples = (0..<8_000).map { index -> Float in
      seed = (seed &* 1_103_515_245 &+ 12_345) % (1 << 31)
      let tone = index < 4_000 ? 0.3 * sin(2 * Double.pi * 440 * Double(index) / 16_000) : 0
      return Float((Double(seed) / Double(1 << 31) - 0.5) * 0.2 + tone)
    }
    let (values, frames) = IndicConformerFeatures.logMel(samples)
    precondition(frames == 51, "frames \(frames)")
    for (band, frame, expected) in [(0, 3, 1.368), (10, 0, 0.7087), (40, 20, -0.2736), (79, 49, -0.6142), (60, 50, -1.7503)] {
      let actual = values[band * frames + frame]
      precondition(abs(Double(actual) - expected) < 2e-3, "band \(band) frame \(frame): \(actual), expected \(expected)")
    }

    // Repeats merge, the blank (last token) separates a real repeat and is dropped, and ▁ starts a word.
    let tokens = ["▁तू", "▁क", "सा", "<blk>"]
    let best = [0, 0, 3, 1, 2, 2, 3, 2]
    let probabilities = best.flatMap { id in tokens.indices.map { $0 == id ? Float(0) : -5 } }
    let text = probabilities.withUnsafeBufferPointer {
      IndicConformerFeatures.decode(logProbabilities: $0, frames: best.count, tokens: tokens)
    }
    precondition(text == "तू कसासा", text)
    precondition(IndicConformerFeatures.tokens("▁तू 0\n<blk> 1\n") == ["▁तू", "<blk>"])

    // A 70 s recording splits in its pauses at 25 s and 52 s; a short one stays whole.
    var speech = [Float](repeating: 0.1, count: 70 * 16_000)
    for pause in [25 * 16_000, 52 * 16_000] { speech.replaceSubrange(pause..<pause + 3_200, with: repeatElement(0, count: 3_200)) }
    let pieces = IndicConformerFeatures.segments(speech)
    precondition(pieces.count == 3 && pieces.last?.upperBound == speech.count, "\(pieces)")
    precondition(zip(pieces, pieces.dropFirst()).allSatisfy { $0.upperBound == $1.lowerBound }, "\(pieces)")
    for (piece, pause) in zip(pieces, [25 * 16_000, 52 * 16_000]) {
      precondition((pause..<pause + 3_200).contains(piece.upperBound), "cut at \(piece.upperBound)")
    }
    precondition(IndicConformerFeatures.segments(samples) == [0..<samples.count])
    print("IndicConformer feature checks passed.")
  }
}
