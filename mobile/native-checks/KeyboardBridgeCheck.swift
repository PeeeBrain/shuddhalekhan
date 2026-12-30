import Foundation
import Network

@MainActor
private final class Peer {
  let channel: KeyboardSessionChannel
  let token: String
  var states: [KeyboardSession.State] = []
  var waiting: (KeyboardSession.State.Phase, CheckedContinuation<KeyboardSession.State, Never>)?

  init(_ bridge: KeyboardSession.Bridge) {
    token = bridge.token
    channel = KeyboardSessionChannel(
      NWConnection(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: bridge.port)!, using: .tcp),
      maxBytes: KeyboardSession.maxTextBytes * 7)
    channel.onOpen = { [weak self] in self?.send(nil) }
    channel.onMessage = { [weak self] data in
      guard let self else { return }
      guard let state = KeyboardSession.decodeState(data) else { preconditionFailure("Invalid response") }
      self.states.append(state)
      if let (phase, continuation) = self.waiting, state.phase == phase {
        self.waiting = nil
        continuation.resume(returning: state)
      }
    }
  }

  func send(_ command: KeyboardSession.Command?) {
    channel.send(KeyboardSession.Request(token: token, command: command))
  }

  func phase(_ phase: KeyboardSession.State.Phase) async -> KeyboardSession.State {
    if let state = states.last, state.phase == phase { return state }
    return await withCheckedContinuation { waiting = (phase, $0) }
  }
}

@main
struct KeyboardBridgeCheck {
  @MainActor static func main() async throws {
    Task { @MainActor in
      try await Task.sleep(for: .seconds(15))
      preconditionFailure("KeyboardBridgeCheck timed out")
    }
    let server = KeyboardSessionServer()
    var state = KeyboardSession.State(sessionEndsAt: KeyboardSession.nowMs() + 60_000,
      requestId: nil, mode: nil, agentReady: true, phase: .idle, text: nil, error: nil, level: nil)
    var commands: [KeyboardSession.Command.Action] = []
    server.onCommand = { command in
      commands.append(command.action)
      if let next = KeyboardSession.transition(state, on: command, now: KeyboardSession.nowMs()) {
        state = next
        server.publish(next)
      }
    }
    let bridge = try await server.start(expiresAt: state.sessionEndsAt)
    server.publish(state)

    // Another local app cannot read state or start recording by guessing the port.
    let intruder = Peer(.init(port: bridge.port, token: String(repeating: "x", count: 44), expiresAt: bridge.expiresAt))
    await withCheckedContinuation { (closed: CheckedContinuation<Void, Never>) in
      intruder.channel.onClose = { closed.resume() }
      intruder.channel.start()
    }
    precondition(intruder.states.isEmpty && commands.isEmpty, "Unauthenticated peer reached the session")

    let peer = Peer(bridge)
    peer.channel.start()
    _ = await peer.phase(.idle)
    let id = UUID().uuidString
    peer.send(.init(id: id, action: .start, mode: .dictate, sentAt: KeyboardSession.nowMs()))
    let preparing = await peer.phase(.preparing)
    precondition(preparing.requestId == id, "Start acknowledgement lost")
    state = KeyboardSession.captureReady(preparing, requestId: id, now: KeyboardSession.nowMs())!
    server.publish(state)
    let recording = await peer.phase(.recording)
    server.publish(recording.with(.recording, requestId: id, level: 0.7))
    peer.send(.init(id: id, action: .stop, mode: .dictate, sentAt: KeyboardSession.nowMs()))
    _ = await peer.phase(.transcribing)

    // A large transcript crosses multiple receive chunks and survives session expiry and connection close.
    let text = String(repeating: "hello ", count: 20_000)
    let final = KeyboardSession.State(sessionEndsAt: 0, requestId: id, mode: .dictate, agentReady: false,
      phase: .done, text: text, error: nil, level: nil)
    server.stop(final: final)
    let done = await peer.phase(.done)
    // Receiving the final frame also drains all earlier acknowledgements on this ordered connection.
    precondition(peer.states.filter { $0.requestId == id && $0.phase == .recording && $0.level == nil }.count == 1,
      "Start acknowledgement was published more than once")
    precondition(peer.states.contains { $0.requestId == id && $0.level == 0.7 }, "Microphone level frame lost")
    precondition(peer.states.allSatisfy { $0.phase == .recording || $0.level == nil }, "Level leaked after recording")
    precondition(peer.states.filter { $0.requestId == id && $0.phase == .transcribing }.count == 1,
      "Stop acknowledgement was published more than once")
    precondition(KeyboardSession.insertion(done, pendingId: id, inserted: []) == text, "Final dictation could not be inserted")

    // Closing the keyboard cancels the utterance even if it disappears before the start acknowledgement.
    // Reuse the transport owner. ListenerStartupCheck separately forces a stale callback during startup.
    let second = server
    let bridge2 = try await second.start(expiresAt: bridge.expiresAt)
    let disappearing = Peer(bridge2)
    await withCheckedContinuation { (cancelled: CheckedContinuation<Void, Never>) in
      second.onCommand = { command in
        if command.action == .start { disappearing.channel.close() }
        if command.action == .cancel {
          precondition(command.mode == .agent, "Disconnect cancellation lost the request mode")
          cancelled.resume()
        }
      }
      disappearing.channel.onOpen = {
        disappearing.send(.init(id: "hidden", action: .start, mode: .agent, sentAt: KeyboardSession.nowMs()))
      }
      disappearing.channel.start()
    }
    second.stop()
    precondition(commands == [.start, .stop], "Commands were dropped or replayed")
    try await checkTypingSettings()
    print("KeyboardBridgeCheck passed: authentication, voice delivery and cancellation, typing sync without a voice session")
  }

