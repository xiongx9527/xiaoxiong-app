#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

/**
 * AecMic：AVAudioEngine + voice processing（系统级 AEC）采集麦克风 PCM。
 * 纯 Objective-C 实现，避免 Swift/React clang module 兼容问题。
 */
@interface AecMic : RCTEventEmitter <RCTBridgeModule>
@property (nonatomic, strong) AVAudioEngine *engine;
@property (nonatomic, assign) BOOL running;
@end

@implementation AecMic

RCT_EXPORT_MODULE()

+ (BOOL)requiresMainQueueSetup { return NO; }

- (NSArray<NSString *> *)supportedEvents { return @[@"onPcm", @"onError"]; }

RCT_EXPORT_METHOD(isAvailable:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  resolve(@YES);
}

RCT_EXPORT_METHOD(isRunning:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  resolve(@(self.running));
}

RCT_EXPORT_METHOD(start:(nonnull NSNumber *)bufferSize resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (self.running) { resolve(nil); return; }
  AVAudioSession *session = [AVAudioSession sharedInstance];
  NSError *error = nil;
  // 真正的系统 AEC：voiceChat mode + defaultToSpeaker
  [session setCategory:AVAudioSessionCategoryPlayAndRecord
                  mode:AVAudioSessionModeVoiceChat
               options:AVAudioSessionCategoryOptionAllowBluetooth | AVAudioSessionCategoryOptionDefaultToSpeaker
                 error:&error];
  if (error) { reject(@"AEC_CATEGORY_ERROR", error.localizedDescription, error); return; }
  [session setActive:YES error:&error];
  if (error) { reject(@"AEC_ACTIVE_ERROR", error.localizedDescription, error); return; }

  AVAudioEngine *engine = [[AVAudioEngine alloc] init];
  AVAudioInputNode *inputNode = engine.inputNode;
  if (@available(iOS 13.0, *)) {
    [inputNode setVoiceProcessingEnabled:YES error:&error];
    if (error) { NSLog(@"[AecMic] voice processing failed: %@", error.localizedDescription); }
  }

  AVAudioFormat *targetFormat = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatFloat32
                                                                sampleRate:16000
                                                                  channels:1
                                                               interleaved:NO];
  NSInteger frameSize = bufferSize.intValue > 0 ? bufferSize.intValue : 1600;
  __weak typeof(self) weakSelf = self;
  [inputNode installTapOnBus:0 bufferSize:(AVAudioFrameCount)frameSize format:targetFormat
                       block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
    float *channel = buffer.floatChannelData[0];
    NSInteger count = buffer.frameLength;
    int16_t *pcm = (int16_t *)malloc(count * sizeof(int16_t));
    for (NSInteger i = 0; i < count; i++) {
      float v = channel[i];
      if (v > 1) v = 1; if (v < -1) v = -1;
      pcm[i] = (int16_t)(v * 32767);
    }
    NSData *data = [NSData dataWithBytes:pcm length:count * sizeof(int16_t)];
    free(pcm);
    NSString *b64 = [data base64EncodedStringWithOptions:0];
    [weakSelf sendEventWithName:@"onPcm" body:@{@"pcm": b64}];
  }];

  [engine prepare];
  [engine startAndReturnError:&error];
  if (error) { reject(@"AEC_START_ERROR", error.localizedDescription, error); return; }
  self.engine = engine;
  self.running = YES;
  resolve(nil);
}

RCT_EXPORT_METHOD(stop:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (!self.running) { resolve(nil); return; }
  [self.engine.inputNode removeTapOnBus:0];
  [self.engine stop];
  self.engine = nil;
  self.running = NO;
  [[AVAudioSession sharedInstance] setActive:NO error:nil];
  resolve(nil);
}

@end
