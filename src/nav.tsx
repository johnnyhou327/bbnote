import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ID } from './db/types';

export type Tab = 'workout' | 'history' | 'progress' | 'body' | 'goals' | 'ai';

export type Route =
  | { name: 'tabs'; tab: Tab }
  | { name: 'setup' }
  | { name: 'log'; sessionId: ID }
  | { name: 'session'; sessionId: ID }
  // 计划库与计划编辑。planId 省略 = 新建；template 决定新建时的默认形态
  | { name: 'plans' }
  | { name: 'plan-edit'; planId?: ID; template?: boolean }
  // 只读的计划明细。完成后计划库只剩这一处能回看当时每组的要求
  | { name: 'plan-detail'; planId: ID }
  | { name: 'settings' }
  | { name: 'avatar' }
  | { name: 'theme' }
  | { name: 'exercises' }
  | { name: 'exercise-detail'; exerciseId: ID }
  | { name: 'measure-types' }
  | { name: 'measure-detail'; typeId: ID }
  // 目标详情 / 回顾。目标页的卡片和成就档案都指到这里
  | { name: 'goal-detail'; goalId: ID }
  // 成就档案全量：统计 + 已达成/已放弃筛选
  | { name: 'achievements' }
  // AI 助手的两个压栈界面。会话列表就是 tab: 'ai' 这个标签根，不另立一条路由 ——
  // 同一个界面有两条到达路径，迟早会在某一条上忘记处理返回逻辑。
  // 真正的聊天压在标签根上面，于是它不属于 tabs，Shell 不渲染标签栏，
  // 输入栏可以做成普通的 flex 兄弟，不必和 --tabbar-h 打交道
  /**
   * prefill 是「从建议问题新建会话」带过去的一句话：只填进输入框，不自动发送。
   * 自动发的话，StrictMode 的二次挂载会让同一句话发两遍 —— 侧效应必须由手指触发
   */
  | { name: 'ai-chat'; threadId: ID; prefill?: string }
  | { name: 'ai-providers' }
  // AI 会话回收站：会话列表左滑删除的会话先放这里，7 天内可恢复
  | { name: 'ai-trash' }
  // 长期记忆：入口在 AI 会话列表上
  | { name: 'memories' };

const ROOT: Route = { name: 'tabs', tab: 'workout' };

interface NavApi {
  route: Route;
  /** 栈深。为 0 时说明在根标签页，不该显示返回按钮 */
  depth: number;
  push: (r: Route) => void;
  /**
   * 用新路由替换当前这一层，不增长栈。
   * 给「这一步已经完成、不该再回来」的过渡屏用 —— 比如准备页点「开始训练」后
   * 换成记录页：训练开始之后再按返回，应该回到标签页而不是那张已过期的动作清单
   */
  replace: (r: Route) => void;
  back: () => void;
  /** 切换底部标签。不增长栈 —— 切标签不是「进入下一层」 */
  switchTab: (t: Tab) => void;
  goHome: () => void;
}

const NavContext = createContext<NavApi | null>(null);

/**
 * 极简导航栈，并把每一层压进浏览器历史。
 *
 * 之所以要接 history 而不是纯 state：iOS 上从屏幕左缘右滑返回是肌肉记忆，
 * 纯 state 的栈会让这个手势直接退出整个 PWA —— 用户在训练记录页滑一下，
 * 应用就关了，这在健身房里是会丢数据的。
 */
export function NavProvider({ children }: { children: ReactNode }) {
  const [stack, setStack] = useState<Route[]>([ROOT]);
  // 记录我们自己往浏览器历史里压了多少层，用于区分「用户按了返回」和「程序 popstate」
  const pushedRef = useRef(0);

  const push = useCallback((r: Route) => {
    setStack((s) => [...s, r]);
    window.history.pushState({ bbnote: ++pushedRef.current }, '');
  }, []);

  const replace = useCallback(
    (r: Route) => {
      // 栈里只有根标签页时没有上一层可替换。若直接把根换掉，新页面就成了
      // 没有退路的孤层：页头返回键弹不动，用户只能杀进程重进才能回主界面
      // （比如首页「按计划开始」后没法回首页进动作库）。保留标签页，按压栈处理
      if (stack.length <= 1) {
        push(r);
        return;
      }
      // replaceState 不增加历史条目数，所以 pushedRef 与栈深的对应关系不受影响
      setStack((s) => (s.length > 1 ? [...s.slice(0, -1), r] : [r]));
      window.history.replaceState({ bbnote: pushedRef.current }, '');
    },
    [stack, push],
  );

  const back = useCallback(() => {
    // 弹栈只由 popstate 一处负责。
    // 这里若先自己 setStack 弹一次，history.back() 触发的 popstate 会再弹一次，
    // 一次返回就跨两层 —— 从动作详情直接掉回标签页，跳过中间的动作库
    if (pushedRef.current > 0) {
      window.history.back();
      return;
    }
    setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  }, []);

  const switchTab = useCallback((t: Tab) => {
    setStack([{ name: 'tabs', tab: t }]);
  }, []);

  const goHome = useCallback(() => {
    setStack([ROOT]);
  }, []);

  useEffect(() => {
    const onPop = () => {
      // 用户用系统手势或浏览器按钮返回了
      if (pushedRef.current > 0) pushedRef.current -= 1;
      setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const api = useMemo<NavApi>(
    () => ({
      route: stack[stack.length - 1] ?? ROOT,
      depth: stack.length - 1,
      push,
      replace,
      back,
      switchTab,
      goHome,
    }),
    [stack, push, replace, back, switchTab, goHome],
  );

  return <NavContext.Provider value={api}>{children}</NavContext.Provider>;
}

export function useNav(): NavApi {
  const ctx = useContext(NavContext);
  if (!ctx) throw new Error('useNav 必须在 NavProvider 内部使用');
  return ctx;
}
