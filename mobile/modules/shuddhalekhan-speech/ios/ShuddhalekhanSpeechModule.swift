import AVFoundation
import ExpoModulesCore
import FluidAudio
import Foundation
import OSLog
import UIKit

private enum SpeechError: LocalizedError {
  case modelMissing
  case invalidRecording

  var errorDescription: String? {
    switch self {
    case .modelMissing:
      return "The speech model is not installed. Install it before transcribing."
    case .invalidRecording:
      return "The recording must be an existing local file."
    }
  }
}

/// The app's one on-device recognizer: Parakeet through FluidAudio, or IndicConformer for Marathi and Hindi. Only one
/// model stays loaded, including when switching languages.
actor LocalSpeechEngine {
  static let shared = LocalSpeechEngine()
  typealias Progress = @Sendable (_ phase: String, _ fraction: Double) -> Void
  private enum Loaded {
    case parakeet(AsrManager, ParakeetModel)
    case indicConformer(IndicConformer, IndicConformerModel)
  }
  private let log = Logger(subsystem: "com.shuddhalekhan.mobile", category: "SpeechPerf")
  private var loaded: Loaded?
  private let work = SpeechWorkQueue()

  func install(configuration: LocalSpeechConfiguration, progress: @escaping Progress) async throws {
    if case .indicConformer(let model) = configuration {
      // Off the work queue: a keyboard session keeps transcribing with its loaded model meanwhile. JS runs one install
      // at a time.
      try await model.install { progress("downloading", $0) }
      progress("installing", 1)
    }
    try await work.run { try await self.load(configuration, downloadIfMissing: true, progress: progress) }
  }

  func prepare(configuration: LocalSpeechConfiguration) async throws {
    try await work.run { try await self.load(configuration, downloadIfMissing: false) }
  }

  func transcribe(_ url: URL, configuration: LocalSpeechConfiguration) async throws -> String {
    try await work.run { try await self.transcribeRecording(url, configuration: configuration) }
  }

  private func transcribeRecording(_ url: URL, configuration: LocalSpeechConfiguration) async throws -> String {
    try Task.checkCancellation()
    let operation = UUID().uuidString
    let started = ProcessInfo.processInfo.systemUptime
    log.notice("SpeechPerf transcription id=\(operation, privacy: .public) stage=requested")
    try await load(configuration, downloadIfMissing: false)
    try Task.checkCancellation()

    let text: String
    switch loaded {
    case .parakeet(let manager, let model):
      var state = try TdtDecoderState()
      text = try await manager.transcribe(
        url, decoderState: &state,
        language: model == .multilingual ? Language(rawValue: configuration.language) : nil
      ).text
    case .indicConformer(let recognizer, _):
      text = try recognizer.transcribe(try AudioConverter().resampleAudioFile(url))
    case nil:
      throw SpeechError.modelMissing
    }
    try Task.checkCancellation()
    let elapsed = (ProcessInfo.processInfo.systemUptime - started) * 1_000
    log.notice("SpeechPerf transcription id=\(operation, privacy: .public) stage=done elapsed_ms=\(elapsed, privacy: .public)")
    return text
  }

  private func load(_ configuration: LocalSpeechConfiguration, downloadIfMissing: Bool, progress: Progress? = nil) async throws {
    switch (configuration, loaded) {
    case (.parakeet(let wanted), .parakeet(_, let model)) where wanted.model == model: return
    case (.indicConformer(let wanted), .indicConformer(_, let model)) where wanted == model: return
    default: loaded = nil
    }

    let started = ProcessInfo.processInfo.systemUptime
    log.notice("SpeechPerf model stage=requested")
    switch configuration {
    case .parakeet(let parakeet):
      let manager = try await loadParakeet(parakeet, downloadIfMissing: downloadIfMissing, progress: progress)
      loaded = .parakeet(manager, parakeet.model)
    case .indicConformer(let model):
      guard model.isInstalled else { throw SpeechError.modelMissing }
      do { loaded = .indicConformer(try IndicConformer(directory: model.directory), model) } catch {
        // Unreadable files: report the model missing so Settings offers the download again.
        try? FileManager.default.removeItem(at: model.directory)
        throw error
      }
    }
    let elapsed = (ProcessInfo.processInfo.systemUptime - started) * 1_000
    log.notice("SpeechPerf model stage=ready elapsed_ms=\(elapsed, privacy: .public)")
  }

  private func loadParakeet(
    _ configuration: ParakeetConfiguration, downloadIfMissing: Bool, progress: Progress?
  ) async throws -> AsrManager {
    let version: AsrModelVersion = configuration.model == .english ? .v2 : .v3
    let directory = AsrModels.defaultCacheDirectory(for: version)
    let models: AsrModels
    if downloadIfMissing {
      models = try await AsrModels.downloadAndLoad(version: version, encoderPrecision: .int8, progressHandler: { update in
        switch update.phase {
        case .compiling(_): progress?("installing", update.fractionCompleted)
        case .listing, .downloading(_, _): progress?("downloading", update.fractionCompleted)
        }
      })
    } else {
      guard AsrModels.modelsExist(at: directory, version: version, encoderPrecision: .int8) else {
        throw SpeechError.modelMissing
      }
      models = try await AsrModels.load(from: directory, version: version, encoderPrecision: .int8)
    }

    // v3's mel prepend and parallel chunks can switch languages at chunk boundaries; v2 keeps FluidAudio's defaults.
    let config = configuration.model == .english ? ASRConfig.default : ASRConfig(parallelChunkConcurrency: 1, melChunkContext: false)
    let manager = AsrManager(config: config)
    try await manager.loadModels(models)
    return manager
  }
}

