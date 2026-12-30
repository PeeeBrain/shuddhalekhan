import AVFoundation
import UIKit
import OSLog

enum KeyboardSessionError: LocalizedError {
  case invalidDuration
  case microphoneDenied
  case noInput
  case bridgeUnavailable

  var errorDescription: String? {
    switch self {
    case .invalidDuration: return "Keyboard sessions last 1 to 30 minutes."
    case .microphoneDenied: return "Microphone access is denied. Enable it for Shuddhalekhan in iOS Settings."
    case .noInput: return "No microphone input is available."
    case .bridgeUnavailable: return "Could not connect the dictation keyboard. Keep Shuddhalekhan open while starting a session."
    }
  }
}

/// A bounded keyboard dictation session, started by the user in the foreground app.
/// While it lasts the app keeps the microphone open (iOS shows the recording indicator) so the keyboard can
/// start and stop utterances from another app. Audio is only written between a keyboard start and stop/cancel;
/// everything else is dropped in the tap. Transcription runs here with Parakeet, never in the keyboard.
@MainActor
final class KeyboardSessionHost {
  static let sharedCues = RecordingCuePlayer()
  static let shared = KeyboardSessionHost(speech: .shared, cues: sharedCues)
  private static let maxUtteranceSeconds: TimeInterval = 120

  private let speech: ParakeetEngine
  private var configuration: ParakeetConfiguration?
  var onChange: @MainActor (KeyboardSession.State) -> Void = { _ in }
  /// The keyboard sent a report of what it learned (`KeyboardReportFile`).
  var onTapLearning: @MainActor () -> Void = {}
  private static let tapFrames: AVAudioFrameCount = 4_096
  private let audio = AVAudioEngine()
  private let cues: RecordingCuePlayer
  private let sink = KeyboardUtteranceSink()
  private let recordings = TemporaryAudioStore()
  private(set) var state = KeyboardSession.State.ended
  var keyboardVerifiedForMs: Int { max(server.keyboardVerifiedForMs, typingSync.keyboardVerifiedForMs) }
  private var utterancePreferences: DictationPreferences?
  private var lease: MicrophoneOwnership.Lease?
  private var startingCancelled = false
  var ownsAudio: Bool { lease != nil }

  func refreshPreferences() {
    let preferences = DictationSettings.preferences
    typingSync.publishPreferences(preferences)
    if state.sessionEndsAt != 0 && (state.style != preferences.style || state.autocorrect != preferences.autocorrect ?? true
      || state.multilingualTyping != preferences.multilingualTyping ?? true
      || state.adaptiveTouch != preferences.adaptiveTouch ?? false || state.adaptiveTouchResetAt != preferences.adaptiveTouchResetAt
      || state.personalSpellings != preferences.personalSpellings ?? true || state.personalSpellingsResetAt != preferences.personalSpellingsResetAt) {
      publish(state)
    }
  }
  private var preparingUtterance: Task<Void, Never>?
  private var failureCue: Task<Void, Never>?
  private var endWhenIdle = false
  private var endTimer: Timer?
  private var utteranceTimer: Timer?
  private var levelTimer: Timer?
  private var pendingAgent: KeyboardSession.State?
  private var handoffTimeout: Task<Void, Never>?
  private var utteranceURL: URL?
  private var transcription: (id: String, task: Task<Void, Never>)?
  private var observers: [NSObjectProtocol] = []
  private let server = KeyboardSessionServer()
  private let typingSync = KeyboardTypingSync()
  private let log = Logger(subsystem: "com.shuddhalekhan.mobile", category: "KeyboardBridge")

