import Foundation

/// Writes what the keyboard learned (`AdaptiveTouch`, `SpellingLearning`) to its own container.
nonisolated enum KeyboardPrivateFile {
    /// Kept only where backups leave it out.
    static func write(_ data: Data, to url: URL) -> Bool {
        let folder = url.deletingLastPathComponent()
        var excluded = URLResourceValues()
        excluded.isExcludedFromBackup = true
        try? FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        )
        var folderURL = folder
        guard (try? folderURL.setResourceValues(excluded)) != nil,
              (try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil else { return false }
        var fileURL = url
        guard (try? fileURL.setResourceValues(excluded)) != nil else {
            try? FileManager.default.removeItem(at: url)
            return false
        }
        return true
    }
}
