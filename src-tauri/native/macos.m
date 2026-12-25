#import <AppKit/AppKit.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <ServiceManagement/ServiceManagement.h>
#import <Security/Security.h>
#import <ApplicationServices/ApplicationServices.h>
#import <AVFoundation/AVFoundation.h>
#include "capture_geometry.h"
#include <unistd.h>
#include <signal.h>

// Every returned allocation is owned by Rust and released with bshot_free.
void bshot_free(void *pointer) { free(pointer); }
static char *message(NSString *value) { return strdup(value.UTF8String ?: "macOS operation failed"); }
static void on_main(dispatch_block_t action) {
    if (NSThread.isMainThread) action(); else dispatch_sync(dispatch_get_main_queue(), action);
}
static double desktop_scale(void) {
    __block double scale = 1;
    on_main(^{ scale = NSScreen.screens.firstObject.backingScaleFactor ?: 1; });
    return scale;
}
double bshot_desktop_scale(void) { return desktop_scale(); }
char *bshot_displays(void) {
    @autoreleasepool {
        double scale = desktop_scale();
        CGDirectDisplayID ids[32]; uint32_t count = 0;
        if (CGGetActiveDisplayList(32, ids, &count) != kCGErrorSuccess) return strdup("[]");
        NSMutableArray *items = [NSMutableArray array];
        for (uint32_t i = 0; i < count; i++) {
            CGRect r = CGDisplayBounds(ids[i]);
            [items addObject:@[@(llround(r.origin.x*scale)), @(llround(r.origin.y*scale)), @(llround(r.size.width*scale)), @(llround(r.size.height*scale))]];
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:items options:0 error:nil];
        return message([[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]);
    }
}
bool bshot_screen_permission(bool request) {
    if (CGPreflightScreenCaptureAccess()) return true;
    if (!request) return false;
    CGRequestScreenCaptureAccess();
    return CGPreflightScreenCaptureAccess();
}
bool bshot_primary_mouse_down(void) {
    return CGEventSourceButtonState(kCGEventSourceStateCombinedSessionState, kCGMouseButtonLeft);
}
bool bshot_cursor(double scale, int32_t *x, int32_t *y) {
    CGEventRef event = CGEventCreate(NULL);
    if (!event) return false;
    CGPoint point = CGEventGetLocation(event);
    CFRelease(event);
    *x = (int32_t)llround(point.x*scale); *y = (int32_t)llround(point.y*scale);
    return true;
}

// Called on a worker thread. Completion blocks never retain caller-owned pointers,
// so a timed-out capture can finish safely after this function has returned.
char *bshot_capture(int32_t x, int32_t y, uint32_t width, uint32_t height, uint8_t *output) {
    @autoreleasepool {
        if (NSThread.isMainThread) return message(@"屏幕采集不能在主线程执行");
        __block SCShareableContent *content = nil;
        __block NSError *failure = nil;
        dispatch_semaphore_t ready = dispatch_semaphore_create(0);
        [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES completionHandler:^(SCShareableContent *value, NSError *error) {
            content = value; failure = error; dispatch_semaphore_signal(ready);
        }];
        if (dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, 10*NSEC_PER_SEC))) return message(@"读取显示器超时，请重新尝试");
        if (!content) return message(failure.localizedDescription ?: @"无法读取显示器");
        double scale = desktop_scale();
        CGRect request = CGRectMake(x/scale,y/scale,width/scale,height/scale);
        CGColorSpaceRef color = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        if (!color) return message(@"无法创建截图色彩空间");
        CGContextRef canvas = CGBitmapContextCreate(output,width,height,8,(size_t)width*4,color,kCGImageAlphaPremultipliedLast|kCGBitmapByteOrder32Big);
        CGColorSpaceRelease(color);
        if (!canvas) return message(@"无法分配截图画布");
        CGContextSetRGBFillColor(canvas,0,0,0,1); CGContextFillRect(canvas,CGRectMake(0,0,width,height));
        BOOL captured = NO;
        for (SCDisplay *display in content.displays) {
            BShotDisplaySlice slice;
            if (!bshot_display_slice(request, CGDisplayBounds(display.displayID), scale, &slice)) continue;
            NSMutableArray *excluded = [NSMutableArray array];
            for (SCWindow *window in content.windows) {
                // Keep existing pins in screenshots; omit only capture/recording UI.
                if (window.owningApplication.processID == getpid() &&
                    ([window.title containsString:@"截图与贴图"] || [window.title containsString:@"屏幕选择"] || [window.title containsString:@"录屏"] || [window.title containsString:@"录制"])) [excluded addObject:window];
            }
            SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:excluded];
            SCStreamConfiguration *config = [SCStreamConfiguration new];
            config.sourceRect = slice.source;
            config.width = slice.pixels.size.width;
            config.height = slice.pixels.size.height;
            config.showsCursor = NO; config.scalesToFit = YES;
            __block CGImageRef result = NULL;
            __block NSError *captureError = nil;
            dispatch_semaphore_t done = dispatch_semaphore_create(0);
            // Wrap the CGImage in an ARC object so late completions cannot leak it.
            __block id retainedImage = nil;
            [SCScreenshotManager captureImageWithFilter:filter configuration:config completionHandler:^(CGImageRef image, NSError *error) {
                retainedImage = image ? (__bridge id)image : nil;
                result = image; captureError = error; dispatch_semaphore_signal(done);
            }];
            if (dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,10*NSEC_PER_SEC))) {
                CGContextRelease(canvas); return message(@"截图超时，请重新尝试");
            }
            if (!result) { CGContextRelease(canvas); return message(captureError.localizedDescription ?: @"屏幕采集失败"); }
            CGContextDrawImage(canvas,bshot_bottom_origin(slice.pixels, height),(__bridge CGImageRef)retainedImage);
            captured = YES;
        }
        CGContextRelease(canvas);
        if (!captured) return message(@"坐标不在屏幕范围内");
        return NULL;
    }
}

