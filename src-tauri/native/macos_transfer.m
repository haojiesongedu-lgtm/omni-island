#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <sys/sysctl.h>
#import <unistd.h>

static id savedWindow, savedField;
static NSRunningApplication *savedApp;

static id attr(id object, CFStringRef key) {
    CFTypeRef value = NULL;
    if (!object || AXUIElementCopyAttributeValue((__bridge AXUIElementRef)object, key, &value) != kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}

static BOOL plainInput(void) {
    TISInputSourceRef source = TISCopyCurrentKeyboardInputSource();
    if (!source) return NO;
    CFStringRef type = TISGetInputSourceProperty(source, kTISPropertyInputSourceType);
    BOOL plain = type && CFEqual(type, kTISTypeKeyboardLayout);
    CFRelease(source);
    return plain && !(NSEvent.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagOption |
        NSEventModifierFlagControl | NSEventModifierFlagShift)) && !NSEvent.pressedMouseButtons;
}

static BOOL allowed(pid_t pid) {
    struct kinfo_proc info = {0};
    size_t size = sizeof info;
    int mib[] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, pid };
    return pid > 0 && pid != getpid() && geteuid() != 0 &&
        !sysctl(mib, 4, &info, &size, NULL, 0) && size == sizeof info &&
        info.kp_eproc.e_ucred.cr_uid == geteuid() && AXIsProcessTrusted();
}

static BOOL editable(id field) {
    NSString *role = attr(field, kAXRoleAttribute);
    Boolean writable = false;
    return ([role isEqual:@"AXTextField"] || [role isEqual:@"AXTextArea"]) &&
        ![attr(field, kAXSubroleAttribute) isEqual:@"AXSecureTextField"] &&
        [attr(field, kAXEnabledAttribute) boolValue] &&
        AXUIElementIsAttributeSettable((__bridge AXUIElementRef)field, kAXSelectedTextAttribute, &writable) == kAXErrorSuccess && writable;
}

bool oi_capture(pid_t pid) {
    if (![NSThread isMainThread]) return false;
    savedWindow = savedField = savedApp = nil;
    if (!allowed(pid)) return false;
    NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
    if (app.processIdentifier != pid) return false;
    id ax = CFBridgingRelease(AXUIElementCreateApplication(pid));
    AXUIElementSetMessagingTimeout((__bridge AXUIElementRef)ax, 0.08);
    id field = attr(ax, kAXFocusedUIElementAttribute);
    id win = attr(ax, kAXFocusedWindowAttribute);
    if (!win || !editable(field) || ![win isEqual:attr(field, kAXWindowAttribute)]) return false;
    savedWindow = win;
    savedField = field;
    savedApp = app;
    return true;
}

uint64_t oi_sequence(void) {
    @autoreleasepool { return NSPasteboard.generalPasteboard.changeCount; }
}

bool oi_paste(NSWindow *panel, pid_t pid, uint64_t seq) {
    if (![NSThread isMainThread] || !allowed(pid) || !plainInput() || savedApp.terminated ||
        savedApp.processIdentifier != pid || oi_sequence() != seq) return false;
    id ax = CFBridgingRelease(AXUIElementCreateApplication(pid));
    AXUIElementSetMessagingTimeout((__bridge AXUIElementRef)ax, 0.08);
    if (![savedWindow isEqual:attr(ax, kAXFocusedWindowAttribute)] ||
        ![savedField isEqual:attr(ax, kAXFocusedUIElementAttribute)]) return false;
    NSRunningApplication *current = NSWorkspace.sharedWorkspace.frontmostApplication;
    if (current.processIdentifier == getpid() && panel.isKeyWindow) {
        if (@available(macOS 14.0, *)) [NSApp yieldActivationToApplication:savedApp];
        if (![savedApp activateWithOptions:0]) return false;
    } else if (![current isEqual:savedApp]) return false;
    NSString *text = [NSPasteboard.generalPasteboard stringForType:NSPasteboardTypeString];
    if (!text.length || !editable(savedField) ||
        ![savedWindow isEqual:attr(ax, kAXFocusedWindowAttribute)] ||
        ![savedField isEqual:attr(ax, kAXFocusedUIElementAttribute)] ||
        ![savedApp isEqual:NSWorkspace.sharedWorkspace.frontmostApplication] ||
        !plainInput() || oi_sequence() != seq) return false;
    return AXUIElementSetAttributeValue((__bridge AXUIElementRef)savedField,
        kAXSelectedTextAttribute, (__bridge CFStringRef)text) == kAXErrorSuccess;
}

@interface OIFileSource : NSObject<NSDraggingSource>
@end
@implementation OIFileSource
- (NSDragOperation)draggingSession:(NSDraggingSession *)session sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
    return context == NSDraggingContextOutsideApplication ? NSDragOperationCopy : NSDragOperationNone;
}
@end

bool oi_drag(NSWindow *panel, const char *json) {
    if (![NSThread isMainThread] || !(NSEvent.pressedMouseButtons & 1)) return false;
    NSEvent *event = NSApp.currentEvent;
    if (event.window != panel || (event.type != NSEventTypeLeftMouseDragged && event.type != NSEventTypeLeftMouseDown)) return false;
    static OIFileSource *source;
    if (!source) source = [OIFileSource new];
    NSView *view = panel.contentView;
    NSPoint point = [view convertPoint:event.locationInWindow fromView:nil];
    NSMutableArray *items = [NSMutableArray array];
    NSData *data = [NSData dataWithBytes:json length:strlen(json)];
    for (NSString *path in [NSJSONSerialization JSONObjectWithData:data options:0 error:nil]) {
        NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:[NSURL fileURLWithPath:path]];
        [item setDraggingFrame:NSMakeRect(point.x - 16, point.y - 16, 32, 32) contents:[NSWorkspace.sharedWorkspace iconForFile:path]];
        [items addObject:item];
    }
    return items.count && [view beginDraggingSessionWithItems:items event:event source:source] != nil;
}
