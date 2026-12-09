#import <AppKit/AppKit.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <AVFoundation/AVFoundation.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CoreAudio/CoreAudio.h>
#include <unistd.h>
extern double bshot_desktop_scale(void);
extern bool bshot_screen_permission(bool);
static char *failure(NSString *text) { return strdup(text.UTF8String ?: "macOS recording failed"); }
static NSArray<NSNumber *> *input_devices(void) {
    AudioObjectPropertyAddress address = {kAudioHardwarePropertyDevices,kAudioObjectPropertyScopeGlobal,kAudioObjectPropertyElementMain};
    UInt32 size=0;
    if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject,&address,0,NULL,&size)) return @[];
    NSMutableData *data=[NSMutableData dataWithLength:size];
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject,&address,0,NULL,&size,data.mutableBytes)) return @[];
    NSMutableArray *result=[NSMutableArray array];
    AudioDeviceID *ids=data.mutableBytes;
    for (UInt32 i=0;i<size/sizeof(AudioDeviceID);i++) {
        AudioObjectPropertyAddress streams={kAudioDevicePropertyStreams,kAudioDevicePropertyScopeInput,kAudioObjectPropertyElementMain};
        UInt32 count=0;
        if (!AudioObjectGetPropertyDataSize(ids[i],&streams,0,NULL,&count) && count) [result addObject:@(ids[i])];
    }
    return result;
}
static NSString *device_string(AudioDeviceID device,AudioObjectPropertySelector selector) {
    AudioObjectPropertyAddress address={selector,kAudioObjectPropertyScopeGlobal,kAudioObjectPropertyElementMain};
    CFStringRef value=NULL;UInt32 size=sizeof(value);
    if (AudioObjectGetPropertyData(device,&address,0,NULL,&size,&value)) return @"";
    return CFBridgingRelease(value) ?: @"";
}
char *bshot_audio_devices(void) {
    @autoreleasepool {
        NSMutableArray *values=[NSMutableArray array];
        for (NSNumber *device in input_devices()) [values addObject:@{@"id":device_string(device.unsignedIntValue,kAudioDevicePropertyDeviceUID),@"name":device_string(device.unsignedIntValue,kAudioObjectPropertyName)}];
        NSData *json=[NSJSONSerialization dataWithJSONObject:values options:0 error:nil];
        return failure([[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]);
    }
}
@interface BShotStream : NSObject<SCStreamOutput,SCStreamDelegate>
@property NSLock *lock;
@property NSMutableArray<SCStream *> *streams;
@property NSMutableArray<NSValue *> *rectangles;
@property NSMutableDictionary<NSNumber *,id> *frames;
@property NSMutableArray<NSDictionary *> *audio;
@property dispatch_queue_t queue;
@property NSString *error;
@property BOOL stopped;
@property uint32_t width;
@property uint32_t height;
@property AVAudioEngine *microphone;
@property AVAudioConverter *converter;
@property AVAudioFormat *audioFormat;
@property id deviceObserver;
@property id inputMonitor;
@property NSMutableArray<NSDictionary *> *events;
- (void)appendAudio:(NSData *)bytes time:(double)time source:(int)source;
- (void)stop;
@end
@implementation BShotStream
- (instancetype)init {
    self=[super init];
    if (self) { _lock=[NSLock new];_streams=[NSMutableArray array];_rectangles=[NSMutableArray array];_frames=[NSMutableDictionary dictionary];_audio=[NSMutableArray array];_events=[NSMutableArray array];_queue=dispatch_queue_create("dev.baofm.bshot.capture",DISPATCH_QUEUE_SERIAL); }
    return self;
}
- (void)appendAudio:(NSData *)bytes time:(double)time source:(int)source {
    [self.lock lock];
    if (!self.stopped) {
        if (self.audio.count>=400) self.error=@"声音缓存处理不及时，已停止并保留录制内容";
        else if (bytes.length) [self.audio addObject:@{@"bytes":bytes,@"time":@(time),@"source":@(source)}];
    }
    [self.lock unlock];
}
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    [self.lock lock]; if (!self.stopped) self.error=error.localizedDescription; [self.lock unlock];
}
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample ofType:(SCStreamOutputType)type {
    @autoreleasepool {
        if (!CMSampleBufferIsValid(sample)) return;
        if (type==SCStreamOutputTypeScreen) {
            CVPixelBufferRef buffer=CMSampleBufferGetImageBuffer(sample);
            if (!buffer) return;
            [self.lock lock];
            NSUInteger index=[self.streams indexOfObjectIdenticalTo:stream];
            if (!self.stopped && index!=NSNotFound) self.frames[@(index)]=(__bridge id)buffer;
            [self.lock unlock];
        } else if (type==SCStreamOutputTypeAudio) {
            const AudioStreamBasicDescription *format=CMAudioFormatDescriptionGetStreamBasicDescription(CMSampleBufferGetFormatDescription(sample));
            if (!format || format->mBitsPerChannel!=32 || !(format->mFormatFlags&kAudioFormatFlagIsFloat) || format->mSampleRate!=48000 || format->mChannelsPerFrame!=2) {
                [self.lock lock];self.error=@"系统声音返回了不支持的采样格式";[self.lock unlock];return;
            }
            struct { AudioBufferList list; AudioBuffer extra; } storage;
            CMBlockBufferRef block=NULL;
            OSStatus status=CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(sample,NULL,&storage.list,sizeof(storage),NULL,NULL,kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,&block);
            if (status) return;
            size_t count=(size_t)CMSampleBufferGetNumSamples(sample);
            NSMutableData *bytes=[NSMutableData dataWithLength:count*2*sizeof(float)];float *out=bytes.mutableBytes;
            AudioBufferList *buffers=&storage.list;
            if (buffers->mNumberBuffers==1 && buffers->mBuffers[0].mDataByteSize>=bytes.length) memcpy(out,buffers->mBuffers[0].mData,bytes.length);
            else if (buffers->mNumberBuffers==2 && buffers->mBuffers[0].mDataByteSize>=count*4 && buffers->mBuffers[1].mDataByteSize>=count*4) {
                const float *left=buffers->mBuffers[0].mData,*right=buffers->mBuffers[1].mData;
                for (size_t i=0;i<count;i++) {out[i*2]=left[i];out[i*2+1]=right[i];}
            } else { if (block) CFRelease(block);return; }
            if (block) CFRelease(block);
            [self appendAudio:bytes time:CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample)) source:0];
        }
    }
}
- (void)stop {
    [self.lock lock];self.stopped=YES;[self.lock unlock];
    if (self.inputMonitor) { id monitor=self.inputMonitor;dispatch_sync(dispatch_get_main_queue(),^{[NSEvent removeMonitor:monitor];});self.inputMonitor=nil; }
    if (self.deviceObserver) { [NSNotificationCenter.defaultCenter removeObserver:self.deviceObserver];self.deviceObserver=nil; }
    if (self.microphone) { [self.microphone.inputNode removeTapOnBus:0];[self.microphone stop];self.microphone=nil; }
    for (SCStream *stream in self.streams) {
        dispatch_semaphore_t done=dispatch_semaphore_create(0);
        [stream stopCaptureWithCompletionHandler:^(NSError *error){dispatch_semaphore_signal(done);}];
        dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,3*NSEC_PER_SEC));
        [stream removeStreamOutput:self type:SCStreamOutputTypeScreen error:nil];
        [stream removeStreamOutput:self type:SCStreamOutputTypeAudio error:nil];
    }
    dispatch_sync(self.queue,^{});
    [self.lock lock];[self.frames removeAllObjects];[self.streams removeAllObjects];[self.audio removeAllObjects];[self.lock unlock];
}
@end

