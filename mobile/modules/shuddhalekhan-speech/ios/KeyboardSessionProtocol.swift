import Foundation

// The foreground app publishes only a loopback port and session secret to a team-scoped named
// pasteboard. All commands and results use TCP:
// iOS denies the containing app pasteboard access while it records in the background.
enum KeyboardSession {
  enum Mode: String, Codable, Sendable { case dictate, agent }

  static let discoveryPasteboard = "com.shuddhalekhan.mobile.session.connection.v2"
  static let typingDiscoveryPasteboard = "com.shuddhalekhan.mobile.typing.connection.v1"
  static let payloadType = "com.shuddhalekhan.mobile.session.v2"
  static let maxTextBytes = 200_000
  static let maxErrorBytes = 500
  static let maxCommandAgeMs: Int64 = 15_000
  static let maxClockSkewMs: Int64 = 5_000

  struct Bridge: Codable, Equatable, Sendable {
    let port: UInt16
    let token: String
    let expiresAt: Int64
  }

  struct Request: Codable, Sendable {
    let token: String
    let command: Command?
    var tapLearning: TapLearning? = nil
    var spellings: Spellings? = nil
  }

  /// Requests stay small; a tap learning report with every key slot, or a full spellings report, fits.
  static let maxRequestBytes = 8_000

  /// What Learn Where I Tap has learned, for Settings › Keyboard › Typing Intelligence. The keyboard
  /// sends it when it connects to the app, after a setting from the app changes it, and
  /// when it hides. Counts and per-key averages for the keyboard size last shown; never single taps,
  /// letters typed or times.
  struct TapLearning: Codable, Equatable, Sendable {
    var enabled: Bool
    /// Kept in the keyboard's container (Full Access); false keeps it in memory until the keyboard closes.
    var saved: Bool
    /// The Reset Tap Learning this was learned after (`DictationPreferences.adaptiveTouchResetAt`), 0 for none.
    var resetAt: Double
    /// Labelled taps and keyboard sessions behind this profile, and what it needs before autocorrect uses it.
    var taps: Int
    var sessions: Int
    var neededTaps: Int
    var neededSessions: Int
    /// Has the taps and sessions; `active` is whether autocorrect uses it now (it stands by while
    /// recent taps fit the standard keys better).
    var ready: Bool
    var active: Bool
    /// Settings › Keyboard › Autocorrect as the keyboard last applied it: the app's may not have reached it yet.
    var autocorrect: Bool
    var keys: Keys?

    /// The letter keys in layout order. Positions are thousandths of the letter keys' span; offsets
    /// from a key's centre are hundredths of a keycap, right and down positive.
    struct Keys: Codable, Equatable, Sendable {
      var letters: [String]
      var rows: [Int]
      var x: [Int]
      var width: [Int]
      /// Row pitch and key height.
      var pitch: Int
      var height: Int
      /// The average point recent labelled taps landed, and how many taps it weighs (effective count):
      /// all 0 until a key has `minLandTaps`, so no report shows where one tap or a few landed.
      var landX: [Int]
      var landY: [Int]
      var landTaps: [Int]
      /// The personal centre autocorrect reads while `active`, at most 30 hundredths from the key's.
      var centreX: [Int]
      var centreY: [Int]
    }

    static let maxKeys = 40
    static let minLandTaps = 5

    var isValid: Bool {
      guard resetAt.isFinite, resetAt >= 0, [taps, sessions].allSatisfy({ (0...10_000_000).contains($0) }),
            [neededTaps, neededSessions].allSatisfy({ (1...10_000).contains($0) }) else { return false }
      guard let keys else { return true }
      let n = keys.letters.count
      let lengths = [keys.rows, keys.x, keys.width, keys.landX, keys.landY, keys.landTaps, keys.centreX, keys.centreY].map(\.count)
      func within(_ values: [Int], _ range: ClosedRange<Int>) -> Bool { values.allSatisfy(range.contains) }
      return (1...Self.maxKeys).contains(n) && lengths.allSatisfy({ $0 == n })
        && keys.letters.allSatisfy({ $0.count == 1 && $0.utf8.count <= 4 })
        && within(keys.rows, 0...5) && within(keys.x, 0...1_000) && within(keys.width, 1...1_000)
        && (1...1_000).contains(keys.pitch) && (1...keys.pitch).contains(keys.height)
        && within(keys.landX, -200...200) && within(keys.landY, -200...200) && within(keys.landTaps, 0...10_000_000)
        && keys.landTaps.indices.allSatisfy({ keys.landTaps[$0] >= Self.minLandTaps || (keys.landTaps[$0] == 0 && keys.landX[$0] == 0 && keys.landY[$0] == 0) })
        && within(keys.centreX, -30...30) && within(keys.centreY, -30...30)
    }
  }

