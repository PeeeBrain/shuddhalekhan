// Linux stand-in for the CoreGraphics the decoders import: Foundation has CGPoint, CGSize,
// CGRect and CGFloat there, but not CGVector.
@_exported import Foundation

public struct CGVector: Equatable, Sendable {
    public var dx: CGFloat
    public var dy: CGFloat
    public init(dx: CGFloat, dy: CGFloat) { self.dx = dx; self.dy = dy }
    public init(dx: Double, dy: Double) { self.dx = CGFloat(dx); self.dy = CGFloat(dy) }
    public static let zero = CGVector(dx: CGFloat(0), dy: CGFloat(0))
}