int bshot_login_status(void) {
    __block NSInteger status;
    on_main(^{ status = SMAppService.mainAppService.status; });
    return (int)status;
}
char *bshot_login_set(bool enabled) {
    @autoreleasepool {
        __block NSError *error = nil;
        __block BOOL ok;
        on_main(^{ ok = enabled ? [SMAppService.mainAppService registerAndReturnError:&error] : [SMAppService.mainAppService unregisterAndReturnError:&error]; });
        if (!ok) return message(error.localizedDescription ?: @"无法修改登录启动项");
        return NULL;
    }
}

void bshot_login_settings(void) { on_main(^{ [SMAppService openSystemSettingsLoginItems]; }); }

char *bshot_window_targets(void) {
    @autoreleasepool {
        NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,kCGNullWindowID));
        NSMutableArray *targets = [NSMutableArray array];
        double scale = desktop_scale();
        for (NSDictionary *window in windows) {
            if ([window[(id)kCGWindowOwnerPID] intValue] == getpid() || [window[(id)kCGWindowLayer] intValue] != 0 || [window[(id)kCGWindowAlpha] doubleValue] <= 0) continue;
            CGRect r;
            if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(id)kCGWindowBounds],&r) || CGRectIsEmpty(r)) continue;
            [targets addObject:@{ @"handle":window[(id)kCGWindowNumber], @"rectangle":@[@(llround(r.origin.x*scale)),@(llround(r.origin.y*scale)),@(llround(r.size.width*scale)),@(llround(r.size.height*scale))] }];
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:targets options:0 error:nil];
        return message([[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]);
    }
}

void bshot_window_configure(void *pointer) {
    on_main(^{
        NSWindow *window = (__bridge NSWindow *)pointer;
        window.collectionBehavior |= NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
        window.animationBehavior = NSWindowAnimationBehaviorNone;
    });
}

// WindowServer hit-tests transparent windows by their rendered alpha. Keep a
// native opaque backing under a frozen desktop so a WebKit GPU restart cannot
// route the user's click into the application beneath the selection overlay.
void bshot_capture_background(void *pointer, bool opaque) {
    on_main(^{
        NSWindow *window = (__bridge NSWindow *)pointer;
        window.backgroundColor = opaque ? NSColor.blackColor : NSColor.clearColor;
        window.opaque = opaque;
    });
}

