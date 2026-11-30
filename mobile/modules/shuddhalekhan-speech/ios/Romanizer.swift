import Foundation
import JavaScriptCore

/// Writes native Dictation's Devanagari in Latin letters when Output Script is Roman, with the app's own romanizer
/// (packages/shared/src/romanize.ts), which scripts/build-ios.sh bundles as romanizer.js. Other scripts pass through.
@MainActor
enum Romanizer {
  static func output(_ text: String, language: String) -> String {
    // A JavaScript exception returns undefined, never a string.
    guard DictationSettings.roman, let result = romanize?.call(withArguments: [text, language]), result.isString else { return text }
    return result.toString()
  }

  private static let romanize: JSValue? = {
    guard let url = Bundle.main.url(forResource: "romanizer", withExtension: "js"),
          let source = try? String(contentsOf: url, encoding: .utf8),
          let context = JSContext() else { return nil }
    context.evaluateScript(source)
    let value = context.objectForKeyedSubscript("romanize")
    return value?.isObject == true ? value : nil
  }()
}
