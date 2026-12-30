import Network
import OSLog
import UIKit

/// The typing keyboard in Typing/ (adapted from Hex, see Typing/NOTICE.md) on Shuddhalekhan's keyboard session. The
/// strip's Dictation key (trailing) and Agent key (leading) ask the app's active keyboard session to record, then
/// insert that request's transcript at the cursor (Dictation) or leave it to the app, which hands it to Agent Mode.
/// See KeyboardSessionProtocol.swift. With no session, Dictation records and transcribes in the keyboard itself
/// (`KeyboardLocalDictation`, iOS 26) once it has its own model; otherwise start a keyboard session in the app.
final class KeyboardViewController: UIInputViewController {
  private static let ackTimeout: TimeInterval = 3
  private static let connecting = "Connecting to Shuddhalekhan…"
  private static let noSession = "In Shuddhalekhan, go to Settings › Keyboard and tap Start Keyboard Session."
  private static let noticeDuration: TimeInterval = 8
  /// iOS shows an empty panel until a keyboard's first frame, and goes back to the previous keyboard when one is slow
  /// to draw (Hex's TestFlight build 56), so the text checker and lexicon wait this long after it appears.
  private static let afterFirstFrame: TimeInterval = 0.3
  /// A discovery record whose session is gone (the app ended it in the background, where it can't clear the record):
  /// skipped, so Dictate reaches the keyboard's own recording or the app. Known by the session's last state, or by a
  /// refused connection (no listener); a slow or full listener is retried. Opening the app tries it again.
  private static var deadToken: String?
  private static var deadTypingToken: String?
  /// The last session's Parakeet language and style, for dictating without one.
  private static let languageKey = "localDictationLanguage"
  private static let styleKey = "localDictationStyle"

  private let model = KeyboardViewModel()
  private var keyboard: FullKeyboardView?
  private var heightConstraint: NSLayoutConstraint?
  private var didRequestLexicon = false
  private var noticeWork: DispatchWorkItem?

  private var session: KeyboardSession.State?
  private var pendingId: String?
  private var pendingMode = KeyboardSession.Mode.dictate
  private var pendingDocument: UUID?
  private var insertedIds = Set<String>()
  private var channel: KeyboardSessionChannel?
  private var bridge: KeyboardSession.Bridge?
  private var connectedForTyping = false
  private var receivedState = false
  /// Made on the first Dictate the keyboard records itself.
  private var local: KeyboardLocalDictation?
  private let log = Logger(subsystem: "com.shuddhalekhan.mobile", category: "KeyboardBridge")

