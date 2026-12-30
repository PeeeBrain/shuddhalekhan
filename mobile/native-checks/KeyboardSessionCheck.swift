import Foundation

// Run by scripts/build-ios.sh on macOS: swiftc DictationStyle.swift KeyboardSessionProtocol.swift KeyboardSessionCheck.swift.
@main
struct KeyboardSessionCheck {
  static func main() {
    typealias S = KeyboardSession
    let now: Int64 = 1_800_000_000_000
    let live = S.State(sessionEndsAt: now + 60_000, requestId: nil, mode: nil, agentReady: true,
      phase: .idle, text: nil, error: nil, level: nil)
    func command(_ id: String, _ action: S.Command.Action, mode: S.Mode = .dictate, at: Int64 = now) -> S.Command {
      .init(id: id, action: action, mode: mode, sentAt: at)
    }

    let style = S.Command(id: "style", action: .setStyle, mode: .dictate, sentAt: now, style: .notes)
    precondition(S.decodeCommand(S.encode(style)!, now: now) == style)
    precondition(S.transition(live, on: style, now: now) == nil, "a preference update cannot start audio")
    precondition(S.decodeCommand(S.encode(command("no-style", .setStyle))!, now: now) == nil)

    // Commands only drive the request they name, and only inside a live session.
    let preparing = S.transition(live, on: command("a", .start), now: now)!
    precondition(preparing.phase == .preparing && preparing.isBusy)
    precondition(S.transition(preparing, on: command("a", .stop), now: now)?.phase == .cancelled, "release before capture discards only that request")
    precondition(S.captureReady(preparing, requestId: "b", now: now) == nil, "stale ready")
    precondition(S.captureReady(preparing, requestId: "a", now: live.sessionEndsAt) == nil, "expired during cue")
    let cancelled = S.transition(preparing, on: command("a", .cancel), now: now)!
    precondition(S.captureReady(cancelled, requestId: "a", now: now) == nil, "cancelled during cue")
    let recording = S.captureReady(preparing, requestId: "a", now: now)!
    precondition(recording.phase == .recording && recording.requestId == "a")
    precondition(S.captureReady(recording, requestId: "a", now: now) == nil, "duplicate ready")
    precondition(S.transition(S.State.ended, on: command("a", .start), now: now) == nil, "no session")
    precondition(S.transition(recording, on: command("b", .start), now: now) == nil, "busy")
    precondition(S.transition(recording, on: command("b", .stop), now: now) == nil, "wrong request")
    let transcribing = S.transition(recording, on: command("a", .stop), now: now)!
    precondition(transcribing.phase == .transcribing)
    precondition(S.transition(transcribing, on: command("a", .stop), now: now) == nil, "duplicate stop")
    precondition(S.transition(transcribing, on: command("a", .cancel), now: now)?.phase == .cancelled)
    let done = transcribing.with(.done, requestId: "a", text: "hello")
    precondition(S.transition(done, on: command("a", .start), now: now) == nil, "replayed start")
    precondition(S.transition(done, on: command("c", .start), now: now)?.requestId == "c")

    // Stale or malformed commands never decode.
    let fresh = S.encode(command("a", .start))!
    precondition(S.decodeCommand(fresh, now: now) != nil)
    precondition(S.decodeCommand(S.encode(command("a", .start, at: now - 16_000))!, now: now) == nil, "stale")
    precondition(S.decodeCommand(S.encode(command(" ", .start))!, now: now) == nil, "blank id")
    precondition(S.decodeCommand(Data("{\"id\":\"a\",\"action\":\"record\",\"mode\":\"dictate\",\"sentAt\":\(now)}".utf8), now: now) == nil)

    // The keyboard inserts only its own finished request, once.
    precondition(S.insertion(done, pendingId: "a", inserted: []) == "hello")
    precondition(S.insertion(done, pendingId: "a", inserted: ["a"]) == nil, "already inserted")
    precondition(S.insertion(done, pendingId: "b", inserted: []) == nil, "other request")
    precondition(S.insertion(transcribing, pendingId: "a", inserted: []) == nil, "not finished")
    precondition(S.decodeState(S.encode(done)!) == done)
    var spoken = done
    spoken.language = "de"
    precondition(S.decodeState(S.encode(spoken)!)?.language == "de", "the keyboard learns the session's language")
    spoken.autocorrect = false
    precondition(S.decodeState(S.encode(spoken)!)?.autocorrect == false, "the keyboard learns the app's Autocorrect switch")
    precondition(spoken.with(.recording, requestId: "a", level: 0.5).autocorrect == false, "level updates keep it")
    spoken.multilingualTyping = false
    precondition(S.decodeState(S.encode(spoken)!)?.multilingualTyping == false, "the keyboard learns the app's Hindi and Marathi switch")
    precondition(spoken.with(.recording, requestId: "a", level: 0.5).multilingualTyping == false, "level updates keep it")
    spoken.adaptiveTouch = true
    spoken.adaptiveTouchResetAt = 1_800_000_000.5
    let learning = S.decodeState(S.encode(spoken)!)
    precondition(learning?.adaptiveTouch == true && learning?.adaptiveTouchResetAt == 1_800_000_000.5,
      "the keyboard learns Learn Where I Tap and Reset Tap Learning")
    let leveled = spoken.with(.recording, requestId: "a", level: 0.5)
    precondition(leveled.adaptiveTouch == true && leveled.adaptiveTouchResetAt == 1_800_000_000.5, "level updates keep them")

    spoken.personalSpellings = false
    spoken.personalSpellingsResetAt = 1_800_000_001.5
    for state in [S.decodeState(S.encode(spoken)!), spoken.with(.recording, requestId: "a", level: 0.5)] {
      precondition(state?.personalSpellings == false && state?.personalSpellingsResetAt == 1_800_000_001.5,
        "the keyboard learns Learn My Spellings and Erase Learned Spellings, and level updates keep them")
    }

    // The app draws a tap learning report only when every key has every value, within bounds.
    let token = String(repeating: "t", count: 44)
    var report = S.TapLearning(enabled: true, saved: true, resetAt: 0, taps: 120, sessions: 2, neededTaps: 400,
      neededSessions: 3, ready: false, active: false, autocorrect: true, keys: .init(letters: ["q", "w"], rows: [0, 0], x: [50, 150],
        width: [90, 90], pitch: 140, height: 120, landX: [12, -3], landY: [20, 8], landTaps: [30, 12],
        centreX: [5, 0], centreY: [5, 2]))
    func accepted(_ report: S.TapLearning) -> Bool {
      S.decodeRequest(S.encode(S.Request(token: token, command: nil, tapLearning: report))!, token: token, now: now)?.tapLearning == report
    }
    precondition(accepted(report), "a tap learning report reaches the app")
    report.keys?.landTaps = [30]
    precondition(!accepted(report), "a key missing a value")
    report.keys?.landTaps = [30, 12]
    report.keys?.centreX = [31, 0]
    precondition(!accepted(report), "a centre beyond the bound autocorrect allows")
    report.keys?.centreX = [5, 0]
    report.keys?.landTaps = [30, 1]
    precondition(!accepted(report), "where one tap landed")
    report.keys?.landTaps = [30, 0]
    report.keys?.landX = [12, 0]
    report.keys?.landY = [20, 0]
    precondition(accepted(report), "a key with too few taps to show")
    report.neededTaps = 0
    precondition(!accepted(report), "no threshold to show progress against")
    spoken.language = String(repeating: "x", count: 17)
    precondition(S.decodeState(S.encode(spoken)!) == nil, "oversized language")
    let huge = done.with(.done, requestId: "a", text: String(repeating: "x", count: S.maxTextBytes + 1))
    precondition(S.decodeState(S.encode(huge)!) == nil, "oversized text")

    // Agent commands round-trip without ever becoming host-app insertion text.
    let agentStart = command("agent", .start, mode: .agent)
    precondition(S.decodeCommand(S.encode(agentStart)!, now: now) == agentStart)
    let agentPreparing = S.transition(live, on: agentStart, now: now)!
    let agentRecording = S.captureReady(agentPreparing, requestId: "agent", now: now)!
    precondition(agentRecording.mode == .agent)
    precondition(S.transition(agentRecording, on: command("agent", .stop), now: now) == nil, "wrong mode")
    let agentTranscribing = S.transition(agentRecording, on: command("agent", .stop, mode: .agent), now: now)!
    let agentDone = agentTranscribing.with(.done, requestId: "agent", text: "do something")
    precondition(S.decodeState(S.encode(agentDone)!) == agentDone)
    precondition(S.insertion(agentDone, pendingId: "agent", inserted: []) == nil, "never type agent prompts")
    let unconfigured = S.State(sessionEndsAt: live.sessionEndsAt, requestId: nil, mode: nil, agentReady: false,
      phase: .idle, text: nil, error: nil, level: nil)
    let refused = S.transition(unconfigured, on: agentStart, now: now)!
    precondition(refused.phase == .failed && refused.error != nil && refused.mode == .agent, "visible setup failure")
    precondition(S.transition(unconfigured, on: command("dictate", .start), now: now)?.phase == .preparing,
      "dictation must work without Agent Mode")

    // Meter frames cannot leak past recording or accept unbounded values at the socket boundary.
    let metered = agentRecording.with(.recording, requestId: "agent", level: 0.7)
    precondition(S.decodeState(S.encode(metered)!) == metered)
    precondition(S.transition(metered, on: command("agent", .stop, mode: .agent), now: now)?.level == nil)
    precondition(S.transition(metered, on: command("agent", .cancel, mode: .agent), now: now)?.level == nil)
    for (phase, level) in [(S.State.Phase.done, Float(0.5)), (.recording, -0.1), (.recording, 1.1)] {
      let invalid = S.State(sessionEndsAt: live.sessionEndsAt, requestId: "agent", mode: .agent, agentReady: true,
        phase: phase, text: nil, error: nil, level: level)
      precondition(S.decodeState(S.encode(invalid)!) == nil, "invalid meter frame")
    }
    print("KeyboardSessionCheck passed")
  }
}