  private init(speech: ParakeetEngine, cues: RecordingCuePlayer) {
    self.speech = speech
    self.cues = cues
    server.onCommand = { [weak self] command in self?.handleCommand(command) }
    let storeReport: (KeyboardSession.TapLearning) -> Void = { [weak self] report in
      // A keyboard that hasn't applied the latest Reset Tap Learning yet: never store what it forgets next.
      guard report.resetAt >= DictationSettings.preferences.adaptiveTouchResetAt ?? 0 else { return }
      KeyboardReportFile.tapLearning.save(report)
      self?.onTapLearning()
    }
    server.onTapLearning = storeReport
    typingSync.onTapLearning = storeReport
    let storeSpellings: (KeyboardSession.Spellings) -> Void = { [weak self] report in
      // Likewise with Erase Learned Spellings.
      guard report.resetAt >= DictationSettings.preferences.personalSpellingsResetAt ?? 0 else { return }
      KeyboardReportFile.spellings.save(report)
      self?.onTapLearning()
    }
    server.onSpellings = storeSpellings
    typingSync.onSpellings = storeSpellings
    server.onFailure = { [weak self] in self?.end(reason: "The keyboard connection stopped. Start a new session.") }
  }

  func setTypingSettingsVisible(_ visible: Bool) { typingSync.setVisible(visible) }