  /// UIKit's own input view, swapped for one that adopts `UIInputViewAudioFeedback` so the keys can click.
  override func loadView() {
    super.loadView()
    let system = inputView
    let input = ClickingInputView(frame: system?.frame ?? .zero, inputViewStyle: system?.inputViewStyle ?? .keyboard)
    input.allowsSelfSizing = system?.allowsSelfSizing ?? false
    input.autoresizingMask = system?.autoresizingMask ?? []
    input.translatesAutoresizingMaskIntoConstraints = system?.translatesAutoresizingMaskIntoConstraints ?? true
    inputView = input
    if viewIfLoaded !== input { view = input }
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    let keyboard = FullKeyboardView(model: model, target: DocumentProxyTextTarget { [weak self] in self?.textDocumentProxy })
    keyboard.hostController = self
    keyboard.allowsHaptics = { [weak self] in self?.hasFullAccess ?? false }
    keyboard.onPreferredHeightChange = { [weak self] in
      self?.view.setNeedsLayout()
      self?.view.layoutIfNeeded()
    }
    keyboard.onTextEdit = { [weak self] in
      if self?.model.notice != Self.downloadNotice { self?.clearNotice() }
    }
    keyboard.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(keyboard)
    NSLayoutConstraint.activate([
      keyboard.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      keyboard.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      keyboard.topAnchor.constraint(equalTo: view.topAnchor),
      keyboard.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    self.keyboard = keyboard
    applyHeight(keyboard.preferredHeight)

    model.onStart = { [weak self] in self?.start($0) }
    model.onStop = { [weak self] in self?.stop() }
    model.onCancel = { [weak self] in self?.cancel() }
    model.onStyleSelected = { [weak self] in self?.setStyle($0) }
    model.onDismissNotice = { [weak self] in
      if self?.model.notice == Self.downloadNotice { KeyboardLocalDictation.cancelDownload() }
      self?.clearNotice()
    }
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    log.notice("SpeechPerf keyboard stage=appear")
    model.hasFullAccess = hasFullAccess
    model.needsGlobeKey = needsInputModeSwitchKey
    keyboard?.prepareForField()
    refresh(allowTypingSync: true)
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    // iOS holds back touches near the screen's side edges while it waits for a system gesture; the edge keys
    // would lag about 80 ms behind the rest (measured upstream in Hex).
    view.window?.gestureRecognizers?.forEach { $0.delaysTouchesBegan = false }
    keyboard?.keyboardDidAppear()
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.afterFirstFrame) { [weak self] in
      guard let self, self.view.window != nil else { return }
      self.keyboard?.warmUpTextCheckerAsync()
      guard !self.didRequestLexicon else { return }
      self.didRequestLexicon = true
      // UIKit calls back on its own queue, so the callback is nonisolated and hops to the main actor itself.
      self.requestSupplementaryLexicon { @Sendable [weak self] lexicon in
        Task { @MainActor in self?.keyboard?.loadLexicon(lexicon) }
      }
    }
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    local?.cancel()
    // Closing the authenticated connection cancels its utterance on the app side.
    if let pendingId { send(.cancel, id: pendingId) }
    pendingId = nil
    keyboard?.engine.commitHangulComposition()
    keyboard?.hideUndo()
    // iOS may end the extension once it hides: keep what Learn Where I Tap learned, and tell Settings.
    // Learn My Spellings' last word stood, too.
    AdaptiveTouch.current?.save()
    SpellingLearning.current?.interrupt()
    SpellingLearning.current?.save()
    disconnect(reportingTapLearning: true)
    if model.notice != Self.downloadNotice { clearNotice() }
    render()
  }

  override func viewWillLayoutSubviews() {
    super.viewWillLayoutSubviews()
    if let keyboard { applyHeight(keyboard.preferredHeight) }
  }

  /// Below required so it never fights the system's own keyboard height constraint while appearing; never
  /// animated, since iOS sizes the panel from it while it swaps keyboards.
  private func applyHeight(_ height: CGFloat) {
    guard let heightConstraint else {
      let constraint = view.heightAnchor.constraint(equalToConstant: height)
      constraint.priority = UILayoutPriority(999)
      constraint.isActive = true
      heightConstraint = constraint
      preferredContentSize.height = height
      return
    }
    guard heightConstraint.constant != height else { return }
    UIView.performWithoutAnimation {
      heightConstraint.constant = height
      preferredContentSize.height = height
    }
  }

  override func textDidChange(_ textInput: UITextInput?) {
    super.textDidChange(textInput)
    keyboard?.textDidChange()
  }

  override func selectionDidChange(_ textInput: UITextInput?) {
    super.selectionDidChange(textInput)
    keyboard?.hideUndo()
    keyboard?.engine.commitHangulIfHostMoved()
  }

  override func didReceiveMemoryWarning() {
    super.didReceiveMemoryWarning()
    keyboard?.handleMemoryWarning()
    if model.notice == Self.downloadNotice { show("Paused the download: the keyboard is low on memory.") }
    KeyboardLocalDictation.memoryWarned(local)
  }

  // MARK: Session

  private func disconnect(reportingTapLearning: Bool = false) {
    let previous = channel
    let previousBridge = bridge
    channel = nil
    bridge = nil
    connectedForTyping = false
    session = nil
    // Closes once the report is sent; this keyboard stops listening to it now.
    if reportingTapLearning, receivedState, let previous, let previousBridge {
      previous.send(tapLearningRequest(previousBridge))
      return previous.send(spellingsRequest(previousBridge), closeAfter: true)
    }
    previous?.close()
  }

  /// Settings › Keyboard › Typing Intelligence: what Learn Where I Tap learned (`AdaptiveTouch.report`).
  private func tapLearningRequest(_ bridge: KeyboardSession.Bridge) -> KeyboardSession.Request {
    var report = AdaptiveTouch.report(AdaptiveTouch.current)
    report.autocorrect = FullKeyboardSettings().autocorrect
    // A profile is in use only where autocorrect reads it.
    if keyboard?.engine.autocorrect.readsTapPositions != true { report.active = false }
    return KeyboardSession.Request(token: bridge.token, command: nil, tapLearning: report)
  }

  /// Settings › Keyboard › Typing Intelligence: what Learn My Spellings learned (`SpellingLearning.report`).
  private func spellingsRequest(_ bridge: KeyboardSession.Bridge) -> KeyboardSession.Request {
    let autocorrect = keyboard?.engine.autocorrect
    let model = keyboard?.engine.spellings != nil && autocorrect?.isEnabled == true ? autocorrect?.decoder?.model : nil
    return KeyboardSession.Request(token: bridge.token, command: nil, spellings: SpellingLearning.report(SpellingLearning.current, model: model))
  }

  private func sendTypingReports(_ link: KeyboardSessionChannel, _ bridge: KeyboardSession.Bridge) {
    link.send(tapLearningRequest(bridge))
    link.send(spellingsRequest(bridge))
  }

  /// Voice takes priority. Opening the keyboard in Settings can also find a typing-only listener.
  private func refresh(allowTypingSync: Bool = false) {
    guard hasFullAccess else { return disconnect() }
    if channel != nil, !connectedForTyping || allowTypingSync { return }
    let voice = discover(KeyboardSession.discoveryPasteboard, ignoring: Self.deadToken)
    let typingOnly = voice == nil && allowTypingSync
    guard let bridge = voice ?? (typingOnly ? discover(KeyboardSession.typingDiscoveryPasteboard, ignoring: Self.deadTypingToken) : nil),
      let port = NWEndpoint.Port(rawValue: bridge.port) else {
      session = nil
      return
    }
    disconnect()
    self.bridge = bridge
    connectedForTyping = typingOnly
    receivedState = false
    let link = KeyboardSessionChannel(NWConnection(host: "127.0.0.1", port: port, using: .tcp),
      maxBytes: typingOnly ? KeyboardSession.maxRequestBytes : KeyboardSession.maxTextBytes * 7)
    channel = link
    link.onOpen = { [weak self, weak link] in
      guard let self, let link, self.channel === link else { return }
      self.log.notice("SpeechPerf keyboard stage=connected")
      self.sendTypingReports(link, bridge)
    }
    link.onMessage = { [weak self, weak link] data in
      guard let self, let link, self.channel === link else { return }
      guard let state = KeyboardSession.decodeState(data) else { return link.close() }
      let wasConnecting = !self.receivedState && self.model.notice == Self.connecting
      self.receivedState = true
      self.receive(state)
      if wasConnecting, self.model.notice == Self.connecting {
        if self.session?.isLive(now: KeyboardSession.nowMs()) == true {
          self.show("Connected. Tap again to start.")
        } else {
          self.show(Self.noSession)
        }
      }
    }
    link.onClose = { [weak self, weak link] in
      guard let self, let link, self.channel === link else { return }
      let endedNormally = self.receivedState && self.session == nil
      if link.refused || endedNormally {
        if typingOnly { Self.deadTypingToken = bridge.token } else { Self.deadToken = bridge.token }
      }
      self.channel = nil
      self.bridge = nil
      self.connectedForTyping = false
      self.pendingId = nil
      self.session = nil
      if typingOnly { return }
      if self.receivedState, !endedNormally {
        self.log.error("KeyboardBridge connection lost")
        self.show("Keyboard connection lost. Open Shuddhalekhan and start a new session.")
      } else if !self.receivedState, self.model.notice == Self.connecting {
        // A stale discovery entry: the app's session ended while it was in the background.
        self.show(Self.noSession)
      }
      self.render()
      if allowTypingSync, link.refused || endedNormally { self.refresh(allowTypingSync: true) }
    }
    link.start()
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.ackTimeout) { [weak self, weak link] in
      guard let self, let link, self.channel === link, !self.receivedState else { return }
      link.close()
    }
  }

