import CryptoKit
import Foundation

/// The on-device model for a language: IndicConformer for Marathi and Hindi, Parakeet for the rest.
enum LocalSpeechConfiguration: Sendable {
  case parakeet(ParakeetConfiguration)
  case indicConformer(IndicConformerModel)

  init(language: String) throws {
    if let model = IndicConformerModel(language: language) {
      self = .indicConformer(model)
    } else {
      self = .parakeet(try ParakeetConfiguration(language: language))
    }
  }

  var language: String {
    switch self {
    case .parakeet(let configuration): configuration.language
    case .indicConformer(let model): model.language
    }
  }
}

/// AI4Bharat's IndicConformer CTC model for one language, pinned to the files desktop's Managed Local catalog uses
/// (app/src/main/managed-local-catalog.ts). Installed under Application Support only after its hashes match.
struct IndicConformerModel: Sendable, Equatable {
  let language: String
  private let model: Pin

  init?(language: String) {
    switch language.lowercased().split(separator: "-").first {
    case "mr": self = .marathi
    case "hi": self = .hindi
    default: return nil
    }
  }

  private init(language: String, model: Pin) {
    self.language = language
    self.model = model
  }

  private static let marathi = IndicConformerModel(language: "mr", model: Pin(
    url: "https://huggingface.co/yashwantraoraut/indic-conformer-marathi-onnx/resolve/306254f26534b6d52640b8b435e43b47f5eed60a/model.int8.onnx",
    bytes: 196_904_627, sha256: "6510c2eb39092ee2f2a10c689e381034d468d10da1888953cbf92c8a2a1fd711"))
  private static let hindi = IndicConformerModel(language: "hi", model: Pin(
    url: "https://huggingface.co/parismitaglobalsolutions/indicconformer-sherpa-onnx/resolve/9721eb71eea141fae0982cfcdb9dd2e3d4953c4a/hi/model.int8.onnx",
    bytes: 197_595_593, sha256: "915c71e04dd7e5378a4057fdebb252b3a587188e4e99db6d7ce0909ad5ad05fa"))
  // Both languages share one vocabulary.
  private static let tokens = Pin(
    url: "https://huggingface.co/yashwantraoraut/indic-conformer-marathi-onnx/resolve/306254f26534b6d52640b8b435e43b47f5eed60a/tokens.txt",
    bytes: 67_605, sha256: "ee60967630213f31951817ac8b402b92ec18cce80718a24a49b388e56672dfb2")

  private static var root: URL {
    URL.applicationSupportDirectory.appendingPathComponent("IndicConformer", isDirectory: true)
  }

  /// Named after its pinned hash, so a new pin installs beside the old files instead of trusting them.
  var directory: URL { Self.root.appendingPathComponent("\(language)-\(model.sha256.prefix(12))", isDirectory: true) }

  var isInstalled: Bool {
    ["model.int8.onnx", "tokens.txt"].allSatisfy { FileManager.default.fileExists(atPath: directory.appendingPathComponent($0).path) }
  }

  /// Downloads both files into a staging folder, checks their hashes, then moves the folder into place and removes
  /// this language's older installs. Always downloads, so Retry repairs an install that fails to load. `progress`
  /// gets the fraction of bytes downloaded.
  func install(progress: @escaping @Sendable (Double) -> Void) async throws {
    let manager = FileManager.default
    var root = Self.root
    try manager.createDirectory(at: root, withIntermediateDirectories: true)
    var resources = URLResourceValues()
    resources.isExcludedFromBackup = true
    try root.setResourceValues(resources)
    // A download the app was closed during leaves its staging folder; installs run one at a time.
    for entry in (try? manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
    where entry.lastPathComponent.hasPrefix(".staging-") {
      try? manager.removeItem(at: entry)
    }
    let staging = root.appendingPathComponent(".staging-\(UUID().uuidString)", isDirectory: true)
    try manager.createDirectory(at: staging, withIntermediateDirectories: true)
    defer { try? manager.removeItem(at: staging) }

    let total = Double(Self.tokens.bytes + model.bytes)
    try await Self.tokens.download(to: staging.appendingPathComponent("tokens.txt")) { progress(Double($0) / total) }
    try await model.download(to: staging.appendingPathComponent("model.int8.onnx")) {
      progress(Double(Self.tokens.bytes + $0) / total)
    }
    try? manager.removeItem(at: directory)
    try manager.moveItem(at: staging, to: directory)
    for old in (try? manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
    where old.lastPathComponent.hasPrefix("\(language)-") && old.lastPathComponent != directory.lastPathComponent {
      try? manager.removeItem(at: old)
    }
  }

  private struct Pin: Sendable, Equatable {
    let url: String
    let bytes: Int64
    let sha256: String

    func download(to destination: URL, progress: @escaping @Sendable (Int64) -> Void) async throws {
      let observer = DownloadObserver(progress)
      let (file, response) = try await URLSession.shared.download(from: URL(string: url)!, delegate: observer)
      defer { try? FileManager.default.removeItem(at: file) }
      guard (response as? HTTPURLResponse)?.statusCode == 200, try Self.hash(of: file) == sha256 else {
        throw IndicConformerError("The speech model download was incomplete or changed. Try again.")
      }
      try FileManager.default.moveItem(at: file, to: destination)
    }

    private static func hash(of file: URL) throws -> String {
      let handle = try FileHandle(forReadingFrom: file)
      defer { try? handle.close() }
      var hasher = SHA256()
      while let chunk = try handle.read(upToCount: 4 << 20), !chunk.isEmpty { hasher.update(data: chunk) }
      return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
  }

  /// Reports a download's received bytes every megabyte, so the bridge sees a few hundred events, not thousands.
  private final class DownloadObserver: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let progress: @Sendable (Int64) -> Void
    private var observation: NSKeyValueObservation?
    private var reported: Int64 = 0  // Written only by KVO, which a task's progress sends one at a time.

    init(_ progress: @escaping @Sendable (Int64) -> Void) { self.progress = progress }

    func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) {
      observation = task.progress.observe(\.completedUnitCount) { [weak self] value, _ in
        guard let self, value.completedUnitCount - self.reported >= 1 << 20 else { return }
        self.reported = value.completedUnitCount
        self.progress(value.completedUnitCount)
      }
    }
  }
}

struct IndicConformerError: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}