  /// What Learn My Spellings has learned and how it is going, for Typing Intelligence; sent when
  /// `TapLearning` is. Single words and counts; never sentences, times or where they were typed.
  struct Spellings: Codable, Equatable, Sendable {
    struct Word: Codable, Equatable, Sendable {
      var word: String
      /// Times it taught, and how many of those the writer insisted on it (put it back, retyped or picked it).
      var uses: Int
      var insisted: Int
    }
    /// Words in a row, and how many the writer went back to change.
    struct Block: Codable, Equatable, Sendable {
      var words: Int
      var fixed: Int
    }
    /// A word the learned spellings changed: what space would have left without them, and what it left.
    struct Change: Codable, Equatable, Sendable {
      var typed: String
      var without: String
      var with: String
      /// False when the writer went back and changed it.
      var stood: Bool
    }

    var enabled: Bool
    /// Kept in the keyboard's container (Full Access); false keeps it in memory until the keyboard closes.
    var saved: Bool
    /// Whether autocorrect reads them where the keyboard last was: English with Hindi and Marathi Typing on.
    var inUse: Bool
    /// The Erase Learned Spellings this was learned after, 0 for none.
    var resetAt: Double
    /// Words typed, spellings learned, words the spellings changed, and changes the writer took back.
    var words: Int
    var learned: Int
    var changed: Int
    var takenBack: Int
    /// Words in a full block. The first block ever, then the latest.
    var blockWords: Int
    var blocks: [Block]
    /// The latest first.
    var changes: [Change]
    /// Words the shipped list doesn't have, the most used first, and those it has but now expects more.
    var own: [Word] = []
    var expected: [Word] = []

    static let maxOwn = 40
    static let maxExpected = 20
    static let maxBlocks = 12
    static let maxChanges = 12

    var isValid: Bool {
      func counts(_ values: [Int]) -> Bool { values.allSatisfy((0...10_000_000).contains) }
      func short(_ text: String) -> Bool { !text.isEmpty && text.utf8.count <= 160 }
      return resetAt.isFinite && resetAt >= 0 && counts([words, learned, changed, takenBack]) && (1...10_000).contains(blockWords)
        && own.count <= Self.maxOwn && expected.count <= Self.maxExpected
        && blocks.count <= Self.maxBlocks && changes.count <= Self.maxChanges
        && (own + expected).allSatisfy({ short($0.word) && counts([$0.uses, $0.insisted]) })
        && blocks.allSatisfy({ counts([$0.words, $0.fixed]) && $0.fixed <= $0.words })
        && changes.allSatisfy({ short($0.typed) && short($0.without) && short($0.with) })
    }
  }

  static func decodeBridge(_ data: Data, now: Int64) -> Bridge? {
    guard data.count <= 1_000, let bridge = try? JSONDecoder().decode(Bridge.self, from: data),
          bridge.port > 0, bridge.token.utf8.count == 44, bridge.expiresAt > now else { return nil }
    return bridge
  }

  static func decodeRequest(_ data: Data, token: String, now: Int64) -> Request? {
    guard data.count <= maxRequestBytes, let request = try? JSONDecoder().decode(Request.self, from: data),
          request.token == token, request.tapLearning?.isValid ?? true,
          request.spellings?.isValid ?? true else { return nil }
    if let command = request.command {
      guard let encoded = encode(command), decodeCommand(encoded, now: now) != nil else { return nil }
    }
    return request
  }

  struct Command: Codable, Equatable, Sendable {
    enum Action: String, Codable, Sendable { case start, stop, cancel, setStyle }
    let id: String
    let action: Action
    let mode: Mode
    let sentAt: Int64
    var style: DictationStyle? = nil
  }

  struct State: Codable, Equatable, Sendable {
    enum Phase: String, Codable, Sendable { case idle, preparing, recording, transcribing, done, failed, cancelled }
    /// Milliseconds since 1970; 0 means no session.
    let sessionEndsAt: Int64
    let requestId: String?
    let mode: Mode?
    let agentReady: Bool
    let phase: Phase
    let text: String?
    let error: String?
    let level: Float?
    var style: DictationStyle? = nil
    /// The session's Parakeet language (`ParakeetConfiguration.language`), which the keyboard keeps for dictating
    /// without a session (`KeyboardLocalDictation`).
    var language: String? = nil
    /// Settings › Keyboard › Autocorrect. The keyboard has no App Group to read the app's
    /// settings, so it saves this in its own `FullKeyboardSettings` whenever a session sends it.
    var autocorrect: Bool? = nil
    /// Settings › Keyboard › Hindi and Marathi Typing, saved by the keyboard like `autocorrect`.
    var multilingualTyping: Bool? = nil
    /// Settings › Keyboard › Learn Where I Tap and Reset Tap Learning, saved by the keyboard
    /// like `autocorrect` (`AdaptiveTouchSettings`).
    var adaptiveTouch: Bool? = nil
    var adaptiveTouchResetAt: Double? = nil
    /// Settings › Keyboard › Learn My Spellings and Erase Learned Spellings, likewise (`SpellingSettings`).
    var personalSpellings: Bool? = nil
    var personalSpellingsResetAt: Double? = nil