  func start(minutes: Int, configuration: ParakeetConfiguration, agentReady: Bool) async throws {
    guard (1...30).contains(minutes) else { throw KeyboardSessionError.invalidDuration }
    guard !ownsAudio else { return }
    let lease = try MicrophoneOwnership.shared.claim(.keyboard)
    self.lease = lease
    startingCancelled = false
    defer {
      if state.sessionEndsAt == 0 {
        MicrophoneOwnership.shared.release(lease)
        self.lease = nil
      }
    }

    let operation = UUID().uuidString
    let started = ProcessInfo.processInfo.systemUptime
    let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown"
    func mark(_ stage: String) {
      let elapsed = (ProcessInfo.processInfo.systemUptime - started) * 1_000
      log.notice("SpeechPerf session id=\(operation, privacy: .public) build=\(build, privacy: .public) stage=\(stage, privacy: .public) elapsed_ms=\(elapsed, privacy: .public)")
    }
    mark("requested")

    guard await AVAudioApplication.requestRecordPermission() else { throw KeyboardSessionError.microphoneDenied }
    guard !startingCancelled, !Task.isCancelled else { throw CancellationError() }
    mark("permission")
    // Load Parakeet now so the first utterance is not a cold load while the app is in the background.
    try await speech.prepare(configuration: configuration)
    guard !startingCancelled, !Task.isCancelled else { throw CancellationError() }
    self.configuration = configuration
    mark("model_ready")

    guard UIApplication.shared.applicationState == .active else { throw KeyboardSessionError.bridgeUnavailable }
    let session = AVAudioSession.sharedInstance()
    cues.stop()
    // Mixing keeps other apps' video and music playing for the whole session instead of stopping them (as Hex's
    // warm session does); A2DP adds Bluetooth output while retaining the keyboard's existing input routes.
    try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker, .allowBluetoothA2DP])
    mark("category_set")
    try session.setActive(true)
    mark("audio_active")
    let input = audio.inputNode
    let format = input.outputFormat(forBus: 0)
    mark("input_ready")
    guard format.sampleRate > 0, format.channelCount > 0 else {
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      throw KeyboardSessionError.noInput
    }
    input.installTap(onBus: 0, bufferSize: Self.tapFrames, format: format, block: Self.tap(into: sink))
    mark("tap_installed")
    do {
      try audio.start()
      mark("engine_started")
    } catch {
      input.removeTap(onBus: 0)
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      throw error
    }

    let endsAt = Date().addingTimeInterval(TimeInterval(minutes * 60))
    do {
      let bridge = try await server.start(expiresAt: KeyboardSession.nowMs(endsAt))
      mark("listener_ready")
      guard !startingCancelled, !Task.isCancelled,
            UIApplication.shared.applicationState == .active,
            let board = UIPasteboard(name: UIPasteboard.Name(KeyboardSession.discoveryPasteboard), create: true),
            let payload = KeyboardSession.encode(bridge) else { throw KeyboardSessionError.bridgeUnavailable }
      // Publish discovery while the app is foregrounded; iOS denies background pasteboard access.
      board.setData(payload, forPasteboardType: KeyboardSession.payloadType)
      guard board.data(forPasteboardType: KeyboardSession.payloadType) == payload else {
        throw KeyboardSessionError.bridgeUnavailable
      }
    } catch {
      server.stop()
      input.removeTap(onBus: 0)
      audio.stop()
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      throw error
    }
    observeSystem()
    endTimer = Timer.scheduledTimer(withTimeInterval: endsAt.timeIntervalSinceNow, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated { self?.expire() }
    }
    publish(KeyboardSession.State(
      sessionEndsAt: KeyboardSession.nowMs(endsAt), requestId: nil, mode: nil, agentReady: agentReady,
      phase: .idle, text: nil, error: nil, level: nil))
    NotificationCenter.default.post(name: Notification.Name("ShuddhalekhanKeyboardSessionActive"), object: nil,
      userInfo: ["active": true, "agentReady": agentReady, "endsAt": endsAt])
    mark("ready")
  }

  /// Ends the session now. An utterance in flight is discarded and the keyboard sees the session end.
  func end(reason: String? = nil, completed: KeyboardSession.State? = nil) {
    guard state.sessionEndsAt != 0 else {
      if ownsAudio {
        startingCancelled = true
        server.stop()
      }
      return
    }
    if UIApplication.shared.applicationState == .active,
      let board = UIPasteboard(name: UIPasteboard.Name(KeyboardSession.discoveryPasteboard), create: false) {
      board.items = []
    }
    // An agent run still awaiting admission must be cancelled in JS, not left to start after the session ends.
    let completed = completed ?? pendingAgent.map { $0.with(.cancelled, requestId: $0.requestId) }
    endTimer?.invalidate()
    endTimer = nil
    endWhenIdle = false
    discardUtterance()
    audio.inputNode.removeTap(onBus: 0)
    audio.stop()
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers = []
    publish(KeyboardSession.State(
      sessionEndsAt: 0, requestId: completed?.requestId, mode: completed?.mode, agentReady: false,
      phase: completed?.phase ?? .idle, text: completed?.text, error: reason ?? completed?.error, level: nil))
    server.stop(final: state)
    if let lease { MicrophoneOwnership.shared.release(lease) }
    lease = nil
    NotificationCenter.default.post(name: Notification.Name("ShuddhalekhanKeyboardSessionActive"), object: nil,
      userInfo: ["active": false])
  }

  private func expire() {
    // Only utterances that have reached the microphone get time to finish.
    switch state.phase {
    case .recording, .transcribing:
      endWhenIdle = true
      cues.stop()
    case .preparing:
      end(reason: "The keyboard session expired before recording started.")
    default: end()
    }
  }

  private func handleCommand(_ command: KeyboardSession.Command) {
    if command.action == .setStyle {
      guard let style = command.style, state.isLive(now: KeyboardSession.nowMs()), !state.isBusy else { return }
      var preferences = DictationSettings.preferences
      preferences.style = style
      do { try DictationSettings.save(preferences) } catch { return }
      publish(state)
      return
    }
    guard let next = KeyboardSession.transition(state, on: command, now: KeyboardSession.nowMs()) else { return }
    switch next.phase {
    case .preparing: beginUtterance(next)
    case .transcribing: finishUtterance(next)
    case .cancelled:
      discardUtterance()
      settle(next)
    case .failed: settle(next)
    default: break
    }
  }

  private func beginUtterance(_ next: KeyboardSession.State) {
    guard let id = next.requestId else { return }
    utterancePreferences = next.mode == .dictate ? DictationSettings.preferences : nil
    failureCue?.cancel()
    cues.stop()
    do {
      let url = try recordings.recordingURL()
      utteranceURL = url
      try sink.prepare(url, format: audio.inputNode.outputFormat(forBus: 0))
    } catch {
      discardUtterance()
      fail(next, message: "Could not open temporary audio. Check available storage and try again.")
      return
    }
    publish(next)
    if !cues.enabled {
      openCapture(id)
      return
    }
    preparingUtterance = Task {
      guard KeyboardSession.captureReady(state, requestId: id, now: KeyboardSession.nowMs()) != nil else {
        openCapture(id)
        return
      }
      let canStart = await cues.play(.start, in: .keyboard)
      guard !Task.isCancelled else { return }
      guard canStart else {
        end(reason: "The microphone was interrupted.")
        return
      }
      preparingUtterance = nil
      openCapture(id)
    }
  }

  private func openCapture(_ id: String) {
    guard let next = KeyboardSession.captureReady(state, requestId: id, now: KeyboardSession.nowMs()) else {
      if state.phase == .preparing, state.requestId == id { expire() }
      return
    }
    sink.start(at: mach_absolute_time())
    levelTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 15, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, self.state.phase == .recording, let level = self.sink.currentLevel() else { return }
        // Levels go only to the socket. Never call publish/onChange on this path.
        self.server.publish(self.state.with(.recording, requestId: self.state.requestId, level: level))
      }
    }
    utteranceTimer = Timer.scheduledTimer(withTimeInterval: Self.maxUtteranceSeconds, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, self.state.phase == .recording else { return }
        self.finishUtterance(self.state.with(.transcribing, requestId: self.state.requestId))
      }
    }
    publish(next)
  }

  private func finishUtterance(_ next: KeyboardSession.State) {
    levelTimer?.invalidate()
    levelTimer = nil
    utteranceTimer?.invalidate()
    utteranceTimer = nil
    guard let url = utteranceURL, let id = next.requestId, let configuration else {
      discardUtterance()
      fail(next, message: "The recording could not be saved.")
      return
    }
    let stop = mach_absolute_time()
    sink.markStop(at: stop)
    publish(next)
    let preferences = utterancePreferences
    let task = Task { [speech, configuration] in
      defer { if transcription?.id == id { transcription = nil } }
      // AVAudioEngine may deliver up to 400 ms per tap. Normally the next tap closes the file.
      let saved = await sink.drain(until: stop, timeout: .milliseconds(650))
      guard !Task.isCancelled else { return }
      utteranceURL = nil
      defer { recordings.remove(url) }
      guard saved else {
        await playStopIfLive(id)
        if !Task.isCancelled { fail(next, message: "The recording could not be saved.") }
        return
      }
      async let stopSound: Void = playStopIfLive(id)
      let result: Result<String, Error>
      do {
        let text = try await speech.transcribe(url, configuration: configuration).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !Task.isCancelled else { return }
        if let preferences, text.utf8.count <= KeyboardSession.maxTextBytes {
          result = .success(await DictationCleanup.format(text, preferences: preferences, language: configuration.language))
        } else {
          result = .success(text)
        }
      } catch { result = .failure(error) }
      await stopSound
      if !Task.isCancelled { self.complete(id, result) }
    }
    transcription = (id, task)
  }

  private func playStopIfLive(_ id: String) async {
    guard state.requestId == id, state.phase == .transcribing, state.isLive(now: KeyboardSession.nowMs()) else { return }
    _ = await cues.play(.stop, in: .keyboard)
  }

  private func complete(_ id: String, _ result: Result<String, Error>) {
    // A cancel, a newer request, or a session end already moved on; drop the stale result.
    guard state.requestId == id, state.phase == .transcribing else { return }
    switch result {
    case .success(let raw):
      let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      if text.isEmpty {
        fail(state, message: "No speech was recognized.")
      } else if text.utf8.count > KeyboardSession.maxTextBytes {
        fail(state, message: "The transcript is too large.")
      } else {
        let done = state.with(.done, requestId: id, text: text)
        if state.mode == .agent {
          guard !endWhenIdle else {
            settle(state.with(.failed, requestId: id, error: "The session expired. Start a new session to ask the agent."))
            return
          }
          // JS must admit the run before the keyboard says it was sent. Keep socket state transcribing.
          pendingAgent = done
          onChange(done)
          handoffTimeout = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .seconds(10)) } catch { return }
            self?.resolveAgent(id, error: "The agent did not start. Open Shuddhalekhan and try again.")
          }
        } else { settle(done) }
      }
    case .failure:
      fail(state, message: "Parakeet could not transcribe this recording.")
    }
  }

  func resolveAgent(_ id: String, error: String?) {
    guard let pending = pendingAgent, pending.requestId == id, state.requestId == id,
      state.phase == .transcribing else { return }
    pendingAgent = nil
    handoffTimeout?.cancel()
    handoffTimeout = nil
    settle(error.map {
      pending.with(.failed, requestId: id, error: String(decoding: $0.utf8.prefix(400), as: UTF8.self))
    } ?? pending)
  }

  private func fail(_ request: KeyboardSession.State, message: String) {
    let failed = request.with(.failed, requestId: request.requestId, error: message)
    settle(failed)
    guard state == failed, state.isLive(now: KeyboardSession.nowMs()) else { return }
    failureCue = Task {
      guard state == failed, state.isLive(now: KeyboardSession.nowMs()) else { return }
      _ = await cues.play(.error, in: .keyboard)
    }
  }

  /// Publishes a terminal request state, then honours a session expiry that arrived mid-utterance.
  private func settle(_ next: KeyboardSession.State) {
    // Keep the final result readable after releasing the microphone at session expiry.
    if endWhenIdle { end(completed: next) } else { publish(next) }
  }

  private func discardUtterance() {
    utterancePreferences = nil
    preparingUtterance?.cancel()
    preparingUtterance = nil
    failureCue?.cancel()
    failureCue = nil
    cues.stop()
    pendingAgent = nil
    handoffTimeout?.cancel()
    handoffTimeout = nil
    levelTimer?.invalidate()
    levelTimer = nil
    transcription?.task.cancel()
    transcription = nil
    utteranceTimer?.invalidate()
    utteranceTimer = nil
    sink.discard()
    if let url = utteranceURL { recordings.remove(url) }
    utteranceURL = nil
  }

  private func publish(_ update: KeyboardSession.State) {
    var next = update
    let preferences = DictationSettings.preferences
    next.style = preferences.style
    next.applyTypingPreferences(preferences)
    next.language = configuration?.language
    state = next
    log.notice("KeyboardBridge phase \(next.phase.rawValue, privacy: .public)")
    server.publish(next)
    onChange(next)
  }

  private func observeSystem() {
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    // Calls, Siri, route changes, and media resets stop the engine; end visibly instead of pretending to listen.
    observers = [
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.end(reason: "Another app or a call interrupted the microphone.") }
      },
      center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.end(reason: "iOS reset audio services.") }
      },
      center.addObserver(forName: .AVAudioEngineConfigurationChange, object: audio, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.end(reason: "The microphone changed. Start a new session.") }
      },
    ]
  }

  private nonisolated static func tap(into sink: KeyboardUtteranceSink) -> AVAudioNodeTapBlock {
    { buffer, time in sink.append(buffer, time: time) }
  }
}

