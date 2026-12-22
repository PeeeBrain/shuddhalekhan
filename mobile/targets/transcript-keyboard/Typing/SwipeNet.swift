import CoreGraphics
import Foundation

/// Reads a finger's path as the letters it spells: a small convolutional network trained with CTC
/// on recorded English swipes (FUTO's, MIT; see NOTICE.md). It gives each of 32 stretches of the
/// swipe a probability for every letter, and for "between letters"; `LetterSearch` finds the words
/// those spell. It knows only the QWERTY letters page it was trained on (`fits`).
///
/// The weights stay in the mapped file, and a reading keeps nothing, so the final reading (main
/// thread) and the previews (their own queue) can share one.
nonisolated final class SwipeNet: Sendable {
    /// Points the path is resampled to, stretches it is read in, and inputs for each point.
    static let points = 64, steps = 32, inputs = 8
    /// "Between letters", then a to z.
    static let classes = 27
    private static let header = 64

    private let file: Data
    private let width: Int
    private let layers: Int
    private let kernel: Int
    private let inner: Int
    private let dilations: [Int]

    /// The network in the keyboard's bundle (`Resources/swipe.net`), mapped once; nil when the build has none.
    @MainActor static let bundled = Bundle.main.url(forResource: "swipe", withExtension: "net").flatMap { SwipeNet(url: $0) }

    init?(url: URL) {
        guard let file = try? Data(contentsOf: url, options: .alwaysMapped), file.count > Self.header else { return nil }
        let head = file.withUnsafeBytes { raw in (0..<16).map { Int(raw.loadUnaligned(fromByteOffset: $0 * 4, as: Int32.self)) } }
        let (kind, width, layers, kernel, inner) = (head[0], head[1], head[2], head[3], head[4])
        guard kind == 0, (1...512).contains(width), (1...8).contains(layers), (1...31).contains(kernel), (1...1024).contains(inner) else { return nil }
        let stem = width + 5 * Self.inputs * width
        let block = width + kernel * width + inner + width * inner + width + inner * width
        let last = Self.classes + width * Self.classes
        guard file.count == Self.header + 4 * (stem + layers * block + last) else { return nil }
        self.file = file
        (self.width, self.layers, self.kernel, self.inner) = (width, layers, kernel, inner)
        dilations = Array(head[5..<(5 + layers)])
    }

    /// Each letter of `path` as probabilities, `steps` of them for every class in turn; nil when the
    /// keys aren't the ones it was trained on or there is no path to read.
    func read(_ path: [CGPoint], times: [TimeInterval], keys: TypingDecoder.Keys) -> [Float]? {
        guard path.count >= 2, times.count == path.count, Self.fits(keys), let q = keys.centres["q"] else { return nil }
        let x = path.map { Float(($0.x - q.x) / keys.pitch.width) }, y = path.map { Float(($0.y - q.y) / keys.pitch.height) }
        return read(Self.features(x: x, y: y, times: times))
    }

    /// Whether `keys` stand where the QWERTY letters page has them, in key pitches from Q's
    /// centre: another arrangement, or a page with its rows elsewhere, is read by shape alone.
    static func fits(_ keys: TypingDecoder.Keys) -> Bool {
        guard keys.pitch.width > 0, keys.pitch.height > 0, let q = keys.centres["q"] else { return false }
        for (row, letters) in ["qwertyuiop", "asdfghjkl", "zxcvbnm"].enumerated() {
            for (column, letter) in letters.enumerated() {
                guard let key = keys.centres[letter] else { return false }
                let x = Double(column) + [0, 0.5, 1.5][row]
                if abs(Double((key.x - q.x) / keys.pitch.width) - x) > 0.15 || abs(Double((key.y - q.y) / keys.pitch.height) - Double(row)) > 0.1 { return false }
            }
        }
        return true
    }

    /// `points` evenly spaced in time, each as its place (key pitches from Q's centre), heading,
    /// speed, turn, and how quick the whole swipe was.
    private static func features(x: [Float], y: [Float], times: [TimeInterval]) -> [Float] {
        let n = points, last = x.count - 1, begin = times[0]
        var duration = 0.0
        for t in times { duration = max(duration, min(t - begin, 20)) }
        duration = max(duration, 1e-3)
        var px = [Float](repeating: 0, count: n), py = px, ux = px, uy = px
        var at = 0, reached = 0.0
        for k in 0..<n {
            let q = duration * Double(k) / Double(n - 1)
            while at < last, min(max(times[at + 1] - begin, reached), 20) <= q {
                reached = min(max(times[at + 1] - begin, reached), 20)
                at += 1
            }
            guard at < last else { px[k] = x[last]; py[k] = y[last]; continue }
            let next = min(max(times[at + 1] - begin, reached), 20)
            let f = Float((q - reached) / max(next - reached, 1e-9))
            px[k] = x[at] + (x[at + 1] - x[at]) * f
            py[k] = y[at] + (y[at + 1] - y[at]) * f
        }
        let dt = max(Float(duration) / Float(n - 1), 1e-3), pace = log(dt * 20) / 2
        var out = [Float](repeating: 0, count: n * inputs)
        for k in 0..<n {
            var vx: Float = 0, vy: Float = 0
            if k > 0, k < n - 1 {
                vx = (px[k + 1] - px[k - 1]) / (2 * dt)
                vy = (py[k + 1] - py[k - 1]) / (2 * dt)
            }
            let speed = (vx * vx + vy * vy).squareRoot(), o = k * inputs
            ux[k] = vx / (speed + 0.5)
            uy[k] = vy / (speed + 0.5)
            out[o] = (px[k] - 4.5) / 4.5
            out[o + 1] = py[k] - 1
            out[o + 2] = ux[k]
            out[o + 3] = uy[k]
            out[o + 4] = log1p(speed) / 2
            out[o + 7] = pace
        }
        for k in 1..<(n - 1) {
            out[k * inputs + 5] = ux[k + 1] - ux[k - 1]
            out[k * inputs + 6] = uy[k + 1] - uy[k - 1]
        }
        return out
    }

    private func read(_ x: [Float]) -> [Float] {
        let steps = Self.steps, inputs = Self.inputs, classes = Self.classes, d = width, hidden = max(inner, classes)
        var out = [Float](repeating: 0, count: steps * classes)
        file.withUnsafeBytes { raw in x.withUnsafeBufferPointer { x in
            withUnsafeTemporaryAllocation(of: Float.self, capacity: steps * (2 * d + hidden)) { work in
                // The file is mapped, so its floats start on a page and a 64-byte header: aligned.
                var w = raw.baseAddress!.advanced(by: Self.header).assumingMemoryBound(to: Float.self)
                let x = x.baseAddress!, a = work.baseAddress!, b = a + steps * d, c = b + steps * d
                // Stem: 5 points wide, every other point; weights by offset, input, output.
                Self.fill(a, w, d, count: steps)
                w += d
                for o in 0..<5 {
                    for t in 0..<steps where (0..<Self.points).contains(2 * t + o - 2) {
                        Self.multiply(x + (2 * t + o - 2) * inputs, inputs, w, d, into: a + t * d, count: 1)
                    }
                    w += inputs * d
                }
                for layer in 0..<layers {
                    // Each channel over time, then two layers across channels, added to what came in.
                    Self.fill(b, w, d, count: steps)
                    w += d
                    for o in 0..<kernel {
                        for t in 0..<steps {
                            let s = t + (o - kernel / 2) * dilations[layer]
                            guard s >= 0, s < steps else { continue }
                            let from = a + s * d, to = b + t * d
                            for j in 0..<d { to[j] += from[j] * w[j] }
                        }
                        w += d
                    }
                    Self.fill(c, w, inner, count: steps)
                    w += inner
                    Self.multiply(b, d, w, inner, into: c, count: steps)
                    w += d * inner
                    for j in 0..<(steps * inner) { c[j] = max(c[j], 0) }
                    for t in 0..<steps { for j in 0..<d { a[t * d + j] += w[j] } }
                    w += d
                    Self.multiply(c, inner, w, d, into: a, count: steps)
                    w += inner * d
                }
                Self.fill(c, w, classes, count: steps)
                w += classes
                Self.multiply(a, d, w, classes, into: c, count: steps)
                for t in 0..<steps {
                    let row = c + t * classes
                    var top = row[0], sum: Float = 0
                    for k in 1..<classes { top = max(top, row[k]) }
                    for k in 0..<classes { row[k] = exp(row[k] - top); sum += row[k] }
                    for k in 0..<classes { out[k * steps + t] = row[k] / sum }
                }
            }
        } }
        return out
    }

    private static func fill(_ out: UnsafeMutablePointer<Float>, _ bias: UnsafePointer<Float>, _ n: Int, count: Int) {
        for t in 0..<count { (out + t * n).update(from: bias, count: n) }
    }

    /// Adds `count` rows of `x` times `w` (each input's weights together) to `out`, four inputs at
    /// a time, passing over inputs that are 0, as half of a rectified layer's are.
    @inline(__always) private static func multiply(
        _ x: UnsafePointer<Float>, _ inputs: Int, _ w: UnsafePointer<Float>, _ outputs: Int, into out: UnsafeMutablePointer<Float>, count: Int
    ) {
        let wide = outputs & ~7
        for t in 0..<count {
            let x = x + t * inputs, y = out + t * outputs
            var picked = (0, 0, 0, 0), n = 0
            @inline(__always) func add(_ a: Int, _ b: Int, _ c: Int, _ d: Int) {
                let xa = x[a], xb = x[b], xc = x[c], xd = x[d]
                let wa = w + a * outputs, wb = w + b * outputs, wc = w + c * outputs, wd = w + d * outputs
                var j = 0
                while j < wide {
                    var s = UnsafeRawPointer(y + j).loadUnaligned(as: SIMD8<Float>.self)
                    plus(&s, UnsafeRawPointer(wa + j).loadUnaligned(as: SIMD8<Float>.self), xa)
                    plus(&s, UnsafeRawPointer(wb + j).loadUnaligned(as: SIMD8<Float>.self), xb)
                    plus(&s, UnsafeRawPointer(wc + j).loadUnaligned(as: SIMD8<Float>.self), xc)
                    plus(&s, UnsafeRawPointer(wd + j).loadUnaligned(as: SIMD8<Float>.self), xd)
                    UnsafeMutableRawPointer(y + j).storeBytes(of: s, as: SIMD8<Float>.self)
                    j += 8
                }
                while j < outputs { y[j] += xa * wa[j] + xb * wb[j] + xc * wc[j] + xd * wd[j]; j += 1 }
            }
            for i in 0..<inputs where x[i] != 0 {
                switch n { case 0: picked.0 = i; case 1: picked.1 = i; case 2: picked.2 = i; default: picked.3 = i }
                n += 1
                if n == 4 { add(picked.0, picked.1, picked.2, picked.3); n = 0 }
            }
            for k in 0..<n {
                let i = k == 0 ? picked.0 : k == 1 ? picked.1 : picked.2, xi = x[i], wi = w + i * outputs
                for j in 0..<outputs { y[j] += xi * wi[j] }
            }
        }
    }

    /// x86-64 (the simulator, and Linux checks) has no fused multiply-add unless asked for, and
    /// calls a slow function for one.
    @inline(__always) private static func plus(_ s: inout SIMD8<Float>, _ w: SIMD8<Float>, _ x: Float) {
        #if arch(arm64)
        s.addProduct(w, x)
        #else
        s += w * x
        #endif
    }
}
