/**
 * 语音输入的界面状态机：点一下开始，再点一下结束；识别中途落库的文字
 * 直接交给调用方去填输入框。
 *
 * 这个 hook 不碰路由器、不碰聊天，只回答三件事：现在能不能点、是不是正在听、
 * 上一次为什么失败。把「识别文本怎么和已有草稿拼接」交给 lib/speech 的纯函数，
 * 这样 jsdom 里也能把整条交互跑一遍。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SPEECH_LANGUAGE,
  composeSpeechText,
  getSpeechBackend,
  isSpeechSupported,
  speechErrorMessage,
  type SpeechBackend,
} from '../lib/speech';

interface Session {
  backend: SpeechBackend;
  /** 开始录音那一刻输入框里的文字。每次 partial 都替换掉上一次的识别结果 */
  base: string;
}

export interface SpeechInput {
  supported: boolean;
  listening: boolean;
  busy: boolean;
  error: string | null;
  toggle(baseText: string): void;
  stop(): void;
}

export function useSpeechInput(onText: (text: string) => void): SpeechInput {
  // 能力在挂载时确定一次就够。测试在挂载前注入 backend，所以这里读得到
  const [supported] = useState(isSpeechSupported);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const sessionRef = useRef<Session | null>(null);
  const startingRef = useRef(false);

  const stop = useCallback(() => {
    const session = sessionRef.current;
    sessionRef.current = null;
    setListening(false);
    if (session !== null) {
      void session.backend.stop().catch(() => {});
      void session.backend.removeListeners().catch(() => {});
    }
  }, []);

  const start = useCallback(async (baseText: string) => {
    if (startingRef.current || sessionRef.current !== null) return;
    startingRef.current = true;
    setBusy(true);
    setError(null);

    try {
      const backend = await getSpeechBackend();
      if (backend === null) {
        setError('这个环境没有语音识别，改用键盘输入吧。');
        return;
      }

      const availability = await backend.available().catch(() => ({ available: false }));
      if (!availability.available) {
        setError('这台设备暂时用不了语音识别，改用键盘输入吧。');
        return;
      }

      // 权限：系统可能已经给过，也可能这次才弹窗。只有 granted 才继续 ——
      // 在 denied 的情况下硬调 start() 只会拿到一句英文报错
      let permission = (await backend.checkPermissions()).speechRecognition;
      if (permission === 'prompt' || permission === 'prompt-with-rationale') {
        permission = (await backend.requestPermissions()).speechRecognition;
      }
      if (permission !== 'granted') {
        setError('没有语音识别或麦克风的权限。去「设置 › 隐私与安全性」里打开后重试。');
        return;
      }

      const session: Session = { backend, base: baseText };

      backend.onPartial((matches) => {
        if (sessionRef.current !== session) return;
        const spoken = matches[0] ?? '';
        if (spoken.trim() === '') return;
        // partialResults 给的是「这句话到目前为止」的全文，直接替换
        onTextRef.current(composeSpeechText(session.base, spoken));
      });

      backend.onState((status) => {
        if (sessionRef.current !== session) return;
        if (status === 'stopped') {
          // 系统自己结束了（说完了 / 超时 / 出错）。保持识别出来的文字，
          // 麦克风按钮回到可按状态，用户想补一句再点一次即可
          sessionRef.current = null;
          setListening(false);
          void backend.removeListeners().catch(() => {});
        }
      });

      sessionRef.current = session;
      await backend.start({
        language: SPEECH_LANGUAGE,
        maxResults: 1,
        partialResults: true,
      });
      // 启动途中用户可能已经又点了一下（stop 把 session 清掉了）
      if (sessionRef.current !== session) return;
      setListening(true);
    } catch (err) {
      const session = sessionRef.current;
      sessionRef.current = null;
      setListening(false);
      setError(speechErrorMessage(err));
      if (session !== null) {
        void session.backend.stop().catch(() => {});
        void session.backend.removeListeners().catch(() => {});
      }
    } finally {
      startingRef.current = false;
      setBusy(false);
    }
  }, []);

  const toggle = useCallback(
    (baseText: string) => {
      if (sessionRef.current !== null) {
        stop();
        return;
      }
      if (busy) return;
      void start(baseText);
    },
    [busy, start, stop],
  );

  // 离开界面（发消息、切标签、返回）时不能留下一个还在收音的麦克风
  useEffect(
    () => () => {
      const session = sessionRef.current;
      sessionRef.current = null;
      if (session !== null) {
        void session.backend.stop().catch(() => {});
        void session.backend.removeListeners().catch(() => {});
      }
    },
    [],
  );

  return { supported, listening, busy, error, toggle, stop };
}
