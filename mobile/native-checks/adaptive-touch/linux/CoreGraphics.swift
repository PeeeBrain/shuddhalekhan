// Linux stand-in: Foundation has CGFloat, CGPoint, CGSize and CGRect; CGVector is Apple's only.
@_exported import Foundation

public struct CGVector: Equatable, Sendable {
    public var dx: CGFloat
    public var dy: CGFloat
    public init(dx: CGFloat, dy: CGFloat) {
        self.dx = dx
        self.dy = dy
    }
    public init(dx: Double, dy: Double) {
        self.init(dx: CGFloat(dx), dy: CGFloat(dy))
    }
    public static let zero = CGVector(dx: CGFloat(0), dy: CGFloat(0))
}