static NSDictionary *keychain_query(const char *key) {
    NSString *service = [NSString stringWithFormat:@"%@.translation", NSBundle.mainBundle.bundleIdentifier ?: @"dev.baofm.bshot.review"];
    return @{(id)kSecClass:(id)kSecClassGenericPassword,(id)kSecAttrService:service,(id)kSecAttrAccount:[NSString stringWithUTF8String:key]};
}
char *bshot_secret_write(const char *key, const char *secret) {
    @autoreleasepool {
        NSMutableDictionary *query = [keychain_query(key) mutableCopy];
        query[(id)kSecValueData] = [[NSString stringWithUTF8String:secret] dataUsingEncoding:NSUTF8StringEncoding];
        query[(id)kSecAttrAccessible] = (id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
        OSStatus status = SecItemAdd((__bridge CFDictionaryRef)query,NULL);
        return status == errSecSuccess ? NULL : message([NSString stringWithFormat:@"无法保存翻译密钥到钥匙串（%d）",(int)status]);
    }
}
char *bshot_secret_read(const char *key, char **secret) {
    @autoreleasepool {
        NSMutableDictionary *query = [keychain_query(key) mutableCopy];
        query[(id)kSecReturnData] = @YES; query[(id)kSecMatchLimit] = (id)kSecMatchLimitOne;
        CFTypeRef data = NULL;
        OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query,&data);
        if (status != errSecSuccess) return message(@"无法读取钥匙串中的翻译密钥，请重新填写并保存");
        NSData *bytes = CFBridgingRelease(data);
        NSString *value = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
        if (!value) return message(@"翻译密钥编码无效，请重新配置");
        *secret = message(value);
        return NULL;
    }
}
void bshot_secret_delete(const char *key) {
    @autoreleasepool { SecItemDelete((__bridge CFDictionaryRef)keychain_query(key)); }
}