  private func discover(_ name: String, ignoring deadToken: String?) -> KeyboardSession.Bridge? {
    guard let data = UIPasteboard(name: UIPasteboard.Name(name), create: false)?.data(forPasteboardType: KeyboardSession.payloadType),
          let bridge = KeyboardSession.decodeBridge(data, now: KeyboardSession.nowMs()), bridge.token != deadToken else { return nil }
    return bridge
  }

  private func receive(_ state: KeyboardSession.State) {
    let previous = session
    session = state.isLive(now: KeyboardSession.nowMs()) || state.isBusy ? state : nil
    if let session, let language = session.language,
       previous?.language != language || previous?.style != session.style {
      UserDefaults.standard.set(language, forKey: Self.languageKey)
      UserDefaults.standard.set(session.style?.rawValue, forKey: Self.styleKey)
    }
    // Kept after the session ends, like the language and style above. Whether tap learning is in
    // use follows it, so the report goes again.
    let settings = FullKeyboardSettings()
    var autocorrectChanged = false
    if let autocorrect = state.autocorrect, settings.autocorrect != autocorrect {
      settings.autocorrect = autocorrect
      autocorrectChanged = true
    }
    var multilingualChanged = false
    if let enabled = state.multilingualTyping, settings.multilingualTyping != enabled {
      settings.multilingualTyping = enabled
      multilingualChanged = true
    }
    var tapLearningChanged = false
    if let enabled = state.adaptiveTouch, enabled != AdaptiveTouchSettings().isEnabled {
      AdaptiveTouchSettings().isEnabled = enabled
      tapLearningChanged = true
    }
    if let resetAt = state.adaptiveTouchResetAt, AdaptiveTouch.reset(at: resetAt) { tapLearningChanged = true }
    var spellingsChanged = false
    if let enabled = state.personalSpellings, enabled != SpellingSettings().isEnabled {
      SpellingSettings().isEnabled = enabled
      spellingsChanged = true
    }
    if let resetAt = state.personalSpellingsResetAt, SpellingLearning.reset(at: resetAt) {
      // The words you undid twice, which autocorrect keeps in its own list, are learned spellings too.
      TypingJournal.delete()
      keyboard?.engine.autocorrect.forgetKeptWords()
      spellingsChanged = true
    }
    let typingChanged = tapLearningChanged || spellingsChanged || autocorrectChanged || multilingualChanged
    if typingChanged {
      keyboard?.syncSettings()
    }
    if tapLearningChanged {
      // The field's session began before this setting arrived; count it.
      AdaptiveTouch.current?.beginSession()
    }
    if typingChanged, let channel, let bridge {
      sendTypingReports(channel, bridge)
    }
    // Levels arrive up to 15 times a second while recording. They only repaint the dots, never the keyboard.
    if let previous, let session, session.phase == .recording, previous.phase == .recording,
       previous.requestId == session.requestId, previous.sessionEndsAt == session.sessionEndsAt,
       previous.agentReady == session.agentReady {
      if session.requestId == pendingId { keyboard?.pushLevel(CGFloat(session.level ?? 0)) }
      return
    }
    log.notice("KeyboardBridge received phase \(state.phase.rawValue, privacy: .public)")
    defer { render() }
    guard let pendingId, state.requestId == pendingId else {
      if session == nil {
        self.pendingId = nil
        if let error = state.error { show("Session ended. \(error)") }
      }
      return
    }
    if let text = KeyboardSession.insertion(state, pendingId: pendingId, inserted: insertedIds) {
      insertedIds.insert(pendingId)
      self.pendingId = nil
      guard pendingDocument == keyboard?.engine.target.documentIdentifier else {
        return show("Field changed. Dictate again to insert here.")
      }
      insertDictation(text)
      log.notice("SpeechPerf keyboard stage=inserted id=\(pendingId, privacy: .public)")
      return
    }
    switch state.phase {
    case .done where state.mode == .agent:
      self.pendingId = nil
      show("Sent to Agent. Check the Live Activity.")
    case .failed:
      self.pendingId = nil
      show(state.error ?? (pendingMode == .agent ? "Couldn't reach the agent. Try again." : "Dictation failed. Try again."))
    case .cancelled:
      // The keyboard's own cancel never gets here (it forgets the request first): this is the app ending it.
      self.pendingId = nil
      if let error = state.error { show(error) }
    case .done, .idle:
      self.pendingId = nil
    case .recording:
      keyboard?.pushLevel(CGFloat(state.level ?? 0))
    case .preparing, .transcribing:
      break
    }
  }

