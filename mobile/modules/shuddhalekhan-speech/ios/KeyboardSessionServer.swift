import Foundation
import Network
import OSLog
import Security

/// Listens on 127.0.0.1 with a fresh 256-bit secret per listener. No LAN, HTTP, or Bonjour.
@MainActor
final class KeyboardSessionServer {
  private let log = Logger(subsystem: "com.shuddhalekhan.mobile", category: "KeyboardBridge")
  private let acceptsVoiceCommands: Bool
  private var listener: NWListener?
  private var ready: CheckedContinuation<KeyboardSession.Bridge, Error>?
  private var startupTimeout: Task<Void, Never>?
  private var clients: [UUID: KeyboardSessionChannel] = [:]
  private var authenticated = Set<UUID>()
  private var owners: [UUID: KeyboardSession.Command] = [:]
  private var token = ""
  private var expiresAt: Int64 = 0
  private var state = KeyboardSession.State.ended
  private var lastAuthenticatedAt: ContinuousClock.Instant?
  var keyboardVerifiedForMs: Int {
    if !authenticated.isEmpty { return 10_000 }
    guard let lastAuthenticatedAt else { return 0 }
    let remaining = Duration.seconds(10) - lastAuthenticatedAt.duration(to: .now)
    guard remaining > .zero else { return 0 }
    let (seconds, attoseconds) = remaining.components
    return Int(seconds * 1_000 + attoseconds / 1_000_000_000_000_000)
  }
  var onCommand: (KeyboardSession.Command) -> Void = { _ in }
  var onTapLearning: (KeyboardSession.TapLearning) -> Void = { _ in }
  var onSpellings: (KeyboardSession.Spellings) -> Void = { _ in }
  var onFailure: () -> Void = {}

  init(acceptsVoiceCommands: Bool = true) { self.acceptsVoiceCommands = acceptsVoiceCommands }

  func start(expiresAt: Int64) async throws -> KeyboardSession.Bridge {
    stop()
    state = .ended
    var bytes = [UInt8](repeating: 0, count: 32)
    guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
      throw CocoaError(.coderInvalidValue)
    }
    token = Data(bytes).base64EncodedString()
    self.expiresAt = expiresAt
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
    let listener = try NWListener(using: parameters)
    self.listener = listener
    return try await withCheckedThrowingContinuation { continuation in
      ready = continuation
      listener.stateUpdateHandler = { [weak self, weak listener] status in
        MainActor.assumeIsolated {
          guard let self, let listener, self.listener === listener else { return }
          switch status {
          case .ready:
            guard let port = self.listener?.port, let pending = self.ready else { return }
            self.ready = nil
            self.startupTimeout?.cancel()
            self.startupTimeout = nil
            self.log.notice("KeyboardBridge listener ready")
            pending.resume(returning: .init(port: port.rawValue, token: self.token, expiresAt: self.expiresAt))
          case .failed(let error):
            self.ready?.resume(throwing: error)
            self.ready = nil
            self.startupTimeout?.cancel()
            self.startupTimeout = nil
            self.log.error("KeyboardBridge listener failed")
            self.onFailure()
          default: break
          }
        }
      }
      listener.newConnectionHandler = { [weak self, weak listener] connection in
        MainActor.assumeIsolated {
          guard let self, let listener, self.listener === listener else { connection.cancel(); return }
          self.accept(connection)
        }
      }
      listener.start(queue: .main)
      startupTimeout = Task { @MainActor [weak self, weak listener] in
        do { try await Task.sleep(for: .seconds(5)) } catch { return }
        guard let self, let listener, self.listener === listener, let pending = self.ready else { return }
        self.ready = nil
        pending.resume(throwing: CocoaError(.fileReadUnknown))
        self.stop()
      }
    }
  }

  func publish(_ state: KeyboardSession.State) {
    self.state = state
    for id in authenticated { clients[id]?.send(state) }
  }

  func stop(final: KeyboardSession.State? = nil) {
    startupTimeout?.cancel()
    startupTimeout = nil
    ready?.resume(throwing: CancellationError())
    ready = nil
    listener?.stateUpdateHandler = nil
    listener?.newConnectionHandler = nil
    listener?.cancel()
    listener = nil
    let closing = clients
    clients.removeAll()
    let allowed = authenticated
    authenticated.removeAll()
    lastAuthenticatedAt = nil
    owners.removeAll()
    for (id, client) in closing {
      if let final, allowed.contains(id) { client.send(final, closeAfter: true) } else { client.close() }
    }
  }

  private func accept(_ connection: NWConnection) {
    guard clients.count < 4 else { connection.cancel(); return }
    let id = UUID()
    let client = KeyboardSessionChannel(connection, maxBytes: KeyboardSession.maxRequestBytes)
    clients[id] = client
    client.onMessage = { [weak self, weak client] data in
      guard let self, let client else { return }
      guard let request = KeyboardSession.decodeRequest(data, token: self.token, now: KeyboardSession.nowMs()) else {
        self.log.error("KeyboardBridge rejected unauthenticated or invalid request")
        client.close()
        return
      }
      self.lastAuthenticatedAt = .now
      if self.authenticated.insert(id).inserted { self.log.notice("KeyboardBridge keyboard authenticated") }
      if let report = request.tapLearning { self.onTapLearning(report) }
      if let report = request.spellings { self.onSpellings(report) }
      if self.acceptsVoiceCommands, let command = request.command {
        // A peer can stop only its own utterance, including on disconnect.
        if command.action != .start && command.action != .setStyle && (self.owners[id]?.id != command.id || self.owners[id]?.mode != command.mode) {
          return client.send(self.state)
        }
        if command.action == .start && !self.state.isBusy { self.owners[id] = command }
        self.log.notice("KeyboardBridge command \(command.action.rawValue, privacy: .public)")
        let previousState = self.state
        self.onCommand(command)
        // A transition already published its acknowledgement to every authenticated peer.
        if self.state != previousState { return }
      }
      client.send(self.state)
    }
    client.onClose = { [weak self] in
      guard let self else { return }
      self.clients[id] = nil
      if self.authenticated.remove(id) != nil { self.lastAuthenticatedAt = .now }
      if let request = self.owners.removeValue(forKey: id) {
        self.onCommand(.init(id: request.id, action: .cancel, mode: request.mode, sentAt: KeyboardSession.nowMs()))
      }
    }
    client.start()
    Task { @MainActor [weak self, weak client] in
      try? await Task.sleep(for: .seconds(3))
      if self?.authenticated.contains(id) != true { client?.close() }
    }
  }
}