public final class ShuddhalekhanSpeechModule: Module, @unchecked Sendable {
  private let engine = LocalSpeechEngine.shared
  @MainActor private var cues: RecordingCuePlayer { KeyboardSessionHost.sharedCues }
  @MainActor private var keyboardSession: KeyboardSessionHost { .shared }
  @MainActor private var foregroundLease: MicrophoneOwnership.Lease?
  @MainActor private var foregroundRecordingObservers: [NSObjectProtocol] = []
  @MainActor private var foregroundRecordingInterrupted = false

  public func definition() -> ModuleDefinition {
    Name("ShuddhalekhanSpeech")
    Events("onModelProgress", "onKeyboardSession", "onForegroundRecordingInterrupted", "onControlDictation")

    OnStartObserving("onControlDictation") {
      Task { @MainActor [weak self] in
        ControlDictationLaunch.onRequest = { [weak self] in self?.sendEvent("onControlDictation", [:]) }
      }
    }

    AsyncFunction("consumeControlDictation") { () async -> Bool in
      await ControlDictationLaunch.consume()
    }

    OnStartObserving("onKeyboardSession") {
      Task { @MainActor [weak self] in
        self?.keyboardSession.onChange = { [weak self] state in
          self?.sendEvent("onKeyboardSession", Self.payload(state))
        }
      }
    }

    AsyncFunction("initializeDictationPreferences") { (existingInstall: Bool) async throws in
      let hasInstalledModel = existingInstall || [AsrModelVersion.v2, .v3].contains { version in
        let directory = AsrModels.defaultCacheDirectory(for: version)
        return AsrModels.modelsExist(at: directory, version: version, encoderPrecision: .int8)
      }
      _ = try await DictationSettings.initialize(existingInstall: hasInstalledModel)
      await SystemDictation.recoverActivities()
    }

    AsyncFunction("getDictationPreferences") { () async -> [String: Any] in
      Self.preferencesPayload(await DictationSettings.preferences)
    }

    AsyncFunction("updateDictationPreferences") { (json: String) async throws -> [String: Any] in
      Self.preferencesPayload(try await Self.updatePreferences(json))
    }

    AsyncFunction("getDictationReadiness") { () async -> [String: String] in
      await self.dictationReadiness()
    }

    AsyncFunction("requestDictationMicrophone") { () async -> Bool in
      await AVAudioApplication.requestRecordPermission()
    }

    AsyncFunction("setDictationModelLanguage") { (language: String) async in
      await MainActor.run { DictationSettings.language = language }
    }

    AsyncFunction("setDictationRoman") { (roman: Bool) async in
      await MainActor.run { DictationSettings.roman = roman }
    }

    AsyncFunction("formatDictation") { (text: String, snapshot: String, language: String) async throws -> String in
      guard snapshot.utf8.count <= 32_768 else { throw DictationPreferenceError.invalid }
      let preferences = try JSONDecoder().decode(DictationPreferences.self, from: Data(snapshot.utf8)).validated()
      return await DictationCleanup.format(text, preferences: preferences, language: language)
    }

    AsyncFunction("consumeSystemDictation") { () async -> String? in
      await SystemDictation.shared.takeUncopiedResult()
    }

    AsyncFunction("releaseForegroundRecording") { () async in
      await self.releaseForegroundRecording()
    }

    AsyncFunction("signGoogleJwt") { (privateKey: String, input: String) throws -> String in
      try GoogleJwt.sign(privateKey: privateKey, input: input)
    }

    AsyncFunction("getRecordingSounds") { () async -> Bool in
      await self.cues.enabled
    }

    AsyncFunction("setRecordingSounds") { (enabled: Bool) async in
      await MainActor.run { self.cues.enabled = enabled }
    }

    AsyncFunction("beginForegroundRecording") { () async -> Bool in
      await self.beginForegroundRecording()
    }

    AsyncFunction("getForegroundRecordingInterrupted") { () async -> Bool in
      await self.foregroundRecordingInterrupted
    }

    AsyncFunction("playForegroundRecordingCue") { (name: String) async -> Bool in
      guard let cue = RecordingCue(rawValue: name) else { return true }
      return await self.playForegroundCue(cue, in: .foreground)
    }

    AsyncFunction("previewRecordingCue") { () async in
      _ = await self.playForegroundCue(.start, in: .preview)
    }

    AsyncFunction("cancelForegroundRecordingCue") { () async -> Bool in
      await MainActor.run {
        self.endForegroundRecording()
        if MicrophoneOwnership.shared.owner == .foreground { self.cues.stop() }
        return self.foregroundRecordingInterrupted
      }
    }

    AsyncFunction("getKeyboardSession") { () async -> [String: Any] in
      Self.payload(await self.keyboardSession.state)
    }

    AsyncFunction("startKeyboardSession") { (minutes: Int, language: String, agentReady: Bool) async throws -> [String: Any] in
      try await self.keyboardSession.start(minutes: minutes, configuration: LocalSpeechConfiguration(language: language), agentReady: agentReady)
      return Self.payload(await self.keyboardSession.state)
    }

    AsyncFunction("resolveKeyboardAgentRequest") { (id: String, error: String?) async in
      await self.keyboardSession.resolveAgent(id, error: error)
    }

    AsyncFunction("stopKeyboardSession") { () async in
      await self.keyboardSession.end()
    }

    AsyncFunction("getModelState") { (language: String) throws -> String in
      switch try LocalSpeechConfiguration(language: language) {
      case .parakeet(let configuration):
        let version: AsrModelVersion = configuration.model == .english ? .v2 : .v3
        let directory = AsrModels.defaultCacheDirectory(for: version)
        return AsrModels.modelsExist(at: directory, version: version, encoderPrecision: .int8) ? "ready" : "missing"
      case .indicConformer(let model):
        return model.isInstalled ? "ready" : "missing"
      }
    }

    AsyncFunction("prepareModel") { (language: String) async throws in
      try await self.engine.prepare(configuration: LocalSpeechConfiguration(language: language))
    }

    AsyncFunction("installModel") { (language: String) async throws in
      try await self.engine.install(configuration: LocalSpeechConfiguration(language: language)) { [weak self] phase, fraction in
        Task { @MainActor in
          self?.sendEvent("onModelProgress", ["phase": phase, "fraction": fraction])
        }
      }
    }

    AsyncFunction("transcribe") { (uri: String, language: String) async throws -> String in
      guard let url = URL(string: uri),
            url.isFileURL,
            (url.host == nil || url.host == "" || url.host == "localhost"),
            url.path.hasPrefix("/"),
            url.query == nil,
            url.fragment == nil else {
        throw SpeechError.invalidRecording
      }

      let fileURL = url.standardizedFileURL
      var isDirectory: ObjCBool = false
      guard FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDirectory),
            !isDirectory.boolValue else {
        throw SpeechError.invalidRecording
      }
      return try await self.engine.transcribe(fileURL, configuration: LocalSpeechConfiguration(language: language))
    }
  }

  @MainActor private func beginForegroundRecording() -> Bool {
    guard UIApplication.shared.applicationState != .background,
          let lease = try? MicrophoneOwnership.shared.claim(.foreground) else { return false }
    foregroundLease = lease
    cues.stop()
    endForegroundRecording()
    foregroundRecordingInterrupted = false
    let center = NotificationCenter.default
    let background = UIApplication.didEnterBackgroundNotification
    foregroundRecordingObservers = [
      AVAudioSession.interruptionNotification, AVAudioSession.mediaServicesWereResetNotification, background,
    ].map { name in
      center.addObserver(forName: name, object: nil, queue: .main) { [weak self] notification in
        guard !notification.isAudioInterruptionEnd else { return }
        let notify = name != background
        MainActor.assumeIsolated {
          guard let self, !self.foregroundRecordingInterrupted else { return }
          self.foregroundRecordingInterrupted = true
          if notify { self.sendEvent("onForegroundRecordingInterrupted", [:]) }
        }
      }
    }
    return true
  }

  @MainActor private func endForegroundRecording() {
    for observer in foregroundRecordingObservers { NotificationCenter.default.removeObserver(observer) }
    foregroundRecordingObservers.removeAll()
  }

  @MainActor private func playForegroundCue(_ cue: RecordingCue, in context: RecordingCuePlayer.Context) async -> Bool {
    let preparing = context == .foreground && cue == .start
    let owner = MicrophoneOwnership.shared.owner
    guard owner == nil || owner == .foreground, UIApplication.shared.applicationState != .background,
          !preparing || !foregroundRecordingInterrupted else { return false }
    // The permission dialog can leave the app briefly inactive without interrupting its microphone.
    guard UIApplication.shared.applicationState == .active else { return true }
    let played = await cues.play(cue, in: context)
    return played && (!preparing || !foregroundRecordingInterrupted)
  }

  @MainActor private func releaseForegroundRecording() {
    endForegroundRecording()
    if let foregroundLease { MicrophoneOwnership.shared.release(foregroundLease) }
    foregroundLease = nil
  }

  @MainActor private func dictationReadiness() -> [String: String] {
    let verifiedForMs = keyboardSession.keyboardVerifiedForMs
    let verified = verifiedForMs > 0 ? "verified" : "unverified"
    let microphone: String
    switch AVAudioApplication.shared.recordPermission {
    case .granted: microphone = "granted"
    case .denied: microphone = "denied"
    case .undetermined: microphone = "undetermined"
    @unknown default: microphone = "undetermined"
    }
    let reason = DictationCleanup.unavailableReason(language: DictationSettings.language ?? "")
    var readiness = ["keyboard": verified, "fullAccess": verified, "microphone": microphone,
      "keyboardVerifiedForMs": String(verifiedForMs), "cleanup": reason == nil ? "available" : "unavailable"]
    readiness["cleanupReason"] = reason
    return readiness
  }

  @MainActor private static func updatePreferences(_ json: String) throws -> DictationPreferences {
    struct Patch: Decodable {
      let style: DictationStyle?
      let vocabularyEnabled: Bool?
      let vocabulary: [String]?
      let sessionMinutes: Int?
      let cleanupEnabled: Bool?
    }
    guard json.utf8.count <= 32_768 else { throw DictationPreferenceError.invalid }
    let patch = try JSONDecoder().decode(Patch.self, from: Data(json.utf8))
    var preferences = DictationSettings.preferences
    if let style = patch.style { preferences.style = style }
    if let enabled = patch.vocabularyEnabled { preferences.vocabularyEnabled = enabled }
    if let vocabulary = patch.vocabulary { preferences.vocabulary = vocabulary }
    if let minutes = patch.sessionMinutes { preferences.sessionMinutes = minutes }
    if let enabled = patch.cleanupEnabled { preferences.cleanupEnabled = enabled }
    try DictationSettings.save(preferences)
    KeyboardSessionHost.shared.refreshStyle()
    return DictationSettings.preferences
  }

  private static func preferencesPayload(_ preferences: DictationPreferences) -> [String: Any] {
    ["style": preferences.style.rawValue, "vocabularyEnabled": preferences.vocabularyEnabled,
     "vocabulary": preferences.vocabulary, "sessionMinutes": preferences.sessionMinutes,
     "cleanupEnabled": preferences.cleanupEnabled]
  }

  private static func payload(_ state: KeyboardSession.State) -> [String: Any] {
    var payload: [String: Any] = ["endsAt": Double(state.sessionEndsAt), "phase": state.phase.rawValue,
      "agentReady": state.agentReady]
    if let id = state.requestId { payload["requestId"] = id }
    if let mode = state.mode { payload["mode"] = mode.rawValue }
    if let text = state.text { payload["text"] = text }
    if let error = state.error { payload["error"] = error }
    return payload
  }
}
