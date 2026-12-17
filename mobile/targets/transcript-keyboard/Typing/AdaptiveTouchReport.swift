import CoreGraphics
import Foundation

extension AdaptiveTouch {
    /// What Settings › Keyboard › Typing Intelligence shows (`KeyboardSession.TapLearning`): the
    /// profile of the letters page last laid out (the one in use, else the one learning) and, once
    /// a page was laid out, its keys with each one's average landing point and personal centre.
    /// `touch` is nil while Learn Where I Tap is off. The keyboard fills in `autocorrect`, and
    /// clears `active` where autocorrect doesn't read the profile.
    static func report(_ touch: AdaptiveTouch?, settings: AdaptiveTouchSettings = AdaptiveTouchSettings()) -> KeyboardSession.TapLearning {
        var report = KeyboardSession.TapLearning(
            enabled: touch != nil, saved: false, resetAt: settings.resetAt, taps: 0, sessions: 0,
            neededTaps: AdaptiveTouchModel.activeTaps, neededSessions: AdaptiveTouchModel.activeSessions,
            ready: false, active: false, autocorrect: true, keys: nil
        )
        guard let touch else { return report }
        touch.applyResetIfNeeded()
        let model = touch.model
        if case .file = touch.storage { report.saved = true }
        report.resetAt = model.generation
        let geometry = touch.geometry
        let profiles = model.contexts.indices.filter {
            model.contexts[$0].geometry != 0 && (geometry == nil || model.contexts[$0].geometry == geometry?.key)
        }
        func rank(_ c: Int) -> (Int, Int, UInt32) {
            (model.contexts[c].inUse ? 1 : 0, model.contexts[c].learning ? 1 : 0, model.contexts[c].accepted)
        }
        let profile = profiles.max { rank($0) < rank($1) }
        if let profile {
            let context = model.contexts[profile]
            report.taps = Int(context.accepted)
            report.sessions = Int(context.sessions)
            report.ready = context.isActiveEligible
            report.active = context.inUse
        }
        guard let geometry, let minX = geometry.frames.map(\.minX).min(),
              let maxX = geometry.frames.map(\.maxX).max(), maxX > minX else { return report }
        let span = maxX - minX
        func thousandths(_ v: CGFloat) -> Int { min(1_000, max(0, Int((v / span * 1_000).rounded()))) }
        func hundredths(_ v: Float, _ bound: Int) -> Int { min(bound, max(-bound, Int((v * 100).rounded()))) }
        var keys = KeyboardSession.TapLearning.Keys(
            letters: [], rows: [], x: [], width: [],
            pitch: max(1, thousandths(geometry.pitch.height)),
            height: max(1, thousandths(geometry.frames[0].height)),
            landX: [], landY: [], landTaps: [], centreX: [], centreY: []
        )
        keys.height = min(keys.height, keys.pitch)
        for s in geometry.letters.indices {
            keys.letters.append(String(Character(geometry.letters[s])))
            keys.rows.append(min(5, geometry.groups[s] / 2))
            keys.x.append(thousandths(geometry.frames[s].midX - minX))
            keys.width.append(max(1, thousandths(geometry.frames[s].width)))
            var w: Float = 0, w2: Float = 0, wx: Float = 0, wy: Float = 0
            if let profile {
                for b in 0..<AdaptiveTouchModel.binCount {
                    let i = AdaptiveTouchModel.statIndex(profile, s, b)
                    w += model.stats[i]
                    w2 += model.stats[i + 1]
                    wx += model.stats[i + 2]
                    wy += model.stats[i + 3]
                }
            }
            // The effective number of taps behind a weighted average; too few, and it would be where
            // those taps landed, so it isn't sent.
            let taps = w > 0 && w2 > 0 ? w * w / w2 : 0
            let landed = taps >= Float(KeyboardSession.TapLearning.minLandTaps)
            keys.landX.append(landed ? hundredths(wx / w, 200) : 0)
            keys.landY.append(landed ? hundredths(wy / w, 200) : 0)
            keys.landTaps.append(landed ? Int(taps.rounded()) : 0)
            var centre: (x: Float, y: Float) = (0, 0)
            // A split layout's second G and V are never moved (`offsets(for:)`).
            if let profile, model.contexts[profile].hasSnapshot, !geometry.duplicated[s] { centre = model.offset(context: profile, slot: s) }
            keys.centreX.append(hundredths(centre.x, 30))
            keys.centreY.append(hundredths(centre.y, 30))
        }
        report.keys = keys
        return report
    }
}
