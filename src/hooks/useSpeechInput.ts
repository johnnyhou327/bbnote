/**
 * 语音输入的界面状态机：点一下开始，再点一下结束；识别中途落库的文字
 * 直接交给调用方去填输入框。
 *
 * 这个 hook 不碰路由器、不碰聊天，只回答三件事：现在能不能点、是不是正在听、
 * 上一次为什么失败。把「识别文本怎么和已有草稿拼接」交给 lib/speech 的纯函数，
 * 这样 jsdom 里也能把整条交互跑一遍。
 *
 * 长文本：系统的语音识别任务有单段时长上限，安静一会儿也可能自己给出最终
 * 结果并结束。用户没有点停止时，这里把已经识别出的文字并进前缀，自动续听
 * 下一段 —— 输入框里的全文不断累积，直到用户主动点停止。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { listExercises } from '../db/repo';
import {
  SPEECH_LANGUAGE,
  buildSpeechContext,
  composeSpeechText,
  getSpeechBackend,
  isSpeechSupported,
  speechErrorMessage,
  type SpeechBackend,
} from '../lib/speech';

type SpeechStartOptions = Parameters<SpeechBackend['start']>[0];

interface Session {
  backend: SpeechBackend;
  /** 当前这一小段识别开始之前已经确定的文字（含之前自动续听过的段落） */
  base: string;
  /** 每次（包括自动续听）调用 backend.start 都用同一份参数 */
  options: SpeechStartOptions;
  /** 用户已经按了停止。等系统吐出最终结果（通常带标点）再清理 */
  stopping: boolean;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  /** 当前这一段识别任务到目前为止的全文，用来在系统自动收尾时并入 base */
  lastSpoken: string;
  /** 正在自动续听下一段，避免重复触发 start */
  restarting: boolean;
  /** 上一次自动续听后还没识别出任何新文字；再被系统停一次就收手，避免死循环 */
  restartWithoutSpeech: boolean;
}

export interface SpeechInput {
  supported: boolean;
  listening: boolean;
  busy: boolean;
  error: string | null;
  toggle(baseText: string): void;
  /** 停止收音，但仍然等系统最后一条带标点的最终结果回来再收尾 */
  stop(): void;
  /**
   * 立刻停止并丢弃之后的所有识别结果。用户开始手改输入框或已经发送消息时用：
   * 不能再让迟到的最终结果覆盖草稿、或者把刚清空的输入框又填回去。
   */
  cancel(): void;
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
  /** 每次开始/取消递增：权限弹窗、查动作库这些异步等待回来时若已取消，就不再启动 */
  const startAttemptRef = useRef(0);

  /**
   * 真正结束这次识别：清掉兜底计时器，并移除插件监听。
   *
   * 用户点停止时不能立刻走这里 —— 系统还会再给一条最终结果，而最终结果
   * 才是带标点、准确率最高的那一条。先留着监听等它，超时再兜底清理。
   */
  const finishSession = useCallback((session: Session) => {
    if (sessionRef.current !== session) return;
    if (session.cleanupTimer !== null) {
      clearTimeout(session.cleanupTimer);
      session.cleanupTimer = null;
    }
    sessionRef.current = null;
    setListening(false);
    void session.backend.removeListeners().catch(() => {});
  }, []);

  /**
   * 系统在用户没点停止时自己收尾了（一小段达到时长上限、或判断这句话说完了）。
   * 把这一段已经识别出的文字定下来，再无缝起下一段，直到用户点停止。
   */
  const restartSession = useCallback(
    (session: Session) => {
      if (sessionRef.current !== session || session.stopping || session.restarting) return;

      // 上一次自动续听后一个字都没收到，又被系统停了：不再无限重试，保留已有文字收尾
      if (session.restartWithoutSpeech) {
        finishSession(session);
        return;
      }

      if (session.lastSpoken.trim() !== '') {
        const committed = composeSpeechText(session.base, session.lastSpoken);
        session.base = committed;
        session.lastSpoken = '';
        onTextRef.current(committed);
      }

      session.restarting = true;
      session.restartWithoutSpeech = true;
      void session.backend.start(session.options).then(
        () => {
          if (sessionRef.current !== session) {
            if (session.stopping) void session.backend.stop().catch(() => {});
            return;
          }
          session.restarting = false;
          if (session.stopping) {
            // 用户刚好在续听启动途中点了停止，补一脚停止，避免麦克风留在开启状态
            void session.backend.stop().catch(() => {});
            return;
          }
          setListening(true);
        },
        (err) => {
          if (sessionRef.current !== session) return;
          session.restarting = false;
          finishSession(session);
          if (!session.stopping) setError(speechErrorMessage(err));
        },
      );
    },
    [finishSession],
  );

  const stop = useCallback(() => {
    const session = sessionRef.current;
    if (session === null || session.stopping) return;
    session.stopping = true;
    setListening(false);
    void session.backend.stop().catch(() => {});
    // 系统通常在几百毫秒内给出 isFinal 的结果；给它一个窗口，
    // 别把最后这条带标点的文本连同监听一起丢掉
    session.cleanupTimer = setTimeout(() => finishSession(session), 1200);
  }, [finishSession]);