private extension KeyboardSession.State {
  mutating func applyTypingPreferences(_ preferences: DictationPreferences) {
    autocorrect = preferences.autocorrect ?? true
    multilingualTyping = preferences.multilingualTyping ?? true
    adaptiveTouch = preferences.adaptiveTouch ?? false
    adaptiveTouchResetAt = preferences.adaptiveTouchResetAt
    personalSpellings = preferences.personalSpellings ?? true
    personalSpellingsResetAt = preferences.personalSpellingsResetAt
  }
}

/// The Settings practice fields can exchange preferences and tap reports while the app is in front.
/// The keyboard keeps the applied preferences in its own container when the connection closes.
@MainActor
private final class KeyboardTypingSync {
  private static let boardName = UIPasteboard.Name(KeyboardSession.typingDiscoveryPasteboard)
  private let server = KeyboardSessionServer(acceptsVoiceCommands: false)
  private var observers: [NSObjectProtocol] = []
  private var startup: Task<Void, Never>?
  private var publishedState: KeyboardSession.State?

  var keyboardVerifiedForMs: Int { server.keyboardVerifiedForMs }
  var onTapLearning: (KeyboardSession.TapLearning) -> Void {
    get { server.onTapLearning }
    set { server.onTapLearning = newValue }
  }
  var onSpellings: (KeyboardSession.Spellings) -> Void {
    get { server.onSpellings }
    set { server.onSpellings = newValue }
  }

