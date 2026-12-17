// Linux stand-in for the one QuartzCore call Adaptive touch makes.
@_exported import Foundation

public func CACurrentMediaTime() -> Double { ProcessInfo.processInfo.systemUptime }
