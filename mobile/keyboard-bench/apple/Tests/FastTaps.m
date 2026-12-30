#import "FastTaps.h"

@interface XCPointerEventPath : NSObject
- (instancetype)initForTouchAtPoint:(CGPoint)point offset:(double)offset;
- (void)liftUpAtOffset:(double)offset;
@end

@interface XCSynthesizedEventRecord : NSObject
- (instancetype)initWithName:(NSString *)name interfaceOrientation:(NSInteger)orientation;
- (void)addPointerEventPath:(XCPointerEventPath *)path;
- (BOOL)synthesizeWithError:(NSError **)error;
@end

BOOL FastTaps(NSArray<NSValue *> *points, double every, NSError **error) {
    XCSynthesizedEventRecord *record = [[NSClassFromString(@"XCSynthesizedEventRecord") alloc] initWithName:@"taps" interfaceOrientation:UIInterfaceOrientationPortrait];
    double at = 0;
    for (NSValue *point in points) {
        XCPointerEventPath *path = [[NSClassFromString(@"XCPointerEventPath") alloc] initForTouchAtPoint:point.CGPointValue offset:at];
        [path liftUpAtOffset:at + every * 0.4];
        [record addPointerEventPath:path];
        at += every;
    }
    return record != nil && [record synthesizeWithError:error];
}