  init() {
    server.onFailure = { [weak self] in self?.stop() }
  }

  func setVisible(_ visible: Bool) {
    let center = NotificationCenter.default
    if visible, observers.isEmpty {
      observers = [
        center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
          MainActor.assumeIsolated { self?.start() }
        },
        center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
          MainActor.assumeIsolated { self?.stop() }
        },
      ]
      start()
    } else if !visible, !observers.isEmpty {
      for observer in observers { center.removeObserver(observer) }
      observers = []
      stop()
    }
  }

  func publishPreferences(_ preferences: DictationPreferences) {
    guard publishedState != nil else { return }
    var state = KeyboardSession.State.ended
    state.applyTypingPreferences(preferences)
    guard state != publishedState else { return }
    publishedState = state
    server.publish(state)
  }

  private func start() {
    guard UIApplication.shared.applicationState == .active, startup == nil, publishedState == nil else { return }
    startup = Task { @MainActor in
      guard !Task.isCancelled else { return }
      do {
        let bridge = try await server.start(expiresAt: .max)
        guard !Task.isCancelled else { return }
        guard let board = UIPasteboard(name: Self.boardName, create: true),
              let payload = KeyboardSession.encode(bridge) else { return stop() }
        // Publish the initial state before a keyboard can discover the listener.
        publishedState = .ended
        publishPreferences(DictationSettings.preferences)
        board.setData(payload, forPasteboardType: KeyboardSession.payloadType)
        if board.data(forPasteboardType: KeyboardSession.payloadType) != payload { stop() }
      } catch {
        if !Task.isCancelled { stop() }
      }
      if !Task.isCancelled { startup = nil }
    }
  }

  private func stop() {
    startup?.cancel()
    startup = nil
    publishedState = nil
    server.stop()
    if UIApplication.shared.applicationState == .active {
      UIPasteboard(name: Self.boardName, create: false)?.items = []
    }
  }
}