  @MainActor private static func checkTypingSettings() async throws {
    let server = KeyboardSessionServer(acceptsVoiceCommands: false)
    defer { server.stop() }
    let bridge = try await server.start(expiresAt: .max)
    var state = KeyboardSession.State.ended
    state.autocorrect = false
    state.adaptiveTouch = true
    state.personalSpellings = false
    server.publish(state)
    server.onCommand = { _ in preconditionFailure("The typing connection admitted a voice command") }
    let peer = Peer(bridge)
    let report = KeyboardSession.TapLearning(enabled: true, saved: true, resetAt: 0,
      taps: 700, sessions: 4, neededTaps: 400, neededSessions: 3, ready: true, active: false,
      autocorrect: false, keys: nil)
    let delivered = await withCheckedContinuation { continuation in
      server.onTapLearning = { continuation.resume(returning: $0) }
      peer.channel.onOpen = {
        let command = KeyboardSession.Command(id: "typing-sync", action: .start, mode: .dictate, sentAt: KeyboardSession.nowMs())
        peer.channel.send(KeyboardSession.Request(token: bridge.token, command: command, tapLearning: report))
      }
      peer.channel.start()
    }
    precondition(delivered == report, "The app lost the saved tap profile during typing sync")
    // The spellings follow in a request of their own.
    let spellings = KeyboardSession.Spellings(enabled: true, saved: true, inUse: true, resetAt: 0, words: 1, learned: 1, changed: 0,
      takenBack: 0, blockWords: 250, blocks: [.init(words: 1, fixed: 0)], changes: [], own: [.init(word: "aahey", uses: 1, insisted: 0)])
    let learned = await withCheckedContinuation { continuation in
      server.onSpellings = { continuation.resume(returning: $0) }
      peer.channel.send(KeyboardSession.Request(token: bridge.token, command: nil, spellings: spellings))
    }
    precondition(learned == spellings, "The app lost the learned spellings during typing sync")
    let applied = await peer.phase(.idle)
    precondition(applied == state && applied.sessionEndsAt == 0, "Typing preferences should arrive with no voice session")
  }
}
