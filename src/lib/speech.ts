/**
 * 语音输入的壳：把「系统语音识别」这三个动作（请求权限、开始听、停止听）
 * 收成一个可替换的 backend。
 *
 * 为什么要这层壳，而不是界面直接 import 插件：
 * 1. 插件只能在原生环境跑。jsdom 里没有 SFSpeechRecognizer，直接调会在
 *    测试里抛一屏红字，而界面真正要验证的是「说了话之后文字会进输入框」。
 * 2. 系统识别是**持续的**：partialResults 每次给的是「这句话到目前为止」的
 *    全文，不是增量。如果界面无脑拼上去，输入框会变成
 *    「我我最近我最近三我最近三个月」。谁拼、怎么拼必须只在一处实现。
 * 3. 语音识别可能把音频交给系统/云端处理，这件事要在同意页说清楚，
 *    业务代码只负责拿文字。
 */
import { Capacitor } from '@capacitor/core';

/** 界面是中文的，识别语言跟着走。以后要做多语言再从这里开口 */
export const SPEECH_LANGUAGE = 'zh-CN';

export type SpeechPermission = 'granted' | 'denied' | 'prompt' | string;

export interface SpeechBackend {
  available(): Promise<{ available: boolean }>;
  checkPermissions(): Promise<{ speechRecognition: SpeechPermission }>;
  requestPermissions(): Promise<{ speechRecognition: SpeechPermission }>;
  start(options: {
    language: string;
    maxResults: number;
    partialResults: boolean;
  }): Promise<void>;
  stop(): Promise<void>;
  onPartial(listener: (matches: string[]) => void): void;
  onState(listener: (status: string) => void): void;
  removeListeners(): Promise<void>;
}

/**
 * 测试用的注入点。设为 null 就回到「原生才有」。
 * 不导出 getter：界面只该问 isSpeechSupported()，不该知道背后是插件还是桩。
 */
let injected: SpeechBackend | null = null;

export function setSpeechBackend(backend: SpeechBackend | null): void {
  injected = backend;
}

/** 原生壳里有系统语音识别；浏览器/Node 里没有（也拿不到麦克风权限） */
export function isSpeechSupported(): boolean {
  return injected !== null || Capacitor.isNativePlatform();
}

/**
 * 取得当前可用的 backend。原生插件是懒加载的：Web 构建里永远走不到这里，
 * 也就不必把插件代码塞进首屏包。
 */
export async function getSpeechBackend(): Promise<SpeechBackend | null> {
  if (injected !== null) return injected;
  if (!Capacitor.isNativePlatform()) return null;

  const { SpeechRecognition } = await import('@capacitor-community/speech-recognition');
  return {
    available: () => SpeechRecognition.available(),
    checkPermissions: () => SpeechRecognition.checkPermissions(),
    requestPermissions: () => SpeechRecognition.requestPermissions(),
    start: async (options) => {
      await SpeechRecognition.start({
        language: options.language,
        maxResults: options.maxResults,
        partialResults: options.partialResults,
        popup: false,
      });
    },
    stop: () => SpeechRecognition.stop(),
    onPartial: (listener) => {
      void SpeechRecognition.addListener('partialResults', (data) => {
        listener(data.matches ?? []);
      });
    },
    onState: (listener) => {
      void SpeechRecognition.addListener('listeningState', (data) => {
        listener(data.status);
      });
    },
    removeListeners: () => SpeechRecognition.removeAllListeners(),
  };
}

/**
 * 把「已经打好的字」和「这次说出来的话」接起来。
 *
 * partialResults 每次给的是整句话的当前全文，所以 spoken 要**替换**上一次的
 * 识别结果，而不是追加 —— 调用方只需要把上一次的 base 原样传进来。
 *
 * 中文之间不插空格（「帮我看下」+「体重趋势」），中英文交界和英文之间插一个，
 * 否则英文单词会粘成一串。
 */
const CJK = /[，。！？、；：㐀-鿿豈-﫿]/;

export function composeSpeechText(base: string, spoken: string): string {
  const left = base.replace(/\s+$/, '');
  const right = spoken.trim();
  if (right === '') return base;
  if (left === '') return right;
  const last = left.slice(-1);
  const first = right[0] ?? '';
  if (CJK.test(last) && CJK.test(first)) return `${left}${right}`;
  return `${left} ${right}`;
}

/**
 * 把插件/系统抛出来的各种英文原话翻成用户能照着做的一句话。
 * 认不出来的就把原文附上 —— 总比一句「出错了」更容易排查。
 */
export function speechErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();
  if (lower.includes('denied') || lower.includes('permission')) {
    return '没有语音识别或麦克风的权限。去「设置 › 隐私与安全性」里打开后重试。';
  }
  if (lower.includes('not available') || lower.includes('unavailable')) {
    return '这台设备暂时用不了语音识别，改用键盘输入吧。';
  }
  if (lower.includes('no speech') || lower.includes('no match') || lower.includes('no result')) {
    return '没听清，再说一次试试。';
  }
  if (lower.includes('network') || lower.includes('internet') || lower.includes('offline')) {
    return '语音识别需要网络，检查一下连接再试。';
  }
  if (lower.includes('in use') || lower.includes('busy')) {
    return '麦克风正被别的应用占用，先关掉它再试。';
  }
  return raw === '' ? '语音识别失败了，改用键盘输入吧。' : `语音识别失败了：${raw}`;
}
