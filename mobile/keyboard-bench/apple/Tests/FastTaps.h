#import <UIKit/UIKit.h>

/// Taps each point (screen points) in turn, `every` seconds apart, as one synthesized event: XCUITest's
/// own `tap()` waits over half a second between taps. Uses XCTest's private event record, as WebDriverAgent does.
BOOL FastTaps(NSArray<NSValue *> *points, double every, NSError **error);