char *bshot_stream_start(int32_t x,int32_t y,uint32_t width,uint32_t height,uint32_t fps,bool systemAudio,bool microphone,bool recordKeys,const char *device,void **output,double *reference) {
    @autoreleasepool {
        if (!bshot_screen_permission(true)) return failure(@"请先在系统设置中允许 bShot 录制屏幕与系统音频");
        if (recordKeys && !CGPreflightListenEventAccess()) return failure(@"记录按键需要输入监控权限，请在系统设置中允许 bShot 后重试，或关闭记录按键");
        if (microphone) {
            AVAuthorizationStatus status=[AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
            if (status==AVAuthorizationStatusNotDetermined) {
                dispatch_semaphore_t done=dispatch_semaphore_create(0);
                [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted){dispatch_semaphore_signal(done);}];
                dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,30*NSEC_PER_SEC));
                status=[AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
            }
            if (status!=AVAuthorizationStatusAuthorized) return failure(@"请在系统设置 → 隐私与安全性 → 麦克风中允许 bShot");
        }
        __block SCShareableContent *content=nil;__block NSError *error=nil;
        dispatch_semaphore_t done=dispatch_semaphore_create(0);
        [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES completionHandler:^(SCShareableContent *value,NSError *e){content=value;error=e;dispatch_semaphore_signal(done);}];
        if (dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,10*NSEC_PER_SEC))) return failure(@"读取录屏目标超时");
        if (!content) return failure(error.localizedDescription);
        BShotStream *state=[BShotStream new];state.width=width;state.height=height;
        double scale=bshot_desktop_scale();CGRect region=CGRectMake(x/scale,y/scale,width/scale,height/scale);
        NSMutableArray *excluded=[NSMutableArray array];
        for (SCWindow *window in content.windows) if (window.owningApplication.processID==getpid() && ([window.title containsString:@"屏幕选择"]||[window.title containsString:@"录屏"]||[window.title containsString:@"录制"])) [excluded addObject:window];
        for (SCDisplay *display in content.displays) {
            CGRect frame=CGDisplayBounds(display.displayID),intersection=CGRectIntersection(region,frame);
            if (CGRectIsNull(intersection)||CGRectIsEmpty(intersection)) continue;
            SCContentFilter *filter=[[SCContentFilter alloc] initWithDisplay:display excludingWindows:excluded];
            SCStreamConfiguration *config=[SCStreamConfiguration new];
            config.width=MAX(1,llround(intersection.size.width*scale));config.height=MAX(1,llround(intersection.size.height*scale));
            config.sourceRect=CGRectOffset(intersection,-frame.origin.x,-frame.origin.y);config.scalesToFit=YES;
            config.minimumFrameInterval=CMTimeMake(1,fps);config.queueDepth=3;config.showsCursor=NO;
            config.pixelFormat=kCVPixelFormatType_32BGRA;config.colorSpaceName=kCGColorSpaceSRGB;
            config.capturesAudio=systemAudio && state.streams.count==0;config.sampleRate=48000;config.channelCount=2;
            SCStream *stream=[[SCStream alloc] initWithFilter:filter configuration:config delegate:state];
            if (![stream addStreamOutput:state type:SCStreamOutputTypeScreen sampleHandlerQueue:state.queue error:&error] || (config.capturesAudio && ![stream addStreamOutput:state type:SCStreamOutputTypeAudio sampleHandlerQueue:state.queue error:&error])) { [state stop];return failure(error.localizedDescription); }
            [state.streams addObject:stream];[state.rectangles addObject:[NSValue valueWithRect:NSMakeRect(llround((intersection.origin.x-region.origin.x)*scale),llround((intersection.origin.y-region.origin.y)*scale),config.width,config.height)]];
        }
        if (!state.streams.count) return failure(@"录屏区域不在可用显示器内");
        *reference=CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock()));
        for (SCStream *stream in state.streams) {
            dispatch_semaphore_t started=dispatch_semaphore_create(0);__block NSError *startError=nil;
            [stream startCaptureWithCompletionHandler:^(NSError *e){startError=e;dispatch_semaphore_signal(started);}];
            if (dispatch_semaphore_wait(started,dispatch_time(DISPATCH_TIME_NOW,10*NSEC_PER_SEC))||startError) { [state stop];return failure(startError.localizedDescription ?: @"启动录屏超时"); }
        }
        if (microphone) {
            state.microphone=[AVAudioEngine new];
            NSString *uid=[NSString stringWithUTF8String:device];
            if (uid.length) {
                AudioDeviceID selected=kAudioObjectUnknown;
                for (NSNumber *item in input_devices()) if ([device_string(item.unsignedIntValue,kAudioDevicePropertyDeviceUID) isEqualToString:uid]) {selected=item.unsignedIntValue;break;}
                if (selected==kAudioObjectUnknown || AudioUnitSetProperty(state.microphone.inputNode.audioUnit,kAudioOutputUnitProperty_CurrentDevice,kAudioUnitScope_Global,0,&selected,sizeof(selected))) { [state stop];return failure(@"所选麦克风不可用，请重新选择"); }
            }
            AVAudioFormat *input=[state.microphone.inputNode outputFormatForBus:0];
            if (!input.channelCount || input.sampleRate<=0) { [state stop];return failure(@"麦克风没有可用输入"); }
            state.audioFormat=[[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatFloat32 sampleRate:48000 channels:2 interleaved:NO];
            state.converter=[[AVAudioConverter alloc] initFromFormat:input toFormat:state.audioFormat];
            if (!state.converter) { [state stop];return failure(@"无法转换麦克风采样格式"); }
            __weak BShotStream *weakState=state;
            [state.microphone.inputNode installTapOnBus:0 bufferSize:1024 format:input block:^(AVAudioPCMBuffer *buffer,AVAudioTime *time) {
                BShotStream *strong=weakState;if (!strong) return;
                AVAudioFrameCount capacity=(AVAudioFrameCount)ceil(buffer.frameLength*48000/input.sampleRate)+64;
                AVAudioPCMBuffer *converted=[[AVAudioPCMBuffer alloc] initWithPCMFormat:strong.audioFormat frameCapacity:capacity];
                __block BOOL supplied=NO;NSError *conversionError=nil;
                [strong.converter convertToBuffer:converted error:&conversionError withInputFromBlock:^AVAudioBuffer *(AVAudioPacketCount count,AVAudioConverterInputStatus *status){ if(supplied){*status=AVAudioConverterInputStatus_NoDataNow;return nil;}supplied=YES;*status=AVAudioConverterInputStatus_HaveData;return buffer;}];
                if (conversionError) { [strong.lock lock];strong.error=conversionError.localizedDescription;[strong.lock unlock];return; }
                NSMutableData *bytes=[NSMutableData dataWithLength:(size_t)converted.frameLength*8];float *out=bytes.mutableBytes;
                for (size_t i=0;i<converted.frameLength;i++){out[i*2]=converted.floatChannelData[0][i];out[i*2+1]=converted.floatChannelData[1][i];}
                double stamp=time.hostTimeValid ? [AVAudioTime secondsForHostTime:time.hostTime] : CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock()));
                [strong appendAudio:bytes time:stamp source:1];
            }];
            [state.microphone prepare];
            if (![state.microphone startAndReturnError:&error]) { [state stop];return failure(error.localizedDescription); }
            state.deviceObserver=[NSNotificationCenter.defaultCenter addObserverForName:AVAudioEngineConfigurationChangeNotification object:state.microphone queue:nil usingBlock:^(NSNotification *notification){
                BShotStream *strong=weakState;if(!strong)return;[strong.lock lock];if(!strong.stopped)strong.error=@"麦克风设备或采样格式发生变化，已停止并保留录制内容";[strong.lock unlock];
            }];

        }
        __weak BShotStream *weakInput=state;
        dispatch_sync(dispatch_get_main_queue(),^{
            NSEventMask mask=NSEventMaskLeftMouseDown|NSEventMaskRightMouseDown|NSEventMaskOtherMouseDown|(recordKeys?NSEventMaskKeyDown:0);
            state.inputMonitor=[NSEvent addGlobalMonitorForEventsMatchingMask:mask handler:^(NSEvent *event){
                BShotStream *strong=weakInput;if(!strong)return;
                NSMutableDictionary *value=[NSMutableDictionary dictionary];value[@"time"]=@(CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock())));
                if(event.type==NSEventTypeKeyDown){
                    NSDictionary *special=@{@36:@"Enter",@48:@"Tab",@49:@"Space",@51:@"Backspace",@53:@"Esc",@123:@"Left",@124:@"Right",@125:@"Down",@126:@"Up"};
                    NSString *key=special[@(event.keyCode)] ?: event.charactersIgnoringModifiers.uppercaseString;
                    if(!key.length)return;NSEventModifierFlags flags=event.modifierFlags;
                    NSMutableString *label=[NSMutableString string];
                    if(flags&NSEventModifierFlagControl)[label appendString:@"Ctrl+"];if(flags&NSEventModifierFlagOption)[label appendString:@"Option+"];if(flags&NSEventModifierFlagShift)[label appendString:@"Shift+"];if(flags&NSEventModifierFlagCommand)[label appendString:@"Cmd+"];[label appendString:key];
                    value[@"kind"]=@"key";value[@"label"]=label;value[@"plain"]=@(!(flags&(NSEventModifierFlagControl|NSEventModifierFlagOption|NSEventModifierFlagCommand))&&(!special[@(event.keyCode)]||event.keyCode==49));
                }else{
                    CGEventRef mouse=CGEventCreate(NULL);if(!mouse)return;CGPoint point=CGEventGetLocation(mouse);CFRelease(mouse);
                    int px=(int)llround(point.x*scale)-x,py=(int)llround(point.y*scale)-y;
                    if(px<0||py<0||px>=width||py>=height)return;
                    value[@"kind"]=@"click";value[@"x"]=@(px);value[@"y"]=@(py);value[@"button"]=@(event.type==NSEventTypeLeftMouseDown?1:event.type==NSEventTypeRightMouseDown?2:3);
                }
                [strong.lock lock];if(!strong.stopped&&strong.events.count<4096)[strong.events addObject:value];[strong.lock unlock];
            }];
        });
        *output=(__bridge_retained void *)state;
        return NULL;
    }
}
char *bshot_stream_frame(void *pointer,uint8_t *rgba,bool *ready) {
    @autoreleasepool {
        BShotStream *state=(__bridge BShotStream *)pointer;
        [state.lock lock];NSString *error=state.error;NSDictionary *frames=[state.frames copy];[state.lock unlock];
        if(error) return failure(error);
        *ready=frames.count==state.streams.count;if(!*ready)return NULL;
        memset(rgba,0,(size_t)state.width*state.height*4);
        for (NSUInteger index=0;index<state.streams.count;index++) {
            CVPixelBufferRef buffer=(__bridge CVPixelBufferRef)frames[@(index)];
            if(CVPixelBufferLockBaseAddress(buffer,kCVPixelBufferLock_ReadOnly))return failure(@"无法读取录屏像素");
            CGRect rect=state.rectangles[index].rectValue;
            size_t width=MIN(CVPixelBufferGetWidth(buffer),(size_t)rect.size.width),height=MIN(CVPixelBufferGetHeight(buffer),(size_t)rect.size.height),stride=CVPixelBufferGetBytesPerRow(buffer);
            const uint8_t *bytes=CVPixelBufferGetBaseAddress(buffer);
            if (!bytes) {CVPixelBufferUnlockBaseAddress(buffer,kCVPixelBufferLock_ReadOnly);return failure(@"录屏帧为空");}
            for(size_t row=0;row<height && row+(size_t)rect.origin.y<state.height;row++){
                uint8_t *dest=rgba+((row+(size_t)rect.origin.y)*state.width+(size_t)rect.origin.x)*4;
                const uint8_t *source=bytes+row*stride;
                for(size_t col=0;col<width && col+(size_t)rect.origin.x<state.width;col++){dest[col*4]=source[col*4+2];dest[col*4+1]=source[col*4+1];dest[col*4+2]=source[col*4];dest[col*4+3]=255;}
            }
            CVPixelBufferUnlockBaseAddress(buffer,kCVPixelBufferLock_ReadOnly);
        }
        return NULL;
    }
}
bool bshot_stream_audio(void *pointer,uint8_t **bytes,size_t *length,double *time,int *source) {
    @autoreleasepool {
        BShotStream *state=(__bridge BShotStream *)pointer;
        [state.lock lock];NSDictionary *packet=state.audio.firstObject;if(packet)[state.audio removeObjectAtIndex:0];[state.lock unlock];
        if(!packet)return false;
        NSData *data=packet[@"bytes"];*length=data.length;*bytes=malloc(data.length);
        if(!*bytes){*length=0;return false;}memcpy(*bytes,data.bytes,data.length);
        *time=[packet[@"time"] doubleValue];*source=[packet[@"source"] intValue];return true;
    }
}
void bshot_stream_stop(void *pointer) { @autoreleasepool { BShotStream *state=CFBridgingRelease(pointer);[state stop]; } }
double bshot_host_time(void) { return CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock())); }

char *bshot_stream_error(void *pointer) {
    @autoreleasepool { BShotStream *state=(__bridge BShotStream *)pointer;[state.lock lock];NSString *error=state.error;[state.lock unlock];return error?failure(error):NULL; }
}

char *bshot_stream_events(void *pointer) {
    @autoreleasepool { BShotStream *state=(__bridge BShotStream *)pointer;[state.lock lock];NSArray *events=[state.events copy];[state.events removeAllObjects];[state.lock unlock];NSData *json=[NSJSONSerialization dataWithJSONObject:events options:0 error:nil];return failure([[NSString alloc]initWithData:json encoding:NSUTF8StringEncoding]); }
}
