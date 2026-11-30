import Foundation

/// AI4Bharat IndicConformer's NeMo front end and greedy CTC decoding, in plain Swift so the native checks run it
/// anywhere. 16 kHz mono samples in; 80 log-mel bands per 10 ms frame, each band normalized over the utterance.
enum IndicConformerFeatures {
  static let bands = 80
  private static let fftSize = 512
  private static let window = 400
  private static let hop = 160

  /// Band-major (`bands` × frames) features and the frame count.
  static func logMel(_ samples: [Float]) -> (values: [Float], frames: Int) {
    let frames = samples.count / hop + 1
    // Pre-emphasis, then `fftSize / 2` zeros each side, so frame t is centered on sample t × hop.
    var signal = [Float](repeating: 0, count: samples.count + fftSize)
    for (index, sample) in samples.enumerated() {
      signal[index + fftSize / 2] = index == 0 ? sample : sample - 0.97 * samples[index - 1]
    }

    let bins = fftSize / 2 + 1
    var values = [Float](repeating: 0, count: bands * frames)
    var real = [Float](repeating: 0, count: fftSize)
    var imaginary = [Float](repeating: 0, count: fftSize)
    var power = [Float](repeating: 0, count: bins)
    for frame in 0..<frames {
      let start = frame * hop
      for index in 0..<fftSize { real[index] = signal[start + index] * hann[index] }
      imaginary.withUnsafeMutableBufferPointer { $0.update(repeating: 0) }
      fft(&real, &imaginary)
      for bin in 0..<bins { power[bin] = real[bin] * real[bin] + imaginary[bin] * imaginary[bin] }
      for band in 0..<bands {
        let filter = melFilters[band]
        var energy: Float = 0
        for (offset, weight) in filter.weights.enumerated() { energy += weight * power[filter.first + offset] }
        values[band * frames + frame] = log(energy + 0x1p-24)
      }
    }

    // Per band: subtract the mean and divide by the sample standard deviation (+1e-5), as NeMo's per_feature does.
    for band in 0..<bands {
      let range = band * frames..<(band + 1) * frames
      let mean = values[range].reduce(0, +) / Float(frames)
      let variance = values[range].reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Float(max(frames - 1, 1))
      let scale = 1 / (variance.squareRoot() + 1e-5)
      for index in range { values[index] = (values[index] - mean) * scale }
    }
    return (values, frames)
  }

  /// Pieces of at most 30 s, each cut in the quietest 100 ms of its last 10 s. The encoder's memory grows with the
  /// square of the input and fails outright past a few minutes; the model was trained on short utterances anyway.
  static func segments(_ samples: [Float]) -> [Range<Int>] {
    let longest = 30 * 16_000, search = 10 * 16_000, window = 1_600
    var ranges: [Range<Int>] = []
    var start = 0
    while samples.count - start > longest {
      var cut = start + longest - window
      var quietest = Float.infinity
      for candidate in stride(from: start + longest - search, through: start + longest - window, by: hop) {
        let energy = samples[candidate..<candidate + window].reduce(0) { $0 + $1 * $1 }
        if energy < quietest { (cut, quietest) = (candidate, energy) }
      }
      ranges.append(start..<cut + window / 2)
      start = cut + window / 2
    }
    ranges.append(start..<samples.count)
    return ranges
  }

  /// Greedy CTC: the best token per frame, repeats merged, the blank (the last token) dropped, ▁ read as a space.
  static func decode(logProbabilities: UnsafeBufferPointer<Float>, frames: Int, tokens: [String]) -> String {
    let blank = tokens.count - 1
    var text = ""
    var previous = -1
    for frame in 0..<frames {
      let row = logProbabilities[frame * tokens.count..<(frame + 1) * tokens.count]
      let best = row.indices.max { row[$0] < row[$1] }! - frame * tokens.count
      if best != previous && best != blank { text += tokens[best] }
      previous = best
    }
    return text.replacingOccurrences(of: "▁", with: " ").trimmingCharacters(in: .whitespaces)
  }

  /// `tokens.txt`: one "token id" per line, in id order.
  static func tokens(_ contents: String) -> [String] {
    contents.split(separator: "\n").map { line in
      line.lastIndex(of: " ").map { String(line[..<$0]) } ?? String(line)
    }
  }

  // Symmetric 400-sample Hann window (torch periodic=False), centered in the 512-sample frame.
  private static let hann: [Float] = {
    let pad = (fftSize - window) / 2
    return (0..<fftSize).map { index in
      let n = index - pad
      guard n >= 0 && n < window else { return 0 }
      return Float(0.5 - 0.5 * cos(2 * Double.pi * Double(n) / Double(window - 1)))
    }
  }()

  // Slaney mel scale and area normalization over 0–8 kHz (librosa's defaults), kept as each band's nonzero span.
  private static let melFilters: [(first: Int, weights: [Float])] = {
    func mel(_ hertz: Double) -> Double {
      hertz >= 1000 ? 15 + log(hertz / 1000) / (log(6.4) / 27) : hertz / (200.0 / 3)
    }
    func hertz(_ mel: Double) -> Double {
      mel >= 15 ? 1000 * exp(log(6.4) / 27 * (mel - 15)) : mel * 200 / 3
    }
    let top = mel(8000)
    let points = (0...bands + 1).map { hertz(top * Double($0) / Double(bands + 1)) }
    let bins = (0...fftSize / 2).map { 8000 * Double($0) / Double(fftSize / 2) }
    return (0..<bands).map { band in
      let (low, center, high) = (points[band], points[band + 1], points[band + 2])
      let weights = bins.map { frequency in
        Float(max(0, min((frequency - low) / (center - low), (high - frequency) / (high - center))) * 2 / (high - low))
      }
      let first = weights.firstIndex { $0 > 0 } ?? 0
      let last = weights.lastIndex { $0 > 0 } ?? first
      return (first, Array(weights[first...last]))
    }
  }()

  private static let bitReversed: [Int] = {
    let bits = fftSize.trailingZeroBitCount
    return (0..<fftSize).map { index in
      (0..<bits).reduce(0) { result, bit in result | ((index >> bit) & 1) << (bits - 1 - bit) }
    }
  }()

  private static let twiddles: [(cos: Float, sin: Float)] = (0..<fftSize / 2).map { index in
    let angle = -2 * Double.pi * Double(index) / Double(fftSize)
    return (Float(cos(angle)), Float(sin(angle)))
  }

  /// In-place radix-2 FFT of `fftSize` points.
  private static func fft(_ real: inout [Float], _ imaginary: inout [Float]) {
    for (index, swapped) in bitReversed.enumerated() where index < swapped {
      real.swapAt(index, swapped)
      imaginary.swapAt(index, swapped)
    }
    var size = 2
    while size <= fftSize {
      let half = size / 2
      let stride = fftSize / size
      for start in Swift.stride(from: 0, to: fftSize, by: size) {
        for offset in 0..<half {
          let (c, s) = twiddles[offset * stride]
          let even = start + offset
          let odd = even + half
          let oddReal = real[odd] * c - imaginary[odd] * s
          let oddImaginary = real[odd] * s + imaginary[odd] * c
          real[odd] = real[even] - oddReal
          imaginary[odd] = imaginary[even] - oddImaginary
          real[even] += oddReal
          imaginary[even] += oddImaginary
        }
      }
      size *= 2
    }
  }
}