#ifdef BSHOT_DESKTOP_REVIEW
#import <WebKit/WebKit.h>
#import <AVFoundation/AVFoundation.h>
static AVAudioPlayer *reviewTone;
void bshot_review_tone(bool enabled) {
    if (!enabled) { [reviewTone stop];reviewTone=nil;return; }
    uint32_t count=48000, dataLength=count*2, riffLength=dataLength+36, rate=48000, byteRate=96000;
    uint16_t format=1, channels=1, align=2, bits=16;uint32_t fmtLength=16;
    NSMutableData *wav=[NSMutableData data];
    [wav appendBytes:"RIFF" length:4];[wav appendBytes:&riffLength length:4];[wav appendBytes:"WAVEfmt " length:8];[wav appendBytes:&fmtLength length:4];[wav appendBytes:&format length:2];[wav appendBytes:&channels length:2];[wav appendBytes:&rate length:4];[wav appendBytes:&byteRate length:4];[wav appendBytes:&align length:2];[wav appendBytes:&bits length:2];[wav appendBytes:"data" length:4];[wav appendBytes:&dataLength length:4];
    for(uint32_t i=0;i<count;i++){int16_t value=(int16_t)(sin(i*2*M_PI*440/48000)*4000);[wav appendBytes:&value length:2];}
    reviewTone=[[AVAudioPlayer alloc] initWithData:wav error:nil];reviewTone.numberOfLoops=-1;[reviewTone play];
}
static NSArray<NSPasteboardItem *> *reviewClipboard;
// A timed-out review must still restore the clipboard before terminating.
static dispatch_source_t reviewTermination;
void bshot_review_clipboard(bool restore) {
    on_main(^{
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        if (restore) {
            if (!reviewClipboard) return;
            [board clearContents]; [board writeObjects:reviewClipboard]; reviewClipboard = nil;
        } else {
            NSMutableArray *items = [NSMutableArray array];
            for (NSPasteboardItem *source in board.pasteboardItems) {
                NSPasteboardItem *copy = [NSPasteboardItem new];
                for (NSString *type in source.types) { NSData *data = [source dataForType:type]; if (data) [copy setData:data forType:type]; }
                [items addObject:copy];
            }
            reviewClipboard = items;
            if (!reviewTermination) {
                signal(SIGTERM, SIG_IGN);
                reviewTermination = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGTERM, 0, dispatch_get_main_queue());
                dispatch_source_set_event_handler(reviewTermination, ^{
                    bshot_review_clipboard(true);
                    exit(1);
                });
                dispatch_resume(reviewTermination);
            }
        }
    });
}
static NSMutableArray *reviewMouseEvents;
static id reviewMouseMonitor;
bool bshot_review_drag(double x, double y, double right, double bottom) {
    if (!CGPreflightPostEventAccess()) return false;
    on_main(^{
        reviewMouseEvents = [NSMutableArray array];
        if (!reviewMouseMonitor) reviewMouseMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskMouseMoved|NSEventMaskLeftMouseDown|NSEventMaskLeftMouseDragged|NSEventMaskLeftMouseUp handler:^NSEvent *(NSEvent *event) {
            if (reviewMouseEvents.count < 40) [reviewMouseEvents addObject:@{@"type":@(event.type), @"window":@(event.windowNumber), @"time":@(event.timestamp)}];
            return event;
        }];
    });
    double scale = desktop_scale();
    CGEventRef current = CGEventCreate(NULL);
    CGPoint previous = current ? CGEventGetLocation(current) : CGPointZero;
    if (current) CFRelease(current);
    CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStatePrivate);
    if (!source) return false;
    CGEventSourceSetLocalEventsSuppressionInterval(source, 0);
    CGPoint points[] = {CGPointMake(x/scale,y/scale),CGPointMake(x/scale,y/scale),CGPointMake(right/scale,bottom/scale),CGPointMake(right/scale,bottom/scale),previous};
    CGEventType types[] = {kCGEventMouseMoved,kCGEventLeftMouseDown,kCGEventLeftMouseDragged,kCGEventLeftMouseUp,kCGEventMouseMoved};
    for (int i=0;i<5;i++) {
        CGEventRef event = CGEventCreateMouseEvent(source,types[i],points[i],kCGMouseButtonLeft);
        if (!event) continue;
        CGEventSetFlags(event, 0);
        CGEventSetIntegerValueField(event, kCGMouseEventClickState, 1);
        CGEventPost(kCGHIDEventTap,event); CFRelease(event); usleep(150000);
    }
    CFRelease(source);
    return true;
}
// App-local AppKit events exercise the real responder/menu chain without
// requiring permission to inject input into other applications.
void bshot_review_activate(void *pointer) {
    on_main(^{
        NSWindow *window = (__bridge NSWindow *)pointer;
        [NSApp activateIgnoringOtherApps:YES];
        [window makeKeyAndOrderFront:nil];
    });
}
void bshot_review_key(void *pointer, unsigned short code, unsigned long long modifiers, const char *characters) {
    NSString *text = [NSString stringWithUTF8String:characters];
    on_main(^{
        NSWindow *window = (__bridge NSWindow *)pointer;
        for (NSNumber *type in @[@(NSEventTypeKeyDown), @(NSEventTypeKeyUp)]) {
            NSEvent *event = [NSEvent keyEventWithType:type.unsignedIntegerValue
                location:NSZeroPoint modifierFlags:modifiers
                timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber
                context:nil characters:text charactersIgnoringModifiers:text isARepeat:NO keyCode:code];
            [NSApp sendEvent:event];
        }
    });
}
char *bshot_review_window_info(void *pointer) {
    __block char *result;
    on_main(^{
        NSWindow *window = (__bridge NSWindow *)pointer;
        NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, (CGWindowID)window.windowNumber));
        CGRect bounds = CGRectZero;
        BOOL hasBounds = windows.count && CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)windows.firstObject[(id)kCGWindowBounds], &bounds);
        double scale = desktop_scale();
        NSDictionary *data = @{
            @"desktopBounds": hasBounds ? @[@(llround(bounds.origin.x*scale)), @(llround(bounds.origin.y*scale)), @(llround(bounds.size.width*scale)), @(llround(bounds.size.height*scale))] : NSNull.null,
            @"allSpaces": @((window.collectionBehavior & NSWindowCollectionBehaviorCanJoinAllSpaces) != 0),
            @"fullScreenAuxiliary": @((window.collectionBehavior & NSWindowCollectionBehaviorFullScreenAuxiliary) != 0),
            @"firstResponder": NSStringFromClass(window.firstResponder.class),
            @"windowNumber": @(window.windowNumber),
            @"opaque": @(window.isOpaque),
            @"backgroundAlpha": @(window.backgroundColor.alphaComponent),
            @"mouseEvents": reviewMouseEvents ?: @[],
            @"keyWindow": @(window.isKeyWindow),
            @"visible": @(window.isVisible),
            @"minimized": @(window.isMiniaturized),
            @"appActive": @(NSApp.isActive),
            @"appHidden": @(NSApp.isHidden)
        };
        NSData *bytes = [NSJSONSerialization dataWithJSONObject:data options:0 error:nil];
        result = message([[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding]);
    });
    return result;
}
@interface BShotReviewView : NSView
@property BOOL scrollPattern;
@property NSInteger offset;
@end
@implementation BShotReviewView
- (BOOL)isFlipped { return YES; }
- (void)drawRect:(NSRect)dirty {
    if (self.scrollPattern) {
        for (int row=0;row<220;row++) {
            int y=row+(int)self.offset;
            for (int x=0;x<360;x+=6) {
                uint32_t value=(uint32_t)(y*971+x*139+31);value^=value<<13;value^=value>>17;value^=value<<5;
                [[NSColor colorWithSRGBRed:(value&255)/255. green:((value>>8)&255)/255. blue:((value>>16)&255)/255. alpha:1]setFill];NSRectFill(NSMakeRect(x,row,6,1));
            }
        }
        return;
    }
    [[NSColor colorWithSRGBRed:0.8 green:0.1 blue:0.2 alpha:1] setFill]; NSRectFill(NSMakeRect(0,0,360,110));
    [[NSColor colorWithSRGBRed:0.1 green:0.3 blue:0.8 alpha:1] setFill]; NSRectFill(NSMakeRect(0,110,360,110));
    [@"bShot macOS 123" drawAtPoint:NSMakePoint(20,55) withAttributes:@{NSFontAttributeName:[NSFont systemFontOfSize:30],NSForegroundColorAttributeName:NSColor.whiteColor}];
}
@end
static NSWindow *reviewWindow;
char *bshot_review_fixture(bool show) {
    __block char *result;
    on_main(^{
        if (!show) { [reviewWindow close]; reviewWindow = nil; result = strdup("null"); return; }
        CGFloat top = NSScreen.screens.firstObject.frame.size.height;
        reviewWindow = [[NSWindow alloc] initWithContentRect:NSMakeRect(100,top-420,360,220) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        reviewWindow.releasedWhenClosed = NO; reviewWindow.title = @"bShot review fixture";
        reviewWindow.contentView = [[BShotReviewView alloc] initWithFrame:NSMakeRect(0,0,360,220)];
        [reviewWindow orderFrontRegardless]; [reviewWindow display];
        double scale = desktop_scale();
        result = message([NSString stringWithFormat:@"{\"x\":%d,\"y\":%d,\"width\":%d,\"height\":%d}",(int)llround(100*scale),(int)llround(200*scale),(int)llround(360*scale),(int)llround(220*scale)]);
    });
    return result;
}
void bshot_review_scroll_fixture(int offset) {
    on_main(^{ BShotReviewView *view=(BShotReviewView *)reviewWindow.contentView;view.scrollPattern=offset>=0;view.offset=MAX(0,offset);[view setNeedsDisplay:YES];[reviewWindow display]; });
}
// Review-only access to a real sandboxed subframe. Product pages keep their
// normal origin, CSP and IPC permissions; no test bridge is exposed to JS.
@interface BShotReviewFrame : NSObject<WKScriptMessageHandler>
@property(nonatomic, strong) WKFrameInfo *frame;
@end
@implementation BShotReviewFrame
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    if (!message.frameInfo.mainFrame) self.frame = message.frameInfo;
}
@end
static NSMapTable<WKWebView *, BShotReviewFrame *> *reviewFrames;
void bshot_review_prepare_frame(void *pointer) {
    on_main(^{
        WKWebView *view = (__bridge WKWebView *)pointer;
        if (!reviewFrames) reviewFrames = [NSMapTable weakToStrongObjectsMapTable];
        if (![reviewFrames objectForKey:view]) {
            BShotReviewFrame *bridge = [BShotReviewFrame new];
            [reviewFrames setObject:bridge forKey:view];
            [view.configuration.userContentController addScriptMessageHandler:bridge name:@"bshotReviewFrame"];
            WKUserScript *script = [[WKUserScript alloc] initWithSource:@"window.webkit.messageHandlers.bshotReviewFrame.postMessage('ready')" injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:NO];
            [view.configuration.userContentController addUserScript:script];
        }
        [view evaluateJavaScript:@"const f=document.querySelector('iframe');if(f)f.src=f.src;" completionHandler:nil];
    });
}
void bshot_review_eval_frame(void *pointer, const char *source, void *context, void (*complete)(void *, const char *, const char *)) {
    NSString *script = [NSString stringWithUTF8String:source];
    on_main(^{
        WKWebView *view = (__bridge WKWebView *)pointer;
        WKFrameInfo *frame = [reviewFrames objectForKey:view].frame;
        if (!frame) { complete(context,NULL,"plugin frame not ready");return; }
        [view callAsyncJavaScript:script arguments:@{} inFrame:frame inContentWorld:WKContentWorld.pageWorld completionHandler:^(id result, NSError *error) {
            if(error) {complete(context,NULL,error.localizedDescription.UTF8String);return;}
            NSData *json=[NSJSONSerialization dataWithJSONObject:result ?: NSNull.null options:NSJSONWritingFragmentsAllowed error:&error];
            NSString *text=json?[[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]:nil;
            complete(context,text.UTF8String,error.localizedDescription.UTF8String);
        }];
    });
}
void bshot_review_snapshot(void *pointer, const char *target, void *context, void (*complete)(void *, const char *, const char *)) {
    NSString *path=[NSString stringWithUTF8String:target];
    on_main(^{
        WKWebView *view=(__bridge WKWebView *)pointer;
        [view takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image,NSError *error){
            if(error){complete(context,NULL,error.localizedDescription.UTF8String);return;}
            NSBitmapImageRep *bitmap=[NSBitmapImageRep imageRepWithData:image.TIFFRepresentation];
            NSData *png=[bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if(![png writeToFile:path atomically:YES]){complete(context,NULL,"Snapshot write failed");return;}
            complete(context,"true",NULL);
        }];
    });
}
char *bshot_review_text_fixture(const char *target) {
    __block char *error=NULL;
    on_main(^{
        NSBitmapImageRep *bitmap=[[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:1200 pixelsHigh:540 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap]];
        [NSColor.whiteColor setFill];NSRectFill(NSMakeRect(0,0,1200,540));
        NSArray *lines=@[@"한국어 문자 인식",@"영수증 금액 123",@"中文文字识别",@"Hello world",@"中文测试 한국어 테스트"];
        NSDictionary *attributes=@{NSFontAttributeName:[NSFont systemFontOfSize:40],NSForegroundColorAttributeName:NSColor.blackColor};
        for(NSUInteger i=0;i<lines.count;i++) [lines[i] drawAtPoint:NSMakePoint(20,460-i*100) withAttributes:attributes];
        [NSGraphicsContext restoreGraphicsState];
        NSData *png=[bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        if(![png writeToFile:[NSString stringWithUTF8String:target] atomically:YES])error=message(@"Cannot write review fixture");
    });
    return error;
}
void bshot_review_eval(void *pointer, const char *source, void *context, void (*complete)(void *, const char *, const char *)) {
    NSString *script = [NSString stringWithUTF8String:source];
    on_main(^{
        WKWebView *view = (__bridge WKWebView *)pointer;
        [view callAsyncJavaScript:script arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id result, NSError *error) {
            if (error) { complete(context,NULL,error.localizedDescription.UTF8String); return; }
            NSData *json = [NSJSONSerialization dataWithJSONObject:result ?: NSNull.null options:NSJSONWritingFragmentsAllowed error:&error];
            NSString *text = json ? [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] : nil;
            complete(context,text.UTF8String,error.localizedDescription.UTF8String);
        }];
    });
}
#endif

#import <objc/runtime.h>
static const void *scrollTimerKey=&scrollTimerKey;
// macOS has no SetWindowRgn equivalent. Switch mouse pass-through while the
// pointer is in the hole; a main-loop timer also works while the window is ignored.
void bshot_scroll_region(void *pointer, const int32_t *rect, const int32_t *panels, size_t count, bool enabled) {
    CGRect region=CGRectMake(rect[0],rect[1],rect[2],rect[3]);
    NSData *panelData=[NSData dataWithBytes:panels length:count*4*sizeof(int32_t)];
    on_main(^{
        NSWindow *window=(__bridge NSWindow *)pointer;
        NSTimer *old=objc_getAssociatedObject(window,scrollTimerKey);[old invalidate];
        objc_setAssociatedObject(window,scrollTimerKey,nil,OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        window.ignoresMouseEvents=NO;
        // Long capture needs a real transparent hole; restore the opaque frozen
        // selection background when stopping or rolling back a failed start.
        bshot_capture_background(pointer, !enabled);
        if(!enabled)return;
        double scale=desktop_scale();
        __weak NSWindow *weak=window;
        NSTimer *timer=[NSTimer timerWithTimeInterval:0.016 repeats:YES block:^(NSTimer *timer){
            NSWindow *current=weak;if(!current){[timer invalidate];return;}
            NSPoint point=[current.contentView convertPoint:current.mouseLocationOutsideOfEventStream fromView:nil];
            if(!current.contentView.isFlipped)point.y=current.contentView.bounds.size.height-point.y;
            point.x*=scale;point.y*=scale;
            BOOL hole=CGRectContainsPoint(region,point);
            const int32_t *items=panelData.bytes;
            for(size_t i=0;hole&&i<count;i++){const int32_t *r=items+i*4;if(point.x>=r[0]&&point.y>=r[1]&&point.x<r[0]+r[2]&&point.y<r[1]+r[3])hole=NO;}
            if(current.ignoresMouseEvents!=hole)current.ignoresMouseEvents=hole;
        }];
        objc_setAssociatedObject(window,scrollTimerKey,timer,OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        [NSRunLoop.mainRunLoop addTimer:timer forMode:NSRunLoopCommonModes];
    });
}
char *bshot_scroll(uint32_t target,const int32_t *region,int32_t delta,bool horizontal,bool *sent) {
    @autoreleasepool {
        *sent=false;
        if(!CGPreflightPostEventAccess())return message(@"自动滚动需要辅助功能权限，请在系统设置中允许 bShot，或手动滚动");
        CGEventRef current=CGEventCreate(NULL);if(!current)return message(@"无法读取鼠标位置");
        CGPoint point=CGEventGetLocation(current);CFRelease(current);double scale=desktop_scale();
        CGRect bounds=CGRectMake(region[0]/scale,region[1]/scale,region[2]/scale,region[3]/scale);
        if(!CGRectContainsPoint(bounds,point))return NULL;
        NSArray *windows=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly|kCGWindowListExcludeDesktopElements,kCGNullWindowID));
        BOOL found=NO;
        for(NSDictionary *window in windows){
            if([window[(id)kCGWindowOwnerPID] intValue]==getpid()||[window[(id)kCGWindowLayer] intValue]!=0)continue;
            CGRect r;if(!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(id)kCGWindowBounds],&r)||!CGRectContainsPoint(r,point))continue;
            found=[window[(id)kCGWindowNumber] unsignedIntValue]==target;break;
        }
        if(!found)return NULL;
        CGEventRef event=CGEventCreateScrollWheelEvent(NULL,kCGScrollEventUnitPixel,2,horizontal?0:-delta*80,horizontal?-delta*80:0);
        if(!event)return message(@"无法创建滚动事件");CGEventSetLocation(event,point);CGEventPost(kCGHIDEventTap,event);CFRelease(event);*sent=true;return NULL;
    }
}
char *bshot_controls(uint32_t target,int32_t x,int32_t y) {
    @autoreleasepool {
        NSMutableArray *rects=[NSMutableArray array];
        if(!AXIsProcessTrusted())return strdup("[]");
        NSArray *windows=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow,target));
        pid_t expected=0;for(NSDictionary *window in windows)if([window[(id)kCGWindowNumber] unsignedIntValue]==target)expected=[window[(id)kCGWindowOwnerPID] intValue];
        if(!expected)return strdup("[]");
        // A system-wide hit test finds our own opaque selection window. Query
        // the process that owned the target before showing the overlay.
        double scale=desktop_scale();AXUIElementRef app=AXUIElementCreateApplication(expected),element=NULL;
        if(!app)return strdup("[]");
        AXUIElementSetMessagingTimeout(app,0.15);
        AXError error=AXUIElementCopyElementAtPosition(app,x/scale,y/scale,&element);CFRelease(app);
        if(error||!element)return strdup("[]");
        for(int depth=0;element&&depth<12;depth++){
            AXUIElementSetMessagingTimeout(element,0.15);pid_t pid=0;AXUIElementGetPid(element,&pid);if(pid!=expected)break;
            CFTypeRef position=NULL,size=NULL;CGPoint point;CGSize dimensions;
            if(AXUIElementCopyAttributeValue(element,kAXPositionAttribute,&position)==kAXErrorSuccess&&AXUIElementCopyAttributeValue(element,kAXSizeAttribute,&size)==kAXErrorSuccess&&position&&size&&CFGetTypeID(position)==AXValueGetTypeID()&&CFGetTypeID(size)==AXValueGetTypeID()&&AXValueGetValue(position,kAXValueCGPointType,&point)&&AXValueGetValue(size,kAXValueCGSizeType,&dimensions)&&dimensions.width>0&&dimensions.height>0){
                [rects addObject:@[@(llround(point.x*scale)),@(llround(point.y*scale)),@(llround(dimensions.width*scale)),@(llround(dimensions.height*scale))]];
            }
            if(position)CFRelease(position);if(size)CFRelease(size);
            CFTypeRef parent=NULL;AXUIElementCopyAttributeValue(element,kAXParentAttribute,&parent);CFRelease(element);element=(AXUIElementRef)parent;
        }
        if(element)CFRelease(element);
        NSData *json=[NSJSONSerialization dataWithJSONObject:rects options:0 error:nil];return message([[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]);
    }
}

