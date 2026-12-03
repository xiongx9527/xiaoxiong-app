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
  NSLog(@"[AecMic] START begin");
  if (self.running) { NSLog(@"[AecMic] already running, skip"); resolve(nil); return; }
  AVAudioSession *session = [AVAudioSession sharedInstance];
  NSError *error = nil;
  // 恢复 HEAD 基线的 VoiceChat mode（声音正常版本的配置）。
  // 播放音量由 sootheSounds 的 Playback category 保证，AEC 由本模块的 voice processing 独立提供。
  [session setCategory:AVAudioSessionCategoryPlayAndRecord
                  mode:AVAudioSessionModeVoiceChat
               options:AVAudioSessionCategoryOptionAllowBluetooth | AVAudioSessionCategoryOptionDefaultToSpeaker
                 error:&error];
  NSLog(@"[AecMic] setCategory err=%@ category=%@ mode=%@", error.localizedDescription, session.category, session.mode);
  if (error) { reject(@"AEC_CATEGORY_ERROR", error.localizedDescription, error); return; }
  [session setActive:YES error:&error];
  NSLog(@"[AecMic] setActive err=%@", error.localizedDescription);
  if (error) { reject(@"AEC_ACTIVE_ERROR", error.localizedDescription, error); return; }

  AVAudioEngine *engine = [[AVAudioEngine alloc] init];
  AVAudioInputNode *inputNode = engine.inputNode;
  // 必须先开 voiceProcessing，再读输入格式：开启后硬件格式可能变化（44100/48000）。
  if (@available(iOS 13.0, *)) {
    [inputNode setVoiceProcessingEnabled:YES error:&error];
    NSLog(@"[AecMic] voiceProcessing err=%@ enabled=%d", error.localizedDescription, inputNode.isVoiceProcessingEnabled);
    if (error) { NSLog(@"[AecMic] voice processing failed: %@", error.localizedDescription); }
  }
  // 关键修复：installTap 的 format 必须与输入节点实际格式一致，否则 tap 回调永不触发。
  AVAudioFormat *inputFormat = [inputNode inputFormatForBus:0];
  NSLog(@"[AecMic] inputNode format(after VP)=%@", inputFormat);
  // KWS/VAD 要 16kHz mono；用 AVAudioConverter 从硬件采样率降下来。
  AVAudioFormat *targetFormat = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatFloat32
                                                                sampleRate:16000
                                                                  channels:1
                                                               interleaved:NO];
  AVAudioConverter *converter = [[AVAudioConverter alloc] initFromFormat:inputFormat toFormat:targetFormat];
  NSLog(@"[AecMic] converter=%@ in=%.0fHz out=%.0fHz", converter ? @"OK" : @"NIL",
        inputFormat.sampleRate, targetFormat.sampleRate);
  NSInteger frameSize = bufferSize.intValue > 0 ? bufferSize.intValue : 1600;
  // tap bufferSize 用硬件采样率的 100ms（44100Hz→4410），保证每次回调时长稳定
  AVAudioFrameCount tapFrames = (AVAudioFrameCount)(inputFormat.sampleRate / 10);
  __weak typeof(self) weakSelf = self;
  __block NSInteger tapCount = 0;
  __block float tapSumSq = 0;
  [inputNode installTapOnBus:0 bufferSize:tapFrames format:inputFormat
                       block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
    // 转成 16kHz mono 再发；AVFoundation 转换失败时跳过这一帧，不喂错采样率给 KWS。
    AVAudioFrameCount outCap = (AVAudioFrameCount)(buffer.frameLength * 16000.0 / inputFormat.sampleRate) + 8;
    AVAudioPCMBuffer *outBuf = [[AVAudioPCMBuffer alloc] initWithPCMFormat:targetFormat frameCapacity:outCap];
    __block BOOL fed = NO;
    NSError *convErr = nil;
    AVAudioConverterInputBlock inputBlock = ^AVAudioBuffer *(AVAudioPacketCount inNumberOfPackets, AVAudioConverterInputStatus *outStatus) {
      if (fed) { *outStatus = AVAudioConverterInputStatus_NoDataNow; return nil; }
      fed = YES;
      *outStatus = AVAudioConverterInputStatus_HaveData;
      return buffer;
    };
    BOOL ok = [converter convertToBuffer:outBuf error:&convErr withInputFromBlock:inputBlock];
    // AVAudioConverter 常在 inputBlock 返回 NoDataNow 时返回 NO，但已写入有效数据；
    // 只要 frameLength>0 就要用，不能因返回 NO 丢帧（否则 KWS 永远收不到音频）。
    if (outBuf.frameLength == 0) {
      NSLog(@"[AecMic] convert empty err=%@ ok=%d", convErr.localizedDescription, ok);
      return;
    }
    float *channel = outBuf.floatChannelData[0];
    NSInteger count = outBuf.frameLength;
    int16_t *pcm = (int16_t *)malloc(count * sizeof(int16_t));
    for (NSInteger i = 0; i < count; i++) {
      float v = channel[i];
      if (v > 1) v = 1; if (v < -1) v = -1;
      tapSumSq += v * v;
      pcm[i] = (int16_t)(v * 32767);
    }
    tapCount++;
    if (tapCount == 1 || tapCount % 50 == 0) {
      float rms = sqrtf(tapSumSq / (float)(count * (tapCount == 1 ? 1 : 50)));
      NSLog(@"[AecMic] TAP frames=%ld outLen=%ld rms=%.5f", (long)tapCount, (long)count, rms);
      tapSumSq = 0;
    }
    NSData *data = [NSData dataWithBytes:pcm length:count * sizeof(int16_t)];
    free(pcm);
    NSString *b64 = [data base64EncodedStringWithOptions:0];
    [weakSelf sendEventWithName:@"onPcm" body:@{@"pcm": b64}];
  }];

  [engine prepare];
  [engine startAndReturnError:&error];
  NSLog(@"[AecMic] engine start err=%@ running=%d", error.localizedDescription, engine.isRunning);
  if (error) { reject(@"AEC_START_ERROR", error.localizedDescription, error); return; }
  self.engine = engine;
  self.running = YES;
  NSLog(@"[AecMic] START OK");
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
