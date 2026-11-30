/**
 * 网关 TTS adapter：文本经 IPC 发给网关,网关调远程 TTS API,
 * 返回 URL / 文件路径（不回传音频二进制）,RN 用原生播放器播放。
 *
 * 性能优先：IPC 只传几十字节的路径/URL；音频走 HTTP/文件，不占 IPC 带宽。
 * 边生成边合成：网关按句回调时，每句都会触发一次 enqueue → 立即播放。
 */

import type { ITts } from '../types';
import { onNodeMessage, sendToNode, type NodeMessage } from '../../nodejs/runtime';

export interface PlayingRef {
  kind: 'url' | 'file' | 'base64';
  value: string;
}

let seq = 0;

/** 原生播放器接口（由 App 注入，如 react-native-track-player / expo-av） */
export interface IAudioPlayer {
  play(ref: PlayingRef): Promise<void>;
  stop(): Promise<void>;
}

export class GatewayTts implements ITts {
  private player: IAudioPlayer | null = null;
  private currentId: string | null = null;

  constructor(
    private readonly getPlayer: () => IAudioPlayer | null,
  ) {}

  setPlayer(p: IAudioPlayer): void { this.player = p; }

  /** 把一句文本送网关合成；拿到 URL/路径后交给原生播放器 */
  async enqueue(text: string): Promise<void> {
    const id = `tts-${++seq}`;
    this.currentId = id;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const off = onNodeMessage((msg: NodeMessage) => {
        const m = msg as { type?: string; id?: string; playing?: PlayingRef; error?: string };
        if (m.type !== 'api.tts.result' || m.id !== id) return;
        if (settled) return;
        settled = true;
        off();
        if (m.error) { reject(new Error(m.error)); return; }
        const player = this.getPlayer() ?? this.player;
        if (!player) { resolve(); return; } // 无播放器时静默，不阻塞对话
        void player.play(m.playing!).finally(() => {
          if (this.currentId === id) resolve();
        });
      });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true; off(); reject(new Error('TTS 合成超时'));
      }, 15000);
      // 简化：timer 未 clear 在成功后会空转一次（settled 守卫），可接受
      void timer;
      sendToNode({ type: 'api.tts', id, text } as NodeMessage);
    });
  }

  async stop(): Promise<void> {
    await (this.getPlayer() ?? this.player)?.stop();
    this.currentId = null;
  }

  get pauseMicWhileSpeaking(): boolean { return true; }
}