  const cancel = useCallback(() => {
    // 也作废还在权限/准备阶段的启动，避免发送或手改之后它才真正开始收音
    startAttemptRef.current += 1;
    startingRef.current = false;
    setBusy(false);
    const session = sessionRef.current;
    if (session === null) return;
    const alreadyStopping = session.stopping;
    session.stopping = true;
    // 先摘掉会话和监听：即使系统稍后又吐出一条最终结果，也不会再改输入框
    finishSession(session);
    if (!alreadyStopping) void session.backend.stop().catch(() => {});
  }, [finishSession]);

  const start = useCallback(
    async (baseText: string) => {
      // 上一次刚点停止、还在等最终结果时，又点了一次麦克风：
      // 直接结束旧的，开始新的，不让用户等那 1.2 秒
      const previous = sessionRef.current;
      if (previous !== null && previous.stopping) finishSession(previous);
      if (startingRef.current || sessionRef.current !== null) return;
      startingRef.current = true;
      setBusy(true);
      setError(null);
      const attempt = ++startAttemptRef.current;
      const cancelled = () => attempt !== startAttemptRef.current;

      let created: Session | null = null;
      try {
        const backend = await getSpeechBackend();
        if (cancelled()) return;
        if (backend === null) {
          setError('这个环境没有语音识别，改用键盘输入吧。');
          return;
        }

        const availability = await backend.available().catch(() => ({ available: false }));
        if (cancelled()) return;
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
        if (cancelled()) return;
        if (permission !== 'granted') {
          setError('没有语音识别或麦克风的权限。去「设置 › 隐私与安全性」里打开后重试。');
          return;
        }

        // 动作库里已有的名字（含用户自建动作）也当上下文词表：提到「罗马尼亚硬拉」
        // 时系统不用猜这是哪几个字。查库失败不影响语音本身。
        const exerciseNames = await listExercises(true)
          .then((list) =>
            list.flatMap((e) => [e.name, e.nameEn ?? '']).filter(Boolean),
          )
          .catch(() => []);
        if (cancelled()) return;

        const options: SpeechStartOptions = {
          language: SPEECH_LANGUAGE,
          maxResults: 1,
          partialResults: true,
          addsPunctuation: true,
          contextualStrings: buildSpeechContext(exerciseNames),
        };
        const session: Session = {
          backend,
          base: baseText,
          options,
          stopping: false,
          cleanupTimer: null,
          lastSpoken: '',
          restarting: false,
          restartWithoutSpeech: false,
        };
        created = session;

        backend.onPartial((matches) => {
          if (sessionRef.current !== session) return;
          const spoken = matches[0] ?? '';
          if (spoken.trim() === '') return;
          session.lastSpoken = spoken;
          session.restartWithoutSpeech = false;
          // partialResults 给的是「这一小段到目前为止」的全文，直接替换；
          // 之前的小段已经并进 session.base
          onTextRef.current(composeSpeechText(session.base, spoken));
        });

        backend.onState((status) => {
          if (sessionRef.current !== session) return;
          if (status === 'stopped') {
            // 用户主动停止时会先收到这条，但最终结果可能还在路上 ——
            // 交给 stop() 里的计时器收尾，别在这里把监听拆掉
            if (session.stopping) return;
            // 系统自己结束了（单段超时 / 停顿 / 出错）。用户还停在语音输入状态，
            // 自动接上下一段，别让长文本在这里被截断
            restartSession(session);
          }
        });

        sessionRef.current = session;
        await backend.start(options);
        // 启动途中用户可能已经又点了一下（stop 把 session 清掉了或标成 stopping）
        if (sessionRef.current !== session) {
          if (session.stopping) void backend.stop().catch(() => {});
          return;
        }
        if (session.stopping) {
          // 停止调用可能早于这次 start 真正开始收音，补一脚停止
          void backend.stop().catch(() => {});
          return;
        }
        setListening(true);
      } catch (err) {
        // 已经取消/卸载的启动失败不该再弹错误，也不该接管新一次会话的状态
        if (cancelled()) return;
        const session = sessionRef.current ?? created;
        if (sessionRef.current === session) sessionRef.current = null;
        setListening(false);
        setError(speechErrorMessage(err));
        if (session !== null) {
          if (session.cleanupTimer !== null) clearTimeout(session.cleanupTimer);
          void session.backend.stop().catch(() => {});
          void session.backend.removeListeners().catch(() => {});
        }
      } finally {
        if (attempt === startAttemptRef.current) {
          startingRef.current = false;
          setBusy(false);
        }
      }
    },
    [finishSession, restartSession],
  );

  const toggle = useCallback(
    (baseText: string) => {
      // 上一次刚停、还在等最终结果时再点，应该是「重新开始」而不是再停一次
      if (sessionRef.current !== null && !sessionRef.current.stopping) {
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
      startAttemptRef.current += 1;
      startingRef.current = false;
      const session = sessionRef.current;
      sessionRef.current = null;
      if (session !== null) {
        if (session.cleanupTimer !== null) clearTimeout(session.cleanupTimer);
        void session.backend.stop().catch(() => {});
        void session.backend.removeListeners().catch(() => {});
      }
    },
    [],
  );

  return { supported, listening, busy, error, toggle, stop, cancel };
}
