import XCTest

/// Types on Apple's own keyboard in the simulator and writes down what it makes of it.
/// Everything goes to the folder in OUT (the simulator can write to the Mac's disk).
final class Probe: XCTestCase {
    let out = URL(fileURLWithPath: ProcessInfo.processInfo.environment["OUT"]!)
    var shots = 0

    override func setUp() { continueAfterFailure = true }

    func write(_ line: String, to name: String) {
        let url = out.appendingPathComponent(name)
        if !FileManager.default.fileExists(atPath: url.path) { FileManager.default.createFile(atPath: url.path, contents: nil) }
        let file = try! FileHandle(forWritingTo: url)
        _ = try! file.seekToEnd()
        file.write(Data((line + "\n").utf8))
        try! file.close()
    }

    func shoot(_ name: String, _ app: XCUIApplication, tree: Bool = true) {
        shots += 1
        let stem = "\(self.name.contains("Add") ? "add" : "type")-\(shots)-\(name)"
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: out.appendingPathComponent(stem + ".png"))
        if tree { try? app.debugDescription.write(to: out.appendingPathComponent(stem + ".txt"), atomically: true, encoding: .utf8) }
    }

    // MARK: Settings: English (US) with Hindi and Marathi on one keyboard

    func testAddKeyboards() {
        let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        settings.launch()
        func tap(_ label: String) -> Bool {
            let match = settings.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND (elementType == %d OR elementType == %d OR elementType == %d)", label,
                XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.cell.rawValue, XCUIElement.ElementType.staticText.rawValue)).firstMatch
            for _ in 0..<14 {
                if match.waitForExistence(timeout: 1), match.isHittable { match.tap(); return true }
                settings.swipeUp()
            }
            write("not found: \(label)", to: "add.log")
            shoot("missing-\(label)", settings)
            return false
        }
        guard tap("General"), tap("Keyboard") else { return }
        // The row, not the page's title of the same name.
        let row = settings.cells["KEYBOARDS"].firstMatch
        guard row.waitForExistence(timeout: 5) else { return shoot("no-keyboards-row", settings) }
        row.tap()
        sleep(1)
        shoot("keyboards", settings)
        // An Indian phone starts with English and Hindi on one keyboard: open it and add Marathi.
        guard tap("English & Hindi") else { return }
        sleep(1)
        shoot("bilingual", settings)
        for name in ["Add Language", "Add"] {
            let add = settings.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
            if add.exists, add.isHittable { write("tapped \(add.label)", to: "add.log"); add.tap(); break }
        }
        sleep(1)
        shoot("add-language", settings)
        _ = tap("Marathi")
        sleep(1)
        shoot("marathi", settings)
        let done = settings.buttons["Done"].firstMatch
        if done.exists, done.isEnabled { done.tap(); sleep(1) }
        shoot("done", settings)
    }

    // MARK: Typing

    /// What was meant, then the letters tapped, each on its key's centre.
    static let phrases: [(String, String, String)] = [
        ("en", "i will see you", "i will see yoi"),
        ("en", "hello my friend", "helli my friend"),
        ("en", "this is the one", "this is teh one"),
        ("en", "because of that", "becuase of that"),
        ("hi", "mujhe ye nahi chahiye", "mujhe ye nahu chahiye"),
        ("hi", "tum kya kar rahe ho", "tum kys kar rahe ho"),
        ("hi", "ye bahut accha hai", "ye bahit accha hai"),
        ("hi", "mujhe pata nahi hai", "mujje pata nahi hai"),
        ("hi", "kaise ho yaar", "kaide ho yaar"),
        ("mr", "tu kasa ahe", "tu kasz ahe"),
        ("mr", "mala mahit nahi", "malq mahit nahi"),
        ("mr", "to ghari ahe", "to ghari ahr"),
        ("mr", "mi udya yeto mhanun", "mi udya yeto mhanyn"),
        ("mr", "tujha nav kay ahe", "tujhs nav kay ahe"),
        ("keep-hi", "mujhe ye nahi chahiye", "mujhe ye nahi chahiye"),
        ("keep-hi", "tum kya kar rahe ho yaar", "tum kya kar rahe ho yaar"),
        ("keep-mr", "tu kasa ahe mala sang", "tu kasa ahe mala sang"),
        ("keep-mr", "mi udya yeto mhanun sangitla", "mi udya yeto mhanun sangitla"),
    ]

    func testType() { type(fast: nil) }
    func testTypeFast() { type(fast: 0.12) }

    /// Shows the keyboard once, so iOS starts downloading its languages.
    func testWarmUp() {
        let app = XCUIApplication()
        app.launch()
        _ = app.keyboards.firstMatch.waitForExistence(timeout: 20)
        sleep(5)
        shoot("warm", app)
    }

    func type(fast: Double?) {
        let label = fast.map { "fast-\($0)" } ?? "typed"
        let app = XCUIApplication()
        app.launch()
        let field = app.textViews["text"]
        XCTAssert(field.waitForExistence(timeout: 20))
        write("modes\t" + app.staticTexts["modes"].label, to: "typed.tsv")
        for name in ["Continue", "Not Now"] where app.buttons[name].waitForExistence(timeout: 3) { app.buttons[name].tap() }
        shoot("ready-\(label)", app)

        let keyboard = app.keyboards.firstMatch
        guard keyboard.waitForExistence(timeout: 10) else { return XCTFail("no software keyboard") }
        var centres: [Character: CGPoint] = [:]
        for key in keyboard.keys.allElementsBoundByIndex where key.label.count == 1 {
            centres[Character(key.label.lowercased())] = CGPoint(x: key.frame.midX, y: key.frame.midY)
        }
        let space = keyboard.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] 'space' OR identifier ==[c] 'space'")).firstMatch
        guard centres.count >= 26, space.exists else { shoot("no-keys", app); return XCTFail("found \(centres.count) keys") }
        centres[" "] = CGPoint(x: space.frame.midX, y: space.frame.midY)
        write("keys\t" + centres.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value.x),\($0.value.y)" }.joined(separator: " "), to: "typed.tsv")

        // The first taps on a new keyboard can be lost while it loads: type until a word arrives.
        for _ in 0..<10 {
            _ = FastTaps("hello ".map { NSValue(cgPoint: centres[$0]!) }, 0.15, nil)
            sleep(2)
            let arrived = (field.value as? String ?? "").hasSuffix("hello ")
            app.buttons["Clear"].tap()
            if arrived { break }
        }
        let origin = app.coordinate(withNormalizedOffset: .zero)
        var taps = 0
        let began = Date()
        for (kind, meant, letters) in Self.phrases {
            app.buttons["Clear"].tap()
            var steps: [String] = []
            for word in letters.split(separator: " ") {
                let points = (word + " ").map { centres[$0]! }
                taps += points.count
                if let fast {
                    var error: NSError?
                    if !FastTaps(points.map { NSValue(cgPoint: $0) }, fast, &error) { write("fast taps failed: \(String(describing: error))", to: "typed.tsv"); return }
                } else {
                    for at in points { origin.withOffset(CGVector(dx: at.x, dy: at.y)).tap() }
                }
                steps.append((field.value as? String ?? "?").trimmingCharacters(in: .whitespaces))
            }
            write([label, kind, meant, letters, steps.last ?? "", steps.joined(separator: " | ")].joined(separator: "\t"), to: "typed.tsv")
        }
        write(String(format: "speed\t\(label)\t%d taps\t%.1f s", taps, Date().timeIntervalSince(began)), to: "typed.tsv")
        shoot("end-\(label)", app)
    }
}
