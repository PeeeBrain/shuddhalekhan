import UIKit

/// A bare text view for Apple's keyboard to type into. Nothing of Shuddhalekhan's runs here.
@main final class App: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        window = UIWindow(frame: UIScreen.main.bounds)
        window?.rootViewController = Page()
        window?.makeKeyAndVisible()
        return true
    }
}

final class Page: UIViewController {
    let text = UITextView(), clear = UIButton(type: .system), modes = UILabel()

    override func viewDidLoad() {
        view.backgroundColor = .systemBackground
        text.accessibilityIdentifier = "text"
        text.autocapitalizationType = .none
        text.autocorrectionType = CommandLine.arguments.contains("-plain") ? .no : .yes
        text.font = .systemFont(ofSize: 20)
        text.backgroundColor = .secondarySystemBackground
        clear.setTitle("Clear", for: .normal)
        clear.addAction(UIAction { [text] _ in text.text = "" }, for: .touchUpInside)
        modes.accessibilityIdentifier = "modes"
        modes.numberOfLines = 0
        modes.font = .systemFont(ofSize: 11)
        text.frame = CGRect(x: 16, y: 170, width: view.bounds.width - 32, height: 200)
        clear.frame = CGRect(x: 16, y: 120, width: 100, height: 44)
        modes.frame = CGRect(x: 120, y: 70, width: view.bounds.width - 136, height: 96)
        [text, clear, modes].forEach(view.addSubview)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        text.becomeFirstResponder()
        modes.text = "active: " + UITextInputMode.activeInputModes.map { $0.primaryLanguage ?? "?" }.joined(separator: ",")
            + " | checker: " + UITextChecker.availableLanguages.joined(separator: ",")
    }
}
