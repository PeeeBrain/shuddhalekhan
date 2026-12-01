import Foundation
import onnxruntime

/// One loaded IndicConformer CTC model (`model.int8.onnx` and `tokens.txt` in `directory`), run on the CPU through
/// ONNX Runtime's C API with its default thread count. Not thread-safe: its owner runs one transcription at a time.
final class IndicConformer {
  private let environment: OpaquePointer
  private let session: OpaquePointer
  private let tokens: [String]
  private let inputNames: [String]
  private let outputName: String

  init(directory: URL) throws {
    tokens = IndicConformerFeatures.tokens(try String(contentsOf: directory.appendingPathComponent("tokens.txt"), encoding: .utf8))
    var environment: OpaquePointer?
    var session: OpaquePointer?
    do {
      try check(api.CreateEnv(ORT_LOGGING_LEVEL_WARNING, "IndicConformer", &environment))
      var options: OpaquePointer?
      try check(api.CreateSessionOptions(&options))
      defer { api.ReleaseSessionOptions(options) }
      try check(api.CreateSession(environment, directory.appendingPathComponent("model.int8.onnx").path, options, &session))
      // The exports name their inputs differently (audio_signal/length, or features/feature_lengths); order holds.
      inputNames = try (0..<2).map { try name(of: session, index: $0, input: true) }
      outputName = try name(of: session, index: 0, input: false)
    } catch {
      api.ReleaseSession(session)
      api.ReleaseEnv(environment)
      throw error
    }
    self.environment = environment!
    self.session = session!
  }

  deinit {
    api.ReleaseSession(session)
    api.ReleaseEnv(environment)
  }

  /// 16 kHz mono samples to Devanagari text, a piece at a time. Stops between pieces when its task is cancelled.
  func transcribe(_ samples: [Float]) throws -> String {
    // A piece that starts or ends mid-sentence decodes as garbage; half a second of silence at each cut fixes it.
    let silence = [Float](repeating: 0, count: 8_000)
    return try IndicConformerFeatures.segments(samples).map { range in
      try Task.checkCancellation()
      return try transcribe(piece: (range.lowerBound > 0 ? silence : []) + samples[range]
        + (range.upperBound < samples.count ? silence : []))
    }.filter { !$0.isEmpty }.joined(separator: " ")
  }

  private func transcribe(piece samples: [Float]) throws -> String {
    var (features, frames) = IndicConformerFeatures.logMel(samples)
    var length = [Int64(frames)]
    var memory: OpaquePointer?
    try check(api.CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault, &memory))
    defer { api.ReleaseMemoryInfo(memory) }

    var output: OpaquePointer?
    try features.withUnsafeMutableBytes { featureBytes in
      try length.withUnsafeMutableBytes { lengthBytes in
        var featureValue: OpaquePointer?
        var lengthValue: OpaquePointer?
        defer {
          api.ReleaseValue(featureValue)
          api.ReleaseValue(lengthValue)
        }
        let featureShape: [Int64] = [1, Int64(IndicConformerFeatures.bands), Int64(frames)]
        try check(api.CreateTensorWithDataAsOrtValue(memory, featureBytes.baseAddress, featureBytes.count, featureShape, 3,
          ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &featureValue))
        try check(api.CreateTensorWithDataAsOrtValue(memory, lengthBytes.baseAddress, lengthBytes.count, [1], 1,
          ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &lengthValue))
        let inputs: [OpaquePointer?] = [featureValue, lengthValue]
        var runOptions: OpaquePointer?
        try check(api.CreateRunOptions(&runOptions))
        defer { api.ReleaseRunOptions(runOptions) }
        // Hand the arena's scratch memory back after each piece: a long recording otherwise keeps ~400 MB more.
        try check(api.AddRunConfigEntry(runOptions, "memory.enable_memory_arena_shrinkage", "cpu:0"))
        try withCStrings(inputNames + [outputName]) { names in
          try check(api.Run(session, runOptions, names, inputs, 2, Array(names[2...]), 1, &output))
        }
      }
    }
    defer { api.ReleaseValue(output) }

    // Log probabilities, 1 × encoder frames × tokens. With one utterance every encoder frame is speech.
    var shapeInfo: OpaquePointer?
    try check(api.GetTensorTypeAndShape(output, &shapeInfo))
    defer { api.ReleaseTensorTypeAndShapeInfo(shapeInfo) }
    var shape = [Int64](repeating: 0, count: 3)
    try check(api.GetDimensions(shapeInfo, &shape, 3))
    guard shape[2] == Int64(tokens.count) else { throw IndicConformerError("The model and its tokens don't match.") }
    var data: UnsafeMutableRawPointer?
    try check(api.GetTensorMutableData(output, &data))
    // A recording too short for one encoder frame has no data.
    guard shape[1] > 0, let data else { return "" }
    let count = Int(shape[1] * shape[2])
    let probabilities = UnsafeBufferPointer(start: data.assumingMemoryBound(to: Float.self), count: count)
    return IndicConformerFeatures.decode(logProbabilities: probabilities, frames: Int(shape[1]), tokens: tokens)
  }
}

private let api: OrtApi = OrtGetApiBase()!.pointee.GetApi!(UInt32(ORT_API_VERSION))!.pointee

private func check(_ status: OpaquePointer?) throws {
  guard let status else { return }
  defer { api.ReleaseStatus(status) }
  throw IndicConformerError("Speech model error: \(api.GetErrorMessage(status).map { String(cString: $0) } ?? "unknown")")
}

private func name(of session: OpaquePointer?, index: Int, input: Bool) throws -> String {
  var allocator: UnsafeMutablePointer<OrtAllocator>?
  try check(api.GetAllocatorWithDefaultOptions(&allocator))
  var name: UnsafeMutablePointer<CChar>?
  try check(input ? api.SessionGetInputName(session, index, allocator, &name) : api.SessionGetOutputName(session, index, allocator, &name))
  defer { _ = api.AllocatorFree(allocator, name) }
  return String(cString: name!)
}

private func withCStrings<Result>(_ strings: [String], _ body: ([UnsafePointer<CChar>?]) throws -> Result) rethrows -> Result {
  let copies = strings.map { strdup($0) }
  defer { copies.forEach { free($0) } }
  return try body(copies.map { UnsafePointer($0) })
}