    static let ended = State(sessionEndsAt: 0, requestId: nil, mode: nil, agentReady: false,
      phase: .idle, text: nil, error: nil, level: nil)

    func isLive(now: Int64) -> Bool { sessionEndsAt > now }
    var isBusy: Bool { phase == .preparing || phase == .recording || phase == .transcribing }
    func with(_ phase: Phase, requestId: String?, mode: Mode? = nil, text: String? = nil,
              error: String? = nil, level: Float? = nil) -> State {
      State(sessionEndsAt: sessionEndsAt, requestId: requestId, mode: requestId == nil ? nil : mode ?? self.mode,
        agentReady: agentReady, phase: phase, text: text, error: error, level: phase == .recording ? level : nil, style: style,
        language: language, autocorrect: autocorrect, multilingualTyping: multilingualTyping, adaptiveTouch: adaptiveTouch,
        adaptiveTouchResetAt: adaptiveTouchResetAt, personalSpellings: personalSpellings,
        personalSpellingsResetAt: personalSpellingsResetAt)
    }
  }

  static func encode<T: Encodable>(_ value: T) -> Data? { try? JSONEncoder().encode(value) }

  static func decodeCommand(_ data: Data, now: Int64) -> Command? {
    guard data.count <= 1_000,
          let command = try? JSONDecoder().decode(Command.self, from: data),
          validId(command.id),
          command.action == .setStyle
            ? (command.mode == .dictate && command.style != nil && command.style != .legacy)
            : command.style == nil,
          command.sentAt >= now - maxCommandAgeMs,
          command.sentAt <= now + maxClockSkewMs else { return nil }
    return command
  }

  static func decodeState(_ data: Data) -> State? {
    guard data.count <= maxTextBytes * 7,
          let state = try? JSONDecoder().decode(State.self, from: data),
          state.requestId.map(validId) ?? true,
          (state.requestId == nil) == (state.mode == nil),
          (state.phase == .idle || state.requestId != nil),
          state.level.map({ state.phase == .recording && $0.isFinite && (0...1).contains($0) }) ?? true,
          (state.text?.utf8.count ?? 0) <= maxTextBytes,
          (state.error?.utf8.count ?? 0) <= maxErrorBytes,
          (state.language?.utf8.count ?? 0) <= 16,
          state.adaptiveTouchResetAt.map({ $0.isFinite && $0 > 0 }) ?? true,
          state.personalSpellingsResetAt.map({ $0.isFinite && $0 > 0 }) ?? true else { return nil }
    return state
  }

  /// App side: the state a command leads to, or nil when it must be ignored (session over, wrong or stale request).
  static func transition(_ state: State, on command: Command, now: Int64) -> State? {
    switch command.action {
    case .setStyle: return nil
    case .start:
      guard state.isLive(now: now), !state.isBusy, command.id != state.requestId else { return nil }
      if command.mode == .agent && !state.agentReady {
        return state.with(.failed, requestId: command.id, mode: command.mode,
          error: "Set up Agent Mode in Shuddhalekhan first.")
      }
      return state.with(.preparing, requestId: command.id, mode: command.mode)
    case .stop:
      guard command.id == state.requestId, command.mode == state.mode else { return nil }
      switch state.phase {
      case .preparing: return state.with(.cancelled, requestId: command.id)
      case .recording: return state.with(.transcribing, requestId: command.id)
      default: return nil
      }
    case .cancel:
      guard command.id == state.requestId, command.mode == state.mode, state.isBusy else { return nil }
      return state.with(.cancelled, requestId: command.id)
    }
  }

  static func captureReady(_ state: State, requestId: String, now: Int64) -> State? {
    guard state.phase == .preparing, state.requestId == requestId, state.isLive(now: now) else { return nil }
    return state.with(.recording, requestId: requestId)
  }

  /// Keyboard side: text to insert for the request this keyboard started, at most once per request.
  static func insertion(_ state: State, pendingId: String?, inserted: Set<String>) -> String? {
    guard state.mode == .dictate, let pendingId, state.requestId == pendingId, state.phase == .done, !inserted.contains(pendingId),
          let text = state.text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    return text
  }

  static func nowMs(_ date: Date = Date()) -> Int64 { Int64(date.timeIntervalSince1970 * 1_000) }

  private static func validId(_ id: String) -> Bool {
    !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && id.utf8.count <= 128
  }
}