char *bshot_permissions(void) {
    @autoreleasepool {
        NSString *microphone = @"unknown";
        switch ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio]) {
            case AVAuthorizationStatusNotDetermined: microphone = @"notDetermined"; break;
            case AVAuthorizationStatusAuthorized: microphone = @"authorized"; break;
            case AVAuthorizationStatusDenied: microphone = @"denied"; break;
            case AVAuthorizationStatusRestricted: microphone = @"restricted"; break;
            default: break;
        }
        NSDictionary *values=@{@"screen":@(CGPreflightScreenCaptureAccess()),@"accessibility":@((bool)AXIsProcessTrusted()),@"inputMonitoring":@(CGPreflightListenEventAccess()),@"microphone":microphone};
        NSData *json=[NSJSONSerialization dataWithJSONObject:values options:0 error:nil];return message([[NSString alloc]initWithData:json encoding:NSUTF8StringEncoding]);
    }
}
void bshot_permission_settings(int kind) {
    on_main(^{
        NSString *pane=kind==0?@"Privacy_ScreenCapture":kind==1?@"Privacy_Accessibility":kind==2?@"Privacy_Microphone":@"Privacy_ListenEvent";
        [NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:[@"x-apple.systempreferences:com.apple.preference.security?" stringByAppendingString:pane]]];
    });
}
void bshot_capture_bounds(void *pointer,int32_t x,int32_t y,uint32_t width,uint32_t height,int32_t margin) {
    on_main(^{
        NSWindow *window=(__bridge NSWindow *)pointer;double scale=desktop_scale();
        CGFloat top=NSScreen.screens.firstObject.frame.size.height;
        CGRect frame=bshot_bottom_origin(CGRectMake(x/scale,y/scale,width/scale,height/scale),top);
        NSScreen *screen=NSScreen.screens.firstObject;CGFloat area=0;
        for(NSScreen *candidate in NSScreen.screens){CGRect overlap=CGRectIntersection(frame,candidate.frame);CGFloat size=CGRectIsNull(overlap)?0:overlap.size.width*overlap.size.height;if(size>area){area=size;screen=candidate;}}
        CGFloat border=margin/screen.backingScaleFactor;
        frame=CGRectInset(frame,-border,-border);[window setFrame:frame display:YES];
    });
}
bool bshot_key_held(uint32_t vk,uint8_t modifiers) {
    CGEventFlags flags=CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState);
    uint8_t held=((flags&kCGEventFlagMaskControl)?1:0)|((flags&kCGEventFlagMaskAlternate)?2:0)|((flags&kCGEventFlagMaskShift)?4:0)|((flags&kCGEventFlagMaskCommand)?8:0);
    if(held!=modifiers)return false;if(vk==0)return true;
    static const int letters[26]={0,11,8,2,14,3,5,4,34,38,40,37,46,45,31,35,12,15,1,17,32,9,13,7,16,6};
    static const int digits[10]={29,18,19,20,21,23,22,26,28,25};
    static const int functions[20]={122,120,99,118,96,97,98,100,101,109,103,111,105,107,113,106,64,79,80,90};
    int code=-1;
    if(vk>=0x41&&vk<=0x5a)code=letters[vk-0x41];else if(vk>=0x30&&vk<=0x39)code=digits[vk-0x30];else if(vk>=0x70&&vk<=0x83)code=functions[vk-0x70];
    else switch(vk){case 0x08:code=51;break;case 0x09:code=48;break;case 0x0d:code=36;break;case 0x1b:code=53;break;case 0x20:code=49;break;case 0x25:code=123;break;case 0x26:code=126;break;case 0x27:code=124;break;case 0x28:code=125;break;case 0x2e:code=117;break;case 0xbd:code=27;break;case 0xbb:code=24;break;case 0xc0:code=50;break;}
    return code>=0&&CGEventSourceKeyState(kCGEventSourceStateCombinedSessionState,(CGKeyCode)code);
}