/// What the keyboard sends about its learning.
protocol KeyboardReport: Codable {
  /// The reset it was learned after.
  var resetAt: Double { get }
  var isValid: Bool { get }
}
extension KeyboardSession.TapLearning: KeyboardReport {}
extension KeyboardSession.Spellings: KeyboardReport {}

/// The keyboard's last report of one kind, for Settings › Keyboard › Typing Intelligence, in a file
/// left out of backups like the keyboard's own. Resetting that kind of learning drops it.
struct KeyboardReportFile<Report: KeyboardReport> {
  struct Stored: Codable {
    let report: Report
    /// Seconds since 1970.
    let receivedAt: Double
  }

  fileprivate let folder: String

  private var url: URL? {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
      .appendingPathComponent(folder, isDirectory: true).appendingPathComponent("report.json")
  }

  /// JSON of `Stored`, or nil before the keyboard sent one.
  var json: String? {
    guard let url, let data = try? Data(contentsOf: url), data.count <= KeyboardSession.maxRequestBytes * 2,
          let stored = try? JSONDecoder().decode(Stored.self, from: data), stored.report.isValid else { return nil }
    return String(data: data, encoding: .utf8)
  }

  func save(_ report: Report, now: Date = Date()) {
    guard let url, let data = try? JSONEncoder().encode(Stored(report: report, receivedAt: now.timeIntervalSince1970)) else { return }
    var folder = url.deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var excluded = URLResourceValues()
    excluded.isExcludedFromBackup = true
    // Kept only where backups leave it out, as Typing Intelligence promises.
    guard (try? folder.setResourceValues(excluded)) != nil,
          (try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil else { return clear() }
    // An atomic write puts a new file in place each time: exclude that one too.
    var file = url
    if (try? file.setResourceValues(excluded)) == nil { clear() }
  }

  func clear() {
    if let url { try? FileManager.default.removeItem(at: url) }
  }
}

extension KeyboardReportFile<KeyboardSession.TapLearning> {
  static var tapLearning: Self { Self(folder: "TapLearning") }
}
extension KeyboardReportFile<KeyboardSession.Spellings> {
  static var spellings: Self { Self(folder: "Spellings") }
}