  private func start(_ mode: KeyboardSession.Mode) {
    guard pendingId == nil, localPhase == nil else { return }
    if channel == nil || connectedForTyping { refresh() }
    guard let session, session.isLive(now: KeyboardSession.nowMs()) else {
      if channel != nil && !connectedForTyping && !receivedState { return show(Self.connecting) }
      // An expired session finishing its last utterance still holds the microphone.
      if self.session?.isBusy == true { return show("Finishing the last take. Try again shortly.") }
      guard hasFullAccess else { return show("Turn on Allow Full Access in \(FullAccessHintView.path).") }
      if mode == .dictate, startLocally() { return }
      if model.notice != Self.downloadNotice { show(Self.noSession) }
      return
    }
    if mode == .agent, !session.agentReady {
      return show("Set up Agent Mode in Shuddhalekhan to ask the agent from here.")
    }
    let id = UUID().uuidString
    pendingId = id
    pendingMode = mode
    // Read the field through the engine: UIKit's non-optional `documentIdentifier` can be nil and trap.
    pendingDocument = keyboard?.engine.target.documentIdentifier
    guard send(.start, id: id) else { pendingId = nil; return }
    clearNotice()
    render()
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.ackTimeout) { [weak self] in
      guard let self, self.pendingId == id, self.session?.requestId != id else { return }
      // A start the app reads late would otherwise record for nobody until the utterance cap.
      self.send(.cancel, id: id)
      self.pendingId = nil
      self.show("Shuddhalekhan didn't respond. Open the app to check the session.")
      self.render()
    }
  }

  /// Dictates in the keyboard (iOS 26): with its own Parakeet where that fits in the keyboard's memory (downloaded on
  /// the first try), else with Apple's speech recognition, as Hex's keyboard does. False leaves it to the app: before
  /// iOS 26, or in a field UIKit can't name, which can't be told from the next one.
  private func startLocally() -> Bool {
    guard #available(iOS 26.0, *) else { return false }
    guard let document = keyboard?.engine.target.documentIdentifier else {
      log.notice("Keyboard dictation: unnamed field, requires a keyboard session")
      return false
    }
    // Until a session says the language, Apple's speech recognition in the iPhone's.
    let language = UserDefaults.standard.string(forKey: Self.languageKey)
    let parakeet = language.flatMap { try? ParakeetConfiguration(language: $0) }
    let memory = KeyboardParakeet.memory()
    let engine: KeyboardLocalDictation.Engine
    if let parakeet, KeyboardLocalDictation.canStart(parakeet) {
      engine = .parakeet(parakeet)
    } else if KeyboardLocalDictation.isDownloading {
      // Its notice holds the ✕, the only way to stop it.
      show(Self.downloadNotice)
      return true
    } else if let parakeet, !KeyboardParakeet.isInstalled(parakeet), KeyboardLocalDictation.canDownload {
      KeyboardLocalDictation.download(parakeet) { [weak self] ok in
        self?.show(ok ? "Ready. Tap Dictate to dictate right here." : "Couldn't download the speech model. Try again.")
      }
      // After the download starts, so this notice stays up with it.
      show(Self.downloadNotice)
      return true
    } else {
      // A Parakeet model held without the room to use it leaves its memory to this dictation.
      Task { await KeyboardParakeet.shared.release() }
      engine = .apple(language: language ?? "")
    }
    log.notice("Keyboard dictation engine=\(String(describing: engine), privacy: .public) language=\(language ?? "none", privacy: .public) footprint_mb=\(memory.footprint >> 20, privacy: .public) available_mb=\(memory.available >> 20, privacy: .public)")
    let local = self.local ?? makeLocal()
    pendingMode = .dictate
    pendingDocument = document
    let style = UserDefaults.standard.string(forKey: Self.styleKey).flatMap(DictationStyle.init(rawValue:)) ?? .legacy
    clearNotice()
    local.start(in: view, engine: engine, style: style)
    return true
  }

  private func makeLocal() -> KeyboardLocalDictation {
    let local = KeyboardLocalDictation()
    self.local = local
    local.onChange = { [weak self] in self?.render() }
    local.onLevel = { [weak self] in self?.keyboard?.pushLevel($0) }
    local.onText = { [weak self] text in
      guard let self else { return }
      guard self.pendingDocument == self.keyboard?.engine.target.documentIdentifier else {
        return self.show("Field changed. Dictate again to insert here.")
      }
      self.insertDictation(text)
    }
    local.onFailure = { [weak self] message, beforeRecording in
      // The microphone never opened here (permission, or iOS refused it): the app's session still can.
      // A late one (the model loaded slowly) doesn't follow the user to another field.
      guard let self else { return }
      if beforeRecording, self.pendingDocument == self.keyboard?.engine.target.documentIdentifier {
        self.log.notice("Keyboard dictation failed before recording, requires a keyboard session: \(message, privacy: .public)")
        self.show(Self.noSession)
      } else {
        self.show(message)
      }
    }
    return local
  }

  private var localPhase: KeyboardViewModel.StagePhase? {
    switch local?.phase {
    case nil, .idle?: nil
    case .starting?: .starting
    case .recording?: .recording
    case .transcribing?: .transcribing
    }
  }

  /// ✓, or lifting a held voice key. The session only stops a recording; before one starts there is nothing to
  /// keep, and a transcription already under way finishes by itself.
  private func stop() {
    if localPhase != nil { return local?.stop() ?? () }
    guard let pendingId else { return }
    send(.stop, id: pendingId)
  }

  /// Leaves at once; the app settles the request as cancelled, which this keyboard no longer waits for.
  private func cancel() {
    if localPhase != nil { return local?.cancel() ?? () }
    guard let pendingId else { return }
    send(.cancel, id: pendingId)
    self.pendingId = nil
    render()
  }

  private func setStyle(_ style: DictationStyle) {
    if channel == nil || connectedForTyping { refresh() }
    guard let channel, let bridge, let session, session.isLive(now: KeyboardSession.nowMs()) else {
      // The download's notice holds its ✕, the only way to stop it.
      if model.notice == Self.downloadNotice { return }
      return show(channel != nil && !connectedForTyping && !receivedState ? Self.connecting : Self.noSession)
    }
    guard pendingId == nil, !session.isBusy else { return }
    channel.send(KeyboardSession.Request(token: bridge.token,
      command: .init(id: UUID().uuidString, action: .setStyle, mode: .dictate,
        sentAt: KeyboardSession.nowMs(), style: style)))
  }

  @discardableResult
  private func send(_ action: KeyboardSession.Command.Action, id: String) -> Bool {
    guard let channel, let bridge else {
      session = nil
      show("Keyboard connection unavailable. Open Shuddhalekhan and start a new session.")
      return false
    }
    log.notice("SpeechPerf keyboard stage=\(action.rawValue, privacy: .public) id=\(id, privacy: .public)")
    channel.send(KeyboardSession.Request(token: bridge.token,
      command: .init(id: id, action: action, mode: pendingMode, sentAt: KeyboardSession.nowMs())))
    return true
  }

  private var activePhase: KeyboardSession.State.Phase? {
    guard let pendingId, let session, session.requestId == pendingId, session.isBusy else { return nil }
    return session.phase
  }

  /// A two-thumb Dictate replaces its range before spacing is calculated.
  private func insertDictation(_ transcript: String) {
    guard let keyboard else { return }
    keyboard.engine.commitHangulComposition()
    let replacedRange = keyboard.engine.applyPendingSelectionDictation()
    let proxy = textDocumentProxy
    let document = keyboard.engine.target.documentIdentifier
    let before = proxy.documentContextBeforeInput
    let after = proxy.documentContextAfterInput
    let replacingSelection = !(proxy.selectedText?.isEmpty ?? true)
    let insertion = KeyboardInsertion.text(transcript,
      before: replacingSelection ? nil : before, after: replacingSelection ? nil : after)
    proxy.insertText(insertion)
    // Undo only for an insert the host confirms, never over a replaced selection.
    keyboard.didInsertDictation(undo: replacingSelection || replacedRange ? nil : DictationUndo(text: insertion,
      document: document, before: before, after: after, resultingDocument: keyboard.engine.target.documentIdentifier,
      resultingBefore: proxy.documentContextBeforeInput, resultingAfter: proxy.documentContextAfterInput))
  }

  // MARK: Model

  /// Publishes only what changed: every assignment refreshes the whole keyboard.
  private func render() {
    let stage: KeyboardViewModel.StagePhase = switch (localPhase, pendingId, activePhase) {
    case (let local?, _, _): local
    case (nil, nil, _): .idle
    case (nil, _, .recording?): .recording
    case (nil, _, .transcribing?): .transcribing
    default: .starting
    }
    if model.stagePhase != stage { model.stagePhase = stage }
    if model.mode != pendingMode { model.mode = pendingMode }
    if model.style != session?.style { model.style = session?.style }
  }

  /// One line in the strip, over the suggestions, until the next keystroke, ✕, or a few seconds pass.
  private func show(_ notice: String) {
    model.notice = notice
    // A hidden keyboard (a download ending) keeps the notice for its return, but says nothing.
    if view.window != nil { UIAccessibility.post(notification: .announcement, argument: notice) }
    noticeWork?.cancel()
    // A download's notice stays up until it ends.
    guard notice != Self.downloadNotice else { return }
    let work = DispatchWorkItem { [weak self] in self?.clearNotice() }
    noticeWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.noticeDuration, execute: work)
  }

  private static let downloadNotice = "Downloading the speech model (several hundred MB). Keep the keyboard open…"

  private func clearNotice() {
    noticeWork?.cancel()
    noticeWork = nil
    if model.notice != nil { model.notice = nil }
  }
}

/// `UIDevice.playInputClick()` plays only while the visible input view adopts `UIInputViewAudioFeedback`; a
/// subview that adopts it plays nothing (UIKit's docs).
private final class ClickingInputView: UIInputView, UIInputViewAudioFeedback {
  var enableInputClicksWhenVisible: Bool { true }
}
