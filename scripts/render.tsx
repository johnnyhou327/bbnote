/**
 * 界面挂载测试：在 jsdom 里真正把 App 挂载起来，再把每个界面都点一遍。
 *
 * 存在的理由：TypeScript 编译通过、数据层测试通过，都不能说明界面不会白屏。
 * 一个 undefined 的属性访问就能让整个应用在真机上变成一片黑 —— 而那是最难
 * 远程排查的故障。这里让它在 Node 里先崩一次。
 */
import './tz';

import 'fake-indexeddb/auto';
import { JSDOM } from 'jsdom';

// ── 搭 jsdom 环境 ────────────────────────────────────────
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});

const g = globalThis as unknown as Record<string, unknown>;

/**
 * Node 把 window/navigator 这类名字定义成了只有 getter 的访问器，
 * 直接赋值会抛 TypeError，必须走 defineProperty
 */
function setGlobal(name: string, value: unknown) {
  Object.defineProperty(g, name, { value, writable: true, configurable: true });
}

setGlobal('window', dom.window);
setGlobal('document', dom.window.document);
setGlobal('navigator', dom.window.navigator);
setGlobal('HTMLElement', dom.window.HTMLElement);
setGlobal('Element', dom.window.Element);
setGlobal('Node', dom.window.Node);
setGlobal('Event', dom.window.Event);
setGlobal('CustomEvent', dom.window.CustomEvent);
setGlobal('getComputedStyle', dom.window.getComputedStyle);
setGlobal('requestAnimationFrame', (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 0));
setGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
// React 靠这个标志决定 act() 是否需要模拟批处理，不设会让每个状态更新都打警告
g.IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 真的 fetch 先留一份。AI 那一段要用桩替换掉它，段末必须换回来，
 * 否则后面每个步骤都在打桩的空气上跑。
 */
const realFetch = g.fetch as typeof fetch | undefined;

// jsdom 没有实现这几个，但界面用到了。补的是「浏览器能力」而不是「本项目代码」，
// 不会掩盖真实缺陷；反过来，缺了它们测试会因为环境而红，那更糟
class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}
setGlobal('ResizeObserver', RO);
(dom.window as unknown as Record<string, unknown>).ResizeObserver = RO;

// 主题偏好和头像都靠这两样。Node 里没有 localStorage/FileReader 全局，
// 和上面补 ResizeObserver 一样，补的是「浏览器能力」而不是本项目代码。
// 不补的话：applyTheme 会静默 catch 掉而主题永远不落盘；头像会读不出文件
setGlobal('localStorage', dom.window.localStorage);
setGlobal('FileReader', dom.window.FileReader);

const matchMedia = (query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
});
(dom.window as unknown as Record<string, unknown>).matchMedia = matchMedia;
setGlobal('matchMedia', matchMedia);

// ── 导入应用（必须在环境就绪之后） ────────────────────────
const { createRoot } = await import('react-dom/client');
const { createElement, act, useState } = await import('react');
const { default: App } = await import('../src/App');
const {
  bootstrap,
  startSession,
  addWorkoutExercise,
  addSet,
  getActiveSession,
  getSession,
  upsertBodyMetric,
  createGoal,
  deleteGoal,
  getGoal,
  markGoalAchievements,
  getWorkoutLogInRange,
  listBodyMetrics,
  listExercises,
  listMeasureTypes,
  setMeasureTypeOrder,
  listSessions,
  listMeasures,
  listMeasuresByType,
  createMeasureType,
  createDerivedMeasureType,
  getSettings,
  updateSettings,
  upsertMeasure,
  listSetsBySession,
  updateSession,
  updateSet,
  appendAIMessage,
  createAIProvider,
  createAIThread,
  deleteAIThread,
  deleteAIProvider,
  discardSession,
  deleteSession,
  listAIMessages,
  listAIMemories,
  listIgnoredMemoryContents,
  listAIThreads,
  setActiveProvider,
  getActiveProvider,
  getAIThread,
  updateAIThread,
  createWorkoutPlan,
  getWorkoutPlan,
  listWorkoutPlans,
  deleteWorkoutPlan,
  listDeletedWorkoutPlans,
  purgeWorkoutPlan,
  listWorkoutExercises,
} = await import('../src/db/repo');
const { db } = await import('../src/db/db');
// 达成横幅是一个全局队列。测试要能手动塞一条、并在用例之间清空 ——
// 上一条横幅飘到下一个用例里，会让「没达成时不该有横幅」那类断言骗人
const { announceAchievements, resetAchievementQueue } = await import(
  '../src/lib/achievementBanner'
);
const { MUSCLE_GROUP_LABEL } = await import('../src/db/types');
const { todayStr, humanDay, ageOn, addDays, toDateStr } = await import('../src/lib/date');
const { caliperBodyFat } = await import('../src/lib/bodyFat');
// 序号怎么数只有一处实现（lib/sessionLabel）—— 测试也用它，不另写一套数法
const { buildSessionLabels } = await import('../src/lib/sessionLabel');
// 平台标志的写入口。不在这里自己拼 '__bbnote_isNative' 字符串 ——
// 名字一旦改了，测试会安静地继续测网页分支，而不是报错
const { setNative } = await import('../src/lib/platform');
// 语音输入在原生才有。测试里注入一个桩，让「说话 → 文字进输入框 → 停止」
// 这条交互在 jsdom 里也能走完；不注入时按钮不该出现
const { setSpeechBackend } = await import('../src/lib/speech');
// 候选记忆是内存队列：后台提炼跑在组件卸载之后。这里直接往里塞两条，
// 测的是「确认台」—— 提炼请求本身在 smoke 里用桩验证过
const {
  addPendingMemories,
  clearPendingMemories,
  getPendingMemories,
  resetMemoryExtraction,
  setMemoryExtractionEnabled,
} = await import('../src/lib/memoryCandidates');
const { setThreadSummaryEnabled } = await import('../src/lib/threadSummary');
// 聊天段结束时离开会话会触发后台提炼 / 会话摘要。这里没有为它们准备网络桩，
// 任它们跑会打到真实地址，也会把别的用例的请求计数搅乱
setMemoryExtractionEnabled(false);
setThreadSummaryEnabled(false);
// 版本号（构建期由 vite 的 define 注入）。这里 import 而不是写死字符串：
// 断言要证明的是「设置页读的是注入进来的那个值」，不是「等于 1.3.0」
const { APP_VERSION } = await import('../src/lib/version');

let passed = 0;
let failed = 0;
const errors: string[] = [];

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

/** 值相等断言。和 smoke.ts 同名同义，省得在两处各写一遍字符串拼接 */
function eq(name: string, actual: unknown, expected: unknown) {
  check(name, Object.is(actual, expected), `期望 ${String(expected)}，实际 ${String(actual)}`);
}

// React 会把渲染期的异常打到这里，这正是我们要抓的白屏来源
const originalError = console.error;
console.error = (...args: unknown[]) => {
  const text = args.map(String).join(' ');
  if (/not wrapped in act|deprecated|ReactDOMTestUtils/i.test(text)) return;
  // 我自己 check() 失败也是走 console.error 打印的，别把它当成应用的错误，
  // 否则一条断言失败会连带报出「控制台有渲染错误」，掩盖真正的信号
  if (/^\s*✗/.test(text)) {
    originalError(...args);
    return;
  }
  errors.push(text);
  originalError(...args);
};

const rootEl = dom.window.document.getElementById('root')!;
const root = createRoot(rootEl);

/** React 的并发渲染要包在 act 里才会同步跑完 */
async function render(node: ReturnType<typeof createElement>) {
  await act(async () => {
    root.render(node);
  });
  await settle(60);
}

/** 让 Dexie 的异步查询和 useLiveQuery 的微任务跑完 */
async function settle(ms = 25) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

/**
 * 轮询等条件成立，而不是睡固定的一段时间。
 *
 * 「点开始训练 → 事务写入 → 重新查询 → 重渲染」这条链上，fake-indexeddb 的每一次
 * 读写都是一个独立的宏任务，事务里好几个往返加起来会超过 25ms。把 settle 统一调大会
 * 让整套测试变慢，而且仍然只是在赌一个更大的数字 —— 睡多久都不如轮询到条件真成立。
 */
async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (cond()) return true;
    if (Date.now() > deadline) return false;
    await settle(15);
  }
}

/** 同上，但条件本身是异步的（比如「库里现在有几条」） */
async function waitForAsync(cond: () => Promise<boolean>, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await cond()) return true;
    if (Date.now() > deadline) return false;
    await settle(25);
  }
}

/*
 * ── 网络桩 ───────────────────────────────────────────────
 * 聊天是这套代码里唯一会出网的地方。测试绝不允许真的出网：
 * 慢、不稳、还会把请求发到用户填的真实服务商那里去。
 * 桩替换的是「浏览器能力」而不是本项目代码，和上面补 ResizeObserver 一个道理。
 */
type FetchHandler = (
  url: string,
  init: { headers: Record<string, string>; body: string },
) => Promise<Response>;

let fetchHandler: FetchHandler | null = null;

function stubFetch(handler: FetchHandler) {
  fetchHandler = handler;
  setGlobal('fetch', (input: unknown, init?: { headers?: unknown; body?: unknown }) =>
    fetchHandler!(String(input), {
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: String(init?.body ?? ''),
    }),
  );
}

function restoreFetch() {
  fetchHandler = null;
  setGlobal('fetch', realFetch);
}

function text(): string {
  return (rootEl.textContent ?? '').replace(/\s+/g, ' ');
}

function has(s: string): boolean {
  return text().includes(s);
}

/**
 * 精确读当前屏幕的表头标题。
 * 「现在在哪一屏」必须用这个判断：整页文本包含匹配会被别的屏上的同名文字骗到
 * —— 训练标签页的快捷入口里就有一行叫「动作库」。
 */
function headerTitle(): string {
  // 标题旁的 ✎ 是「可改名」的提示，不是标题的一部分
  return (rootEl.querySelector('.header__title')?.textContent ?? '')
    .replace(/\s+/g, '')
    .replace('✎', '')
    .trim();
}

/** 已记录的组行数。用于验证「加了一组」这类计数断言，而不是看某个文案在不在 */
function setRowCount(): number {
  return [...rootEl.querySelectorAll('button')].filter((n) =>
    /\d+(?:\.\d+)?kg × \d+/.test(n.textContent ?? ''),
  ).length;
}

/**
 * 屏幕上每一「组行」的整行文字，以及它挂着的 PB 徽标。
 *
 * 为什么要整行地取，而不是全屏 `has('重量PB')`：那样看不出徽标落在哪一行上 ——
 * 而「徽标跑到别的组头上」和「徽标全部消失」正是 PB 判定最容易错的两种表现。
 *
 * 为什么按**行号**定位、不按「110kg × 3」这样的文字找：点一下「添加一组」就会
 * 复制出第二行一模一样的成绩，按文字找会找到哪一行是碰运气，断言也就时对时错。
 * 行序是按完成时间排的，先做的那组在前。
 */
function setRows(): { text: string; pr: string[] }[] {
  return [...rootEl.querySelectorAll('button')]
    .filter((n) => /\d+(?:\.\d+)?kg × \d+/.test(n.textContent ?? ''))
    .map((n) => ({
      text: (n.textContent ?? '').replace(/\s+/g, ' ').trim(),
      // 只留 PB 徽标，同行还有「RIR 1」这类徽标
      pr: [...n.querySelectorAll('.badge')]
        .map((b) => (b.textContent ?? '').trim())
        .filter((t) => t.includes('PB')),
    }));
}

/**
 * 柱状图画了几根柱子。
 *
 * 数的是每根柱子那个透明的命中矩形，不是 `<path>`：值为 0 的周不画柱体、
 * 只画一条 1.5pt 的基线段，数 `<path>` 会把空周漏掉 —— 而「这周没练」
 * 恰恰是这张图最该显示出来的东西。
 */
function barCount(): number {
  return rootEl.querySelectorAll('.screen svg rect[fill="transparent"]').length;
}

/**
 * 读某个 `Stat` 格子里那个大数字。
 *
 * `Stat` 上没有任何类名（它是纯内联样式写的），只能按 label 反找它的容器：
 * 容器的第一个孩子是 label、`.num` 那个是数值。别改成按全页文本找 ——
 * 「总容量」这三个字在别的地方也出现，那样会读到另一个屏上的数字
 */
function statValue(label: string): string {
  const box = [...rootEl.querySelectorAll('.screen div')].find(
    (n) =>
      n.children.length >= 2 &&
      (n.children[0]?.textContent ?? '').trim() === label &&
      n.querySelector('.num') !== null,
  );
  return (box?.querySelector('.num')?.textContent ?? '').trim();
}

/**
 * 多选动作选择器底部那颗「完成（N）」。N 就是当前选中数。
 *
 * 不数勾号：「最近用过」那一栏会把下面肌群分组里的同几个动作再列一遍，
 * 一个勾会被数成两个
 */
function pickerCountLabel(): string {
  const dialog = rootEl.querySelector('[role="dialog"]');
  const btn = [...(dialog?.querySelectorAll('button') ?? [])].find((b) =>
    /^完成（\d+）$/.test((b.textContent ?? '').trim()),
  );
  return (btn?.textContent ?? '').trim();
}

/** 按可见文字点按钮 */
async function click(label: string) {
  const norm = (s: string) => s.replace(/\s+/g, '');
  const nodes = [...rootEl.querySelectorAll('button, .row, .tabbar__item')];
  const target = nodes.find((n) => norm(n.textContent ?? '').includes(norm(label)));
  if (!target) throw new Error(`找不到可点击元素：${label}`);
  await act(async () => {
    (target as HTMLElement).click();
  });
  await settle();
}

/**
 * 精确点底部标签。
 * 不能用文字包含匹配 —— 「继续训练」里也有「训练」两个字，
 * 那样会在训练页上误点按钮，测试就测了别的东西
 */
async function clickTab(label: string) {
  const items = [...rootEl.querySelectorAll('.tabbar__item')];
  const target = items.find((n) => (n.textContent ?? '').trim() === label);
  if (!target) throw new Error(`找不到标签页：${label}`);
  await act(async () => {
    (target as HTMLElement).click();
  });
  await settle();
}

/**
 * 点弹出层里的动作条目，按条目名做**精确等值**比对。
 *
 * 不能复用 click()：它扫全页、且只做子串匹配 —— 背后那张页面上的同名文字会先被命中，
 * 而「上斜杠铃卧推」里又恰好含有「杠铃卧推」
 */
async function clickDialogRow(exactName: string) {
  const dialog = rootEl.querySelector('[role="dialog"]');
  if (!dialog) throw new Error(`当前没有弹出层，点不到：${exactName}`);
  const row = [...dialog.querySelectorAll('.row')].find(
    (n) => (n.querySelector('.row__title')?.textContent ?? '').trim() === exactName,
  );
  if (!row) throw new Error(`弹出层里找不到动作：${exactName}`);
  await act(async () => {
    (row as HTMLElement).click();
  });
  await settle();
}

/**
 * 往受控输入框里打字。
 *
 * 直接 `input.value = x` 是不行的：React 会给节点装一个 instance 级的 value 存取器，
 * 顺手记下「我上次设进去的值」，再收到内容相同的 input 事件就当没发生过、直接丢弃。
 * 绕过它的办法是从 HTMLInputElement.prototype 上取原始 setter —— 这样 React 的
 * 记录停在旧值，事件就不再被判为重复，onChange 才会真的跑。
 */
async function typeInto(ariaLabel: string, value: string) {
  const el = rootEl.querySelector(`input[aria-label="${ariaLabel}"]`);
  if (!el) throw new Error(`找不到输入框：${ariaLabel}`);
  const setter = Object.getOwnPropertyDescriptor(
    dom.window.HTMLInputElement.prototype,
    'value',
  )!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  await settle();
}

/**
 * 往受控的**多行**输入框里打字。
 *
 * 不能复用 typeInto：它从 HTMLInputElement.prototype 上取原始 setter，
 * 而 textarea 的 setter 在 HTMLTextAreaElement.prototype 上 —— 拿错了
 * 描述符会直接取到 undefined 抛错，或者更糟：赋值成功但 React 收不到。
 */
async function typeIntoTextarea(ariaLabel: string, value: string) {
  const el = rootEl.querySelector(`textarea[aria-label="${ariaLabel}"]`);
  if (!el) throw new Error(`找不到多行输入框：${ariaLabel}`);
  const setter = Object.getOwnPropertyDescriptor(
    dom.window.HTMLTextAreaElement.prototype,
    'value',
  )!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  await settle();
}

/** 按**精确等值**点按钮。身体页上「记录」「体重记录」这类词到处都是，子串匹配会点错 */
async function clickExactButton(label: string) {
  const btn = [...rootEl.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  );
  if (!btn) throw new Error(`找不到按钮：${label}`);
  await act(async () => {
    btn.click();
  });
  await settle();
}

/** 按行标题精确点列表行。行内有数值、徽章，不能用整串文字去比 */
async function clickRow(exactTitle: string) {
  const row = [...rootEl.querySelectorAll('.row')].find(
    (n) => (n.querySelector('.row__title')?.textContent ?? '').trim() === exactTitle,
  );
  if (!row) throw new Error(`找不到列表行：${exactTitle}`);
  await act(async () => {
    (row as HTMLElement).click();
  });
  await settle();
}

/** 点会话列表里的某张卡。卡片是 .thread-card，不是通用 .row，标题在 .thread-card__title */
async function clickThread(exactTitle: string) {
  const card = [...rootEl.querySelectorAll('.thread-card')].find(
    (n) => (n.querySelector('.thread-card__title')?.textContent ?? '').trim() === exactTitle,
  );
  if (!card) throw new Error(`找不到会话卡：${exactTitle}`);
  const main = card.querySelector('.thread-card__main');
  if (!main) throw new Error(`会话卡没有主按钮：${exactTitle}`);
  await act(async () => {
    (main as HTMLElement).click();
  });
  await settle();
}

/**
 * 按 aria-label 精确点元素。
 * 列表行的 aria-label（「查看 最大握力」）和它的可见文字（一长串数值）不是一回事，
 * 按文字找不着它
 */
/** 点页头标题改名。标题可能带「（第 2 次）」这类自动后缀，只按前缀找 */
async function clickTitleRename() {
  const el = rootEl.querySelector('.header button[aria-label^="重命名："]');
  if (!el) throw new Error('页头标题不可改名');
  await act(async () => {
    (el as HTMLElement).click();
  });
  await settle();
}

async function clickAria(ariaLabel: string) {
  const el = rootEl.querySelector(`[aria-label="${ariaLabel}"]`);
  if (!el) throw new Error(`找不到 aria-label：${ariaLabel}`);
  await act(async () => {
    (el as HTMLElement).click();
  });
  await settle();
}

/**
 * 点页内分段控件（历史页的「日历 / 统计」「4 周 / 12 周 / 全部」）。
 *
 * 必须限定 `.seg__item` 且精确等值：`click()` 扫全页且只做子串匹配，
 * 「统计」这两个字在别处也可能出现，而「4 周」正是「12 周」的子串 ——
 * 用 click('4 周') 会点到「12 周」那个按钮上，测试照样绿，测的却是别的东西
 */
async function clickSeg(exactLabel: string) {
  const target = [...rootEl.querySelectorAll('.seg__item')].find(
    (n) => (n.textContent ?? '').trim() === exactLabel,
  );
  if (!target) throw new Error(`找不到分段项：${exactLabel}`);
  await act(async () => {
    (target as HTMLElement).click();
  });
  await settle();
}

/**
 * 点日历里的某一天。格子的 aria-label 里带着日期和训练次数，
 * 没法在断言里预先写死，只能按「格子长什么样」去挑
 */
async function clickCalDay(pick: (el: Element) => boolean, what: string) {
  const cell = [...rootEl.querySelectorAll('.cal__day')].find(pick);
  if (!cell) throw new Error(`日历里找不到：${what}`);
  await act(async () => {
    (cell as HTMLElement).click();
  });
  await settle();
}

/** 点某个列表行尾部的按钮。行与按钮的对应关系只能从行内文字认，不能按序号猜 */
async function clickRowAction(rowTitle: string, btnLabel: string) {
  const row = [...rootEl.querySelectorAll('.row')].find(
    (n) => (n.querySelector('.row__title')?.textContent ?? '').trim() === rowTitle,
  );
  if (!row) throw new Error(`找不到列表行：${rowTitle}`);
  const btn = [...row.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === btnLabel,
  );
  if (!btn) {
    throw new Error(`「${rowTitle}」这一行里找不到按钮：${btnLabel}`);
  }
  await act(async () => {
    btn.click();
  });
  await settle();
}

/** 点弹出层里的按钮。同样必须精确比对，记录页表头就有一个叫「完成」的按钮 */
async function clickDialogButton(exactLabel: string) {
  const dialog = rootEl.querySelector('[role="dialog"]');
  if (!dialog) throw new Error(`当前没有弹出层，点不到：${exactLabel}`);
  const btn = [...dialog.querySelectorAll('button')].find(
    (n) => (n.textContent ?? '').trim() === exactLabel,
  );
  if (!btn) throw new Error(`弹出层里找不到按钮：${exactLabel}`);
  await act(async () => {
    (btn as HTMLElement).click();
  });
  await settle();
}

/** 弹出层是否还开着 */
function dialogOpen(): boolean {
  return rootEl.querySelector('[role="dialog"]') !== null;
}

/**
 * 把一步操作包起来。某个界面渲染崩了的时候，我们要的是「哪个界面、什么错」，
 * 而不是在第一个异常上中断、让后面几个界面有没有问题变成未知。
 * 抛出的异常一律记成一条失败断言 —— 所以吞掉异常不会让测试假通过。
 */
async function step(label: string, fn: () => Promise<void>): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (e) {
    check(`${label}（渲染异常）`, false, (e as Error).message);
    return false;
  }
}

async function main() {
  console.log('\n▸ 初始数据准备');
  await bootstrap();
  const exs = await listExercises();
  const squat = exs.find((e) => e.name === '杠铃深蹲')!;
  const bench = exs.find((e) => e.name === '杠铃卧推')!;

  // 造一批数据，让各个界面都有东西可渲染。
  // 空库只能测到空状态分支，真正容易出问题的是有数据时的布局和计算
  const s1 = await startSession('腿日 A');
  const we1 = await addWorkoutExercise(s1.id, squat.id);
  await addSet({ workoutExerciseId: we1.id, sessionId: s1.id, exerciseId: squat.id, weightKg: 100, reps: 5 });
  await addSet({ workoutExerciseId: we1.id, sessionId: s1.id, exerciseId: squat.id, weightKg: 110, reps: 3, rir: 1 });
  const we2 = await addWorkoutExercise(s1.id, bench.id);
  await addSet({ workoutExerciseId: we2.id, sessionId: s1.id, exerciseId: bench.id, weightKg: 80, reps: 8 });
  await upsertBodyMetric('2026-09-01', { weightKg: 70, bodyFatPct: 18 });
  await upsertBodyMetric('2026-09-10', { weightKg: 70.6, bodyFatPct: 17.5 });
  await upsertBodyMetric('2026-09-20', { weightKg: 71.2, bodyFatPct: 17 });
  // 再多 8 天，凑过 7 条这条线 —— 「体重记录」默认折叠的断言需要真的超过 7 条，
  // 否则「只显示最近 7 条」那条断言在任何实现下都会通过，等于没测
  for (let i = 1; i <= 8; i++) {
    await upsertBodyMetric(`2026-08-0${i}`, { weightKg: 72 + i * 0.1, bodyFatPct: 18.5 });
  }
  await createGoal({
    title: '增重到 73kg', metric: 'weight', exerciseId: null,
    startValue: 70, targetValue: 73,
    startDate: '2026-09-01', targetDate: '2026-12-01',
    direction: 'increase', status: 'active',
  });
  check(`测试数据已就绪（${exs.length} 个动作）`, exs.length > 40);

  console.log('\n▸ 首屏挂载');
  await step('首屏挂载', async () => {
    await render(createElement(App));
    check('挂载后根节点有内容', (rootEl.textContent ?? '').trim().length > 0, '疑似白屏');
    check(
      '渲染了六个标签页',
      ['训练', '历史', '进步', '身体', '目标', 'AI'].every((t) => has(t)),
    );
    check('进行中的训练被识别出来', has('继续训练'));
    check('首页统计有本周组数', has('总组数'));
  });

  console.log('\n▸ 训练记录页');
  let names: string[] = [];
  await step('训练记录页', async () => {
    await click('继续训练');
    check('进入记录页', has('杠铃深蹲'));
    check('逐组显示重量×次数', has('100kg × 5'));
    check('显示动作 PB 徽标', has('PB 110kg'));
    check('显示 RIR', has('RIR 1'));
    check('高重量组标了破纪录', has('重量PB'));

    // 110kg×3 既是举起了没用过的重量（此前最多 100kg），也是估算 1RM 最高的一组
    // （121 vs 100kg×5 的 116.7）—— 两个徽标要一起出现在这一行上，不能二选一
    const rows0 = setRows();
    check(
      '110kg×3 同时挂着重量 PB 和力量 PB',
      rows0[1]?.pr.join('｜') === '🏆 重量PB｜📈 力量PB',
      `${rows0[1]?.text ?? '(没有第二行)'} → ${rows0[1]?.pr.join('｜') || '(一个徽标都没有)'}`,
    );
    check(
      '100kg×5 被 110kg×3 压住，不带任何 PB 徽标',
      rows0[0]?.pr.length === 0,
      `${rows0[0]?.text ?? '(没有第一行)'} → ${rows0[0]?.pr.join('｜')}`,
    );

    // 手动训练没有计划目标，但每一组同样可以记质量（1.18）
    await click('100kg × 5');
    check('手动训练的一组也能记质量', has('质量达标（可选）'));
    await clickDialogButton('关闭');

    const before = setRowCount();
    check(`读到了 ${before} 组`, before === 3);
    await click('＋ 添加一组');
    // 「添加一组」是异步写库：写入要跨好几个 fake-indexeddb 的宏任务，落地时间
    // 从几毫秒到两百多毫秒都出现过。必须以**库里真的多了一组**为准来等，
    // 不能点完就查 —— 这个测试第一版就是这么写的，同一份代码连跑三次两过一败：
    // 快的那次读到的是「组还没落库」的中间态，于是拿旧历史算出的徽标被当成了结论。
    const inDb = async () => (await listSetsBySession(s1.id)).length;
    for (let i = 0; i < 100 && (await inDb()) < 4; i++) await settle(15);
    check('点「添加一组」后库里多了一组', (await inDb()) === 4, `库里 ${await inDb()} 组`);
    check(
      '点「添加一组」后组数 +1',
      await waitFor(() => setRowCount() === before + 1),
      `加之前 ${before}，加之后 ${setRowCount()}`,
    );

    // 「添加一组」复制的是上一组，于是出现两组一模一样的 110kg×3。
    // 判定写成「排除自己、再比严格大于」的话，这两组会互相判平、双双丢徽标 ——
    // 用户在实机上就是这么丢的：加了一组 70kg×12，前面 70kg×13 的徽标凭空消失。
    // 两行文字一样，所以按行号取：先做的那组在前，它该保住两个徽标
    const rows1 = setRows();
    check(
      '复制出一组完全相同的成绩之后，先做的那组仍然带着两个徽标',
      rows1[1]?.pr.join('｜') === '🏆 重量PB｜📈 力量PB',
      `${rows1[1]?.text ?? '(没有第二行)'} → ${rows1[1]?.pr.join('｜') || '(一个徽标都没有)'}`,
    );
    check(
      '追平的那一组自己不算破纪录，不带徽标',
      rows1[2]?.pr.length === 0,
      `${rows1[2]?.text ?? '(没有第三行)'} → ${rows1[2]?.pr.join('｜')}`,
    );
    // 整屏只该有一行带 PB 徽标：追平的那组不抢，剩下的组也没破
    const pbRows = rows1.filter((r) => r.pr.length > 0);
    check('整屏只有一行带 PB 徽标', pbRows.length === 1, `实际 ${pbRows.length} 行`);

    await click('添加动作');
    // 断言要限定在弹出层内部 —— 背后的记录页也写着「杠铃深蹲」，
    // 不限定范围的话这条断言永远为真，等于没测
    const dialog = rootEl.querySelector('[role="dialog"]');
    const dlgText = dialog?.textContent ?? '';
    // 用条目名精确比对，不用文本包含：「上斜杠铃卧推」里就含有「杠铃卧推」
    names = [...(dialog?.querySelectorAll('.row__title') ?? [])].map((n) =>
      (n.textContent ?? '').trim(),
    );
    check('弹出动作选择器', dialog !== null);
    check('选择器按肌群分组', dlgText.includes('胸'), `实际：${dlgText.slice(0, 140)}`);
    check(
      '已在本次训练里的动作不重复出现',
      !names.includes('杠铃深蹲') && !names.includes('杠铃卧推'),
      `清单：${names.slice(0, 8).join('、')}`,
    );
    check('可选动作里有绳索夹胸', names.includes('绳索夹胸'));
    check('内置的倒立撑在动作库里', names.includes('倒立撑'));

    await click('绳索夹胸');
    check('新动作已加入本次训练', has('绳索夹胸'));

    await click('‹');
    check('返回后回到训练页', has('继续训练'));
  });

  console.log('\n▸ 各标签页');
  for (const [tab, expect] of [
    ['历史', '腿日 A'],
    ['进步', '三大项总和'],
    ['身体', '体重'],
    ['目标', '增重到 73kg'],
  ] as const) {
    await step(`${tab}页`, async () => {
      await clickTab(tab);
      check(`${tab}页渲染正常`, has(expect), `未找到「${expect}」，实际：${text().slice(0, 140)}`);
    });
  }

  console.log('\n▸ 历史：日历');
  await step('历史日历', async () => {
    await clickTab('历史');
    check('历史页默认落在日历视图', rootEl.querySelector('.cal') !== null, `实际：${text().slice(0, 140)}`);

    // 恒定 42 格。月行数变了布局高度就变，翻月份时下面的训练列表会跟着上下跳
    eq('月历固定 6 行 42 格', rootEl.querySelectorAll('.cal__day').length, 42);

    // 周一开头。和统计里「本周」的口径必须一致，否则同一屏上两套「一周」
    const heads = [...rootEl.querySelectorAll('.cal__weekday')].map((n) =>
      (n.textContent ?? '').trim(),
    );
    eq('星期表头周一在最左', heads.join(''), '一二三四五六日');

    const monthLabel = (rootEl.querySelector('.cal__month')?.textContent ?? '').trim();
    check('月份标题写着年月', /^\d{4}年\d{1,2}月$/.test(monthLabel), `实际：${monthLabel}`);
    check('图例说明了两种颜色', has('练过的日子') && has('今天'));

    // 夹具里只有一次训练（腿日 A，今天）
    eq('训练日只有今天那一格', rootEl.querySelectorAll('.cal__day--trained').length, 1);
    eq('选中的格子只有一个', rootEl.querySelectorAll('.cal__day--on').length, 1);
    check(
      '选中的正是训练那天',
      rootEl.querySelector('.cal__day--trained.cal__day--on') !== null,
    );
    check('今天单独标出来', rootEl.querySelector('.cal__day--today') !== null);
    check('选中那天列着当天练了什么', has('腿日 A'), `实际：${text().slice(0, 200)}`);
    // 预览条目上要直接看出那天练了哪些部位（胸、背、腿……），
    // 不用点进详情才知道。部位单独一行：第一行留给组数/容量，
    // 混在一起时数字和部位挤成一长串不好扫
    const legRow = [...rootEl.querySelectorAll('.card--flush .row')].find((r) =>
      (r.textContent ?? '').includes('腿日 A'),
    );
    const legLines = [...(legRow?.querySelectorAll('.row__sub') ?? [])].map((n) =>
      (n.textContent ?? '').trim(),
    );
    eq('预览第一行只有组数和容量', legLines[0], '4 组 · 1,800 kg');
    eq('训练部位另起一行', legLines[1], '胸 · 腿');
    check('还没结束的训练标了「进行中」', has('进行中'));

    // 点一个没练过的日子。什么解释都不给的话，用户只会以为记录丢了
    await clickCalDay(
      (el) =>
        !el.classList.contains('cal__day--trained') &&
        !el.classList.contains('cal__day--out') &&
        !el.classList.contains('cal__day--on'),
      '这个月里没训练过的一天',
    );
    check('点没训练的日子给出解释', has('这天没有训练'), `实际：${text().slice(0, 200)}`);
    eq('那天不再列出任何训练', rootEl.querySelectorAll('.card--flush .row').length, 0);

    await clickCalDay((el) => el.classList.contains('cal__day--trained'), '今天');
    check('点回训练日又能看到记录', has('腿日 A'));

    // 翻月份。选中的那天跟着离开网格是意料之中的 —— 选中状态由调用方持有，
    // 但格子不在这个月里就不该画出来
    await clickAria('上个月');
    const prevLabel = (rootEl.querySelector('.cal__month')?.textContent ?? '').trim();
    check('能翻到上个月', prevLabel !== monthLabel, `还在 ${prevLabel}`);
    await clickExactButton(prevLabel);
    eq('点月份标题回到今天所在的月份', (rootEl.querySelector('.cal__month')?.textContent ?? '').trim(), monthLabel);
    eq('回来之后训练日又在网格里', rootEl.querySelectorAll('.cal__day--trained').length, 1);

    // 日历上的训练能点进详情 —— 图不只是装饰
    await click('腿日 A');
    // headerTitle() 会把空白折掉，所以比的时候也得折
    check('从日历进得了训练详情', headerTitle() === '腿日A', `实际落在「${headerTitle()}」`);
    await click('‹');
    check('返回落回历史页', headerTitle() === '历史', `实际落在「${headerTitle()}」`);

    // ── 一天两次：界面上必须分得清是哪一次 ──
    // 用户原话是「当日的训练应该有个编号」。这里造出同一天的两次：
    // 早上那次有真实起止（该显示钟点），中午那次是 AI 补录的形态
    // （startedAt === endedAt，**不该**显示「12:00 开始」——那是个用户没在过的时刻）
    const ordNow = new Date();
    const ordDay = new Date(ordNow.getFullYear(), ordNow.getMonth(), ordNow.getDate() - 1);
    const ordMorning = new Date(
      ordDay.getFullYear(), ordDay.getMonth(), ordDay.getDate(), 7, 12,
    ).getTime();
    const ordNoon = new Date(
      ordDay.getFullYear(), ordDay.getMonth(), ordDay.getDate(), 12, 0,
    ).getTime();
    const ordEx = (await listExercises(true)).find((e) => e.name === '杠铃深蹲')!;
    for (const spec of [
      { id: 'ui-ord-1', title: '早上那趟', startedAt: ordMorning, endedAt: ordMorning + 3_600_000 },
      { id: 'ui-ord-2', title: '晚上那趟', startedAt: ordNoon, endedAt: ordNoon },
    ]) {
      await db.sessions.add({
        id: spec.id, startedAt: spec.startedAt, endedAt: spec.endedAt, status: 'completed',
        title: spec.title, createdAt: spec.startedAt, updatedAt: spec.startedAt, deletedAt: null,
      });
      await db.workoutExercises.add({
        id: `${spec.id}-we`, sessionId: spec.id, exerciseId: ordEx.id, order: 0,
        exerciseNameSnapshot: '杠铃深蹲', createdAt: spec.startedAt, updatedAt: spec.startedAt,
        deletedAt: null,
      });
      await db.sets.add({
        id: `${spec.id}-set`, workoutExerciseId: `${spec.id}-we`, sessionId: spec.id,
        exerciseId: ordEx.id, setIndex: 1, weightKg: 60, reps: 5, isWarmup: false,
        completedAt: spec.startedAt, createdAt: spec.startedAt, updatedAt: spec.startedAt,
        deletedAt: null,
      });
    }
    await settle();
    await clickCalDay(
      (el) => (el.getAttribute('aria-label') ?? '').startsWith(
        `${ordDay.getMonth() + 1}月${ordDay.getDate()}日`,
      ),
      '昨天',
    );
    check(
      '同一天两次训练分别标成第 1 次和第 2 次',
      has('早上那趟（第 1 次）') && has('晚上那趟（第 2 次）'),
      `实际：${text().slice(0, 260)}`,
    );
    check('有真实起止的那次显示了开始钟点', has('07:12 开始'), text().slice(0, 260));
    check(
      '补录形态的那次不给伪造的钟点',
      !has('12:00 开始'),
      `实际：${text().slice(0, 260)}`,
    );

    await click('早上那趟（第 1 次）');
    check(
      '详情页标题也带序号',
      headerTitle() === '早上那趟（第1次）',
      `实际落在「${headerTitle()}」`,
    );
    check('详情页副标题也带开始钟点', has('07:12 开始'), text().slice(0, 200));
    await click('‹');

    // 收尾：把这两次软删掉。留着会让后面的统计步骤多算次数
    await deleteSession('ui-ord-1');
    await deleteSession('ui-ord-2');
    await settle();
    eq('收尾后训练日又只剩今天那一格', rootEl.querySelectorAll('.cal__day--trained').length, 1);
  });

  console.log('\n▸ 历史：自重容量与体重提醒');
  await step('历史：自重容量与体重提醒', async () => {
    // 引体这类 100% 自重的动作，容量 = 最新体重 × 次数。夹具里最新的体重是
    // 2026-09-20 的 71.2kg，对测试运行日来说已经远超 10 天 —— 除了容量，
    // 还该出一条「体重要更新了」的提醒。造一次今天的训练来验这两件事，
    // 验完就删掉，别让后面的统计多算一次训练。
    const pullupEx = (await listExercises()).find((e) => e.name === '引体向上')!;
    const bwSessionId = 'ui-bw-session';
    const bwWeId = 'ui-bw-we';
    const bwToday = new Date();
    const bwNoon = new Date(
      bwToday.getFullYear(), bwToday.getMonth(), bwToday.getDate(), 12, 0,
    ).getTime();
    await db.sessions.add({
      id: bwSessionId, startedAt: bwNoon, endedAt: bwNoon, status: 'completed',
      title: '引体日', createdAt: bwNoon, updatedAt: bwNoon, deletedAt: null,
    });
    await db.workoutExercises.add({
      id: bwWeId, sessionId: bwSessionId, exerciseId: pullupEx.id, order: 0,
      exerciseNameSnapshot: '引体向上', createdAt: bwNoon, updatedAt: bwNoon, deletedAt: null,
    });
    await db.sets.add({
      id: 'ui-bw-set', workoutExerciseId: bwWeId, sessionId: bwSessionId,
      exerciseId: pullupEx.id, setIndex: 1, weightKg: 0, reps: 10, isWarmup: false,
      completedAt: bwNoon, createdAt: bwNoon, updatedAt: bwNoon, deletedAt: null,
    });
    await settle();

    // 把最新体重挪到 11 天前：是否触发提醒只由「距今天数」决定，不靠夹具里
    // 固定的 2026-09 日期 —— 那会让这条断言随测试运行日漂移
    const latestWeight = (await listBodyMetrics()).at(-1)!;
    await db.bodyMetrics.update(latestWeight.id, {
      date: toDateStr(addDays(new Date(), -11)),
    });
    await settle();

    await clickCalDay((el) => el.classList.contains('cal__day--trained'), '今天');
    // 每次重新查 DOM：体积更新后 React 会就地改文字，别押在旧节点引用上
    const bwLineTexts = (): string[] => {
      const row = [...rootEl.querySelectorAll('.card--flush .row')].find((r) =>
        (r.textContent ?? '').includes('引体日'),
      );
      return [...(row?.querySelectorAll('.row__sub') ?? [])].map((n) =>
        (n.textContent ?? '').trim(),
      );
    };
    eq('引体按体重计入容量，预览里写出 712 kg（71.2×10）', bwLineTexts()[0], '1 组 · 712 kg');
    eq('引体日第二行写部位', bwLineTexts()[1], '背');
    check(
      '体重超过 10 天时给出估算偏差提醒',
      has('11 天前记录的（71.2kg）'),
      `实际：${text().slice(0, 400)}`,
    );

    // 记一次今天的体重，提醒应该立刻消失，容量改用新体重
    const freshWeight = await upsertBodyMetric(todayStr(), {
      weightKg: 71.5,
      bodyFatPct: null,
    });
    await settle();
    check(
      '把体重更新到今天后提醒消失',
      !has('天前记录的（'),
      `实际：${text().slice(0, 400)}`,
    );
    check(
      '容量跟着换成最新体重（71.5×10）',
      bwLineTexts()[0] === '1 组 · 715 kg',
      `实际：${bwLineTexts().join(' / ')}`,
    );

    // 收尾：删掉这次训练和刚补的体重，并把最新体重挪回夹具原来的日期，
    // 别影响后面的统计、目标与身体页步骤
    await deleteSession(bwSessionId);
    await db.bodyMetrics.delete(freshWeight.id);
    await db.bodyMetrics.update(latestWeight.id, { date: '2026-09-20' });
    await settle();
  });

  console.log('\n▸ 历史：忘了点完成');
  await step('历史：忘了点完成', async () => {
    // 实机上的情况：练完忘了点「完成」，最后一组之后隔了 15 小时才补点。
    // 详情页要能看出来并一键按最后一组结束时间修正；验完删掉，别影响后面的统计
    const benchEx = (await listExercises()).find((e) => e.name === '杠铃卧推')!;
    const sid = 'ui-forgot-session';
    const now = new Date();
    const noonMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0).getTime();
    const HOUR = 3_600_000;
    await db.sessions.add({
      id: sid, startedAt: noonMs, endedAt: noonMs + 16 * HOUR, status: 'completed',
      title: '忘点完成', createdAt: noonMs, updatedAt: noonMs, deletedAt: null,
    });
    await db.workoutExercises.add({
      id: 'ui-forgot-we', sessionId: sid, exerciseId: benchEx.id, order: 0,
      exerciseNameSnapshot: '杠铃卧推', createdAt: noonMs, updatedAt: noonMs, deletedAt: null,
    });
    await db.sets.add({
      id: 'ui-forgot-set', workoutExerciseId: 'ui-forgot-we', sessionId: sid,
      exerciseId: benchEx.id, setIndex: 1, weightKg: 80, reps: 8, isWarmup: false,
      completedAt: noonMs + HOUR, createdAt: noonMs, updatedAt: noonMs, deletedAt: null,
    });
    await settle();

    await clickCalDay((el) => el.classList.contains('cal__day--trained'), '今天');
    const forgotRow = [...rootEl.querySelectorAll('.card--flush .row')].find((r) =>
      (r.textContent ?? '').includes('忘点完成'),
    );
    if (!forgotRow) throw new Error('预览里找不到「忘点完成」');
    await act(async () => {
      (forgotRow as HTMLElement).click();
    });
    await settle();

    check('详情里看出是忘了点完成', has('可能是忘了点「完成」'), `实际：${text().slice(0, 300)}`);
    check('提示写清修正后的时长', has('时长是 1 小时'), `实际：${text().slice(0, 300)}`);
    await clickExactButton('按最后一组结束时间修正');
    await settle();
    eq('结束时间改成最后一组', (await getSession(sid))?.endedAt, noonMs + HOUR);
    check('修正入口消失', !has('可能是忘了点「完成」'));
    check('时长跟着变短', has('1 小时'), `实际：${text().slice(0, 300)}`);

    await clickAria('返回');
    await deleteSession(sid);
    await settle();
  });

  console.log('\n▸ 历史：统计');
  await step('历史统计', async () => {
    await clickTab('历史');
    await clickSeg('统计');
    check('切到统计视图', has('训练概况'), `实际：${text().slice(0, 200)}`);

    const rangeLabels = [...rootEl.querySelectorAll('.seg--sm .seg__item')].map((n) =>
      (n.textContent ?? '').trim(),
    );
    eq('时间窗三档都在', rangeLabels.join('/'), '4 周/12 周/全部');
    eq(
      '默认选中 12 周',
      rootEl.querySelector('.seg--sm .seg__item--active')?.textContent?.trim(),
      '12 周',
    );

    check('概况里有训练次数', has('训练次数'));
    check('概况里有运动时间', has('运动时间') && has('平均每次'));
    // 唯一一次训练还开着，时长算不出来。这时候要写「—」并说明原因，
    // 写成「0 分」会让人以为自己真的练了 0 分钟
    check(
      '算不出时长时显示缺口而不是 0',
      has('没有记录时长的训练'),
      `实际：${text().slice(0, 260)}`,
    );
    check('组数标了不含热身', has('不含热身'));
    // 口径变了：引体等四个动作现在按体重计入容量，提示语得跟着说清楚
    check('容量标了引体等含自重', has('引体等含自重'), text().slice(0, 300));

    // 人体图这一版挂上来了。上一版这里断言的是「统计页没有人图」——
    // 那时图被推到下个版本，留着反向断言好让「图又长回来了」这件事有人看得见。
    // 现在反过来钉住它，免得哪天又被顺手摘掉而测试全绿
    eq(
      '统计页有正面背面两张人体图',
      rootEl.querySelectorAll('.screen svg.bodyfig__svg').length,
      2,
    );
    check('训练部位有表格', rootEl.querySelector('table.bodyfig__table') !== null);
    // 图和表是同一份数据的两个通道，**同时在**：图只有组数这一个维度，
    // 容量和占比只有表里有。做成「点一下看图、再点一下看表」的话，
    // 想同时对照就得来回点，而这两件事本来就是一起看的
    check(
      '图上有图例（色阶不靠猜）',
      rootEl.querySelectorAll('.screen .bodyfig__legend-item').length > 0,
    );
    eq('没有「看表格」开关', rootEl.querySelectorAll('.bodyfig__toggle').length, 0);
    // 组件自带过一张 9 行的表。两张同内容、同顺序的表并排，用户得对着两张表
    // 找同一个部位 —— 这一条守的就是「别再长回第二张」
    eq('整页只有一张部位表', rootEl.querySelectorAll('table.bodyfig__table').length, 1);

    const allRows = [...rootEl.querySelectorAll('table.bodyfig__table tbody tr')];
    const bodyRows = allRows.filter((r) => !r.classList.contains('bodyfig__table-total'));
    const cellsOf = (tr: Element) =>
      [...tr.querySelectorAll('td')].map((td) => (td.textContent ?? '').trim());
    /** 格子里的数。'—' 里没有数字，这里会得到空串，正好拿来当「没有数据」的判据 */
    const digitsOf = (tr: Element, i: number) => (cellsOf(tr)[i] ?? '').replace(/[^\d.]/g, '');

    // 恒 9 行、顺序固定。空行不能省 —— 「哪块没练到」正是这张表要回答的问题，
    // 只列练到的部位，用户就没法从这张表里发现自己偏科
    const { MUSCLE_GROUPS } = await import('../src/db/types');
    const { MUSCLE_LEVEL_LABEL } = await import('../src/lib/calc');
    eq('部位表恒 9 行', bodyRows.length, MUSCLE_GROUPS.length);
    eq(
      '顺序不随时间窗和训练量变',
      bodyRows.map((r) => (cellsOf(r)[0] ?? '').split(' ')[0]).join('/'),
      MUSCLE_GROUPS.map((m) => MUSCLE_GROUP_LABEL[m]).join('/'),
    );
    check(
      '每行四格',
      bodyRows.every((r) => cellsOf(r).length === 4),
      `实际：${cellsOf(bodyRows[0]!).join('|')}`,
    );

    // 深蹲 660kg（主）+ 臀/核心各半；卧推 640kg（主）+ 肩/手臂各半。
    // 四个兼练部位都该有自己的一行 —— 只练卧推的人要是看不到肩和手臂，
    // 选择器刚告诉他的「兼练肩、手臂」就跟统计自相矛盾了
    const rowOf = (name: string) =>
      bodyRows.find((r) => (cellsOf(r)[0] ?? '').startsWith(name));
    for (const name of ['肩', '手臂']) {
      const r = rowOf(name);
      check(
        `兼练的${name}有组数`,
        r !== undefined && digitsOf(r, 1) !== '',
        `实际：${r ? cellsOf(r).join('|') : '没有这一行'}`,
      );
    }
    check(
      '没练到的部位留行并标出来',
      (cellsOf(rowOf('有氧')!)[0] ?? '').endsWith(MUSCLE_LEVEL_LABEL.none) &&
        digitsOf(rowOf('有氧')!, 1) === '' &&
        digitsOf(rowOf('有氧')!, 2) === '',
      `实际：${cellsOf(rowOf('有氧')!).join('|')}`,
    );
    check(
      '每行都带档位说法',
      bodyRows.every((r) => {
        const cell = cellsOf(r)[0] ?? '';
        return Object.values(MUSCLE_LEVEL_LABEL).some((w) => cell.endsWith(w));
      }),
      `实际：${bodyRows.map((r) => cellsOf(r)[0]).join(' / ')}`,
    );

    // 容量为 0 的行没有占比可言，格子里是「—」而不是 0% ——
    // 「0%」读起来像「算了但是零」，这里是「没东西可算」。所以先筛出有容量的行
    const withVolume = bodyRows.filter((r) => digitsOf(r, 2) !== '');
    const pcts = withVolume.map((r) => parseInt(digitsOf(r, 3), 10));
    check(
      '占比是百分数',
      withVolume.length > 0 && pcts.every((p) => Number.isFinite(p) && p > 0 && p <= 100),
      `实际：${pcts.join('/')}`,
    );

    // 合计行是这个表的分母。它比上面的「总容量」大（一次动作会同时记进主肌群
    // 和兼练肌群），所以必须自己露一次脸 —— 藏起来的话，用户把「容量」这一列
    // 加起来和「总容量」对一遍，只会以为总数算错了
    const kgOf = (tr: Element) => parseFloat(digitsOf(tr, 2));
    const totalRow = rootEl.querySelector('tr.bodyfig__table-total');
    check('部位表有合计行', totalRow !== null, `实际：${text().slice(0, 200)}`);
    if (totalRow) {
      check(
        '合计行的占比是 100%',
        (cellsOf(totalRow)[3] ?? '') === '100%',
        `实际：${cellsOf(totalRow)[3] ?? ''}`,
      );
      // 每行都做过四舍五入，9 行最多差 ±4.5
      const rowSum = withVolume.reduce((n, r) => n + kgOf(r), 0);
      check(
        '合计行等于各行之和（守卫：占比的分母就是它）',
        Math.abs(rowSum - kgOf(totalRow)) <= 4.5,
        `各行合计 ${rowSum} vs 合计行 ${kgOf(totalRow)}`,
      );
    }
    check(
      '说明了兼练按半份算，所以合计大于总容量',
      has('合计') && has('大于上面的「总容量」'),
      `实际：${text().slice(0, 260)}`,
    );
    // 「总容量」和合计行都是容量、都带 kg，但分母不同：前者是举起来的重量，
    // 后者是各部位分摊到的负荷。把总容量那一格写回 totalVolume 的话，
    // 这一屏就会出现两个相等的「容量」而说明文字还写着「大于」——
    // 夹具里每个动作都带兼练肌群，所以正常情况必然严格小于
    if (totalRow) {
      const vol = parseFloat(statValue('总容量').replace(/[^\d.]/g, ''));
      check(
        '总容量用的是原始训练量（比合计行小）',
        Number.isFinite(vol) && vol < kgOf(totalRow),
        `总容量 ${statValue('总容量')} vs 合计行 ${kgOf(totalRow)}`,
      );
    }

    const bars12 = barCount();
    check('每周容量画了柱子', bars12 > 0, `柱子数：${bars12}`);
    await clickSeg('4 周');
    const bars4 = barCount();
    check('4 周的柱子比 12 周少', bars4 < bars12, `4 周 ${bars4} 根 / 12 周 ${bars12} 根`);
    await clickSeg('全部');
    check('全部也能画出柱子', barCount() > 0);
    await clickSeg('12 周');
    eq('切回 12 周后柱子数复原', barCount(), bars12);
  });

  console.log('\n▸ 目标页');
  await step('目标页', async () => {
    await clickTab('目标');
    check('显示目标值', has('→ 73'), `实际：${text().slice(0, 140)}`);
    check('显示还差多少', has('还差'));
  });

  console.log('\n▸ 身体页');
  await step('身体页', async () => {
    await clickTab('身体');
    // 进身体页第一眼要看到「现在是多少」：体重、体脂率、BMI、身高四块都在最上面
    check('顶部有「最新数据」区块', has('最新数据'), `实际：${text().slice(0, 200)}`);
    check('显示最新体重', has('71.2'));
    check('有 BMI 卡片', has('BMI'));
    check('身高也在首屏', has('身高') && has('只需要填一次'), `实际：${text().slice(0, 240)}`);
    check(
      '身高未填时标出缺口而不是藏起来',
      rootEl.querySelector('.screen .card')?.textContent?.includes('填了身高才能算') === true,
    );
    check('图表两条序列都有图例', has('7 日平均') && has('每日体重'));
    check('折线图渲染了矢量图元', rootEl.querySelectorAll('.screen svg path').length > 0);
    await click('看表格');
    check('表格视图可切换', has('体脂'), `实际：${text().slice(0, 140)}`);

    // 体重记录默认只列最近 7 条。记满一年就是 365 行，把页面底下拖成一条
    // 没有信息量的长尾巴 —— 而这一段的任务只是「我最近记下了什么」
    const recordRows = (): string[] =>
      [...rootEl.querySelectorAll('[aria-label$="的身体数据"]')].map(
        (n) => n.getAttribute('aria-label') ?? '',
      );
    const metricCount = (await listBodyMetrics()).length;
    check(`夹具里有超过 7 条体重记录（${metricCount} 条）`, metricCount > 7);
    check('默认只列最近 7 条', recordRows().length === 7, `实际 ${recordRows().length} 行`);
    check(
      '折叠时更早的记录根本不渲染',
      !recordRows().some((l) => l.includes('2026-08-01')),
      recordRows().join(' | '),
    );
    await clickExactButton(`全部 ${metricCount} 条`);
    check(
      '展开后全部都在',
      recordRows().length === metricCount,
      `实际 ${recordRows().length} 行`,
    );
    check('展开后给出了收起入口', has('只显示最近 7 条'));
    await clickExactButton('只显示最近 7 条');
    check('收起后回到 7 条', recordRows().length === 7, `实际 ${recordRows().length} 行`);
  });

  console.log('\n▸ 身体指标：每日记录弹层');
  await step('身体指标录入', async () => {
    await clickTab('身体');
    // 这一块必须独立于体重存在 —— 只记握力、还没记过体重的人也得看得见自己的数据
    check('身体页有「其他指标」区块', has('其他指标'), `实际：${text().slice(0, 200)}`);
    check('默认已加入的最大握力在列', has('最大握力'), `实际：${text().slice(0, 200)}`);
    check('身体页有指标库入口', has('指标库'));

    await clickExactButton('记录');
    check('记录弹层打开了', dialogOpen());
    check('弹层里有身高的输入框', rootEl.querySelector('input[aria-label="身高"]') !== null);
    check(
      '弹层里有左右手两个输入框',
      rootEl.querySelector('input[aria-label="最大握力 左手"]') !== null &&
        rootEl.querySelector('input[aria-label="最大握力 右手"]') !== null,
    );

    await typeInto('最大握力 左手', '52.5');
    await typeInto('最大握力 右手', '55');
    await clickDialogButton('保存');
    check('保存后弹层关闭', !dialogOpen());
    check('身体页显示刚记的握力', has('左手 52.5 · 右手 55.0 kg'), `实际：${text().slice(0, 240)}`);

    // 只记了握力的那天不该凭空多出一条空体重记录 —— 那会让「那天到底称没称」说不清
    const rows = await listBodyMetrics();
    check(
      '没为握力造出一条空体重记录',
      !rows.some((m) => m.date === todayStr()),
      `今天多出了 ${rows.filter((m) => m.date === todayStr()).length} 条`,
    );
    check('握力落库了', (await listMeasures()).length === 1);

    // 再记一次体重和身高：BMI 应该由身高和体重实时算出来
    await clickExactButton('记录');
    check('重开弹层带出了刚才的握力', (rootEl.querySelector('input[aria-label="最大握力 左手"]') as HTMLInputElement)?.value === '52.5');
    await typeInto('体重', '71.5');
    await typeInto('身高', '175');
    await clickDialogButton('保存');
    check('BMI 出现了', has('BMI'));
    check('BMI 随身高体重算出', has('23.3'), `实际：${text().slice(0, 240)}`);
    check('身高存进了设置', !has('设置身高以计算 BMI'), '仍然提示未设身高');
    // textContent 把相邻元素直接拼起来，中间没有空格 —— 断言得按实际的串写
    check('最新数据里显示了身高', has('身高175cm'), `实际：${text().slice(0, 260)}`);
    check('最新数据里显示了刚记的体重', has('体重71.5kg'), `实际：${text().slice(0, 260)}`);
    // 今天这条没填体脂，但 09/20 填过 —— 体脂率要回溯到自己最近有值的那天，
    // 不能被今天这条只填了体重的记录盖成「—」
    //
    // 相对天数**不能写死**。这里原先写的是「3天前」：9/23 那天确实对，跨过午夜就变成
    // 「4天前」而挂掉 —— 种子数据（:413-415）用的是固定日期，标签却随运行当天变。
    // 期望值改成由 humanDay 现算（它的契约由 smoke 套件单独钉着），于是这条断言
    // 专心守「回溯到了 09/20 那一天」这件事，而那才是它真正要验的。
    check(
      '体脂率回溯到最近一次实测',
      has(`体脂率17%${humanDay('2026-09-20')}`),
      `实际：${text().slice(0, 260)}`,
    );
    check('BMI 用最新体重算', has('BMI23.3'), `实际：${text().slice(0, 260)}`);

    // 其他指标要紧跟最新数据。原来是整页最底下一块，得滚过趋势图和记录列表才看得见
    const sections = text();
    check(
      '「其他指标」排在「体重趋势」前面',
      sections.indexOf('其他指标') > -1 &&
        sections.indexOf('其他指标') < sections.indexOf('体重趋势'),
      `其他指标@${sections.indexOf('其他指标')}，体重趋势@${sections.indexOf('体重趋势')}`,
    );
  });

  console.log('\n▸ 指标库');
  await step('指标库', async () => {
    await click('指标库');
    check('进入指标库', headerTitle() === '指标库', `实际落在「${headerTitle()}」`);
    check('列出了内置指标', has('最大握力') && has('静息心率') && has('血脂四项'));
    check(
      '内置指标一共 14 项',
      rootEl.querySelectorAll('.row').length === 14,
      `实际 ${rootEl.querySelectorAll('.row').length} 行`,
    );
    check('顶部标出已加入每日记录的项数', has('1 项加入每日记录'), `实际：${text().slice(0, 160)}`);

    // 从库里把静息心率加进每日记录
    check('静息心率默认没进每日记录', has('＋ 每日'));
    await clickRowAction('静息心率', '＋ 每日');
    check('加入后按钮变成已加入', has('2 项加入每日记录'), `实际：${text().slice(0, 160)}`);

    // 弹层开在哪一天，是这一页最容易搞错的地方：日期是这份数据的主键之一
    // （唯一索引 [typeId+date]），开错一天就是把另一天的值改掉。
    //
    // 拿静息心率来验，不是最大握力：握力最新那条就是今天，而「打开今天」和
    // 「打开最新一条」在今天重合，开错了也看不出来 —— 变异测试里这条断言真的
    // 空过了。静息心率只在这一天量过，两个日期分得开。
    const restingHr = (await listMeasureTypes(true)).find((t) => t.label === '静息心率')!;
    await upsertMeasure('2026-08-15', restingHr.id, { value: 58 });
    const dialogDate = (): string =>
      (rootEl.querySelector('[role="dialog"] input[type="date"]') as HTMLInputElement | null)
        ?.value ?? '(没有日期框)';

    await clickAria('查看 静息心率');
    check('进入静息心率详情', headerTitle() === '静息心率', `实际落在「${headerTitle()}」`);
    await clickExactButton('记录');
    check(
      '「记录」打开的是今天，不是上次那天',
      dialogDate() === todayStr(),
      `库里的最新一条是 2026-08-15，弹层却开在 ${dialogDate()}`,
    );
    await clickDialogButton('关闭');

    await clickAria('修改 2026-08-15 的记录');
    check(
      '点历史里的一行，打开的就是那一天',
      dialogDate() === '2026-08-15',
      `点的是 2026-08-15，开在 ${dialogDate()}`,
    );
    await clickDialogButton('关闭');
    await click('‹');
    check('从静息心率退回指标库', headerTitle() === '指标库', `实际落在「${headerTitle()}」`);

    // 自建指标：用户以后想加什么就得能加什么，这是这套模型存在的理由
    await clickExactButton('新建');
    check('弹出新建指标的弹层', dialogOpen());
    await typeInto('指标名称', '颈围');
    await typeInto('单位', 'cm');
    await clickDialogButton('2 项');
    await typeInto('第 1 项名称', '放松');
    await typeInto('第 2 项名称', '用力');
    await clickDialogButton('保存');
    check('新建后弹层关闭', !dialogOpen());
    check('自建指标出现在库里', has('颈围'), `实际：${text().slice(0, 240)}`);
    check('自建指标落在围度分类下', has('围度'));
    check(
      '自建指标默认不进每日记录',
      has('2 项加入每日记录'),
      `实际：${text().slice(0, 160)}`,
    );
    check(
      '新建的是 15 项',
      rootEl.querySelectorAll('.row').length === 15,
      `实际 ${rootEl.querySelectorAll('.row').length} 行`,
    );

    // 给最大握力再补一天历史：只有今天一个点时，「趋势」图是一条画不出来的单点
    const gripType = (await listMeasureTypes(true)).find((t) => t.label === '最大握力')!;
    await upsertMeasure('2026-08-15', gripType.id, { left: 44, right: 49 });

    // 进最大握力详情：曲线必须真的画出来
    await clickAria('查看 最大握力');
    check('进入指标详情', headerTitle() === '最大握力', `实际落在「${headerTitle()}」`);
    check('详情页显示最新值', has('52.5') && has('55'), `实际：${text().slice(0, 240)}`);
    check('趋势图画出了线', rootEl.querySelectorAll('.screen svg path').length > 0);
    check('两个分项各有一条线', rootEl.querySelectorAll('.screen svg path').length === 2);
    check('多分项给了图例', has('左手') && has('右手'));
    await click('看表格');
    check('详情页表格可切换', has('日期'), `实际：${text().slice(0, 240)}`);

    await click('‹');
    check('返回落在指标库', headerTitle() === '指标库', `实际落在「${headerTitle()}」`);
    await click('‹');
    check('再返回落在身体页', headerTitle() === '身体', `实际落在「${headerTitle()}」`);

    // 新加入的指标要出现在每日记录弹层里
    await clickExactButton('记录');
    check(
      '刚加入的指标出现在记录弹层里',
      rootEl.querySelector('input[aria-label="静息心率"]') !== null,
    );
    await clickDialogButton('关闭');
  });

  console.log('\n▸ 自动计算指标');
  await step('自动计算指标', async () => {
    const src = await createMeasureType({
      label: '晨间握力',
      unit: 'kg',
      category: 'training',
      decimals: 1,
      componentLabels: ['左手', '右手'],
    });
    await upsertMeasure('2026-08-10', src.id, { c1: 60, c2: 62 });
    await upsertMeasure('2026-08-20', src.id, { c1: 64, c2: 61 });
    const res = await createDerivedMeasureType({
      label: '历史最大握力',
      sourceTypeId: src.id,
      agg: 'max',
    });
    check('自动计算指标创建成功', res.ok, res.ok ? undefined : res.error);

    // 身体页：「其他指标」里要出现，而且是现算的值
    await waitFor(() => has('历史最大握力'));
    check('身体页列出了自动计算指标', has('历史最大握力'), text().slice(0, 300));
    check('身体页显示现算的最大值', has('左手 64.0 · 右手 62.0 kg'), text().slice(0, 400));

    // ── 长按拖动排序 ──
    // jsdom 没有布局，getBoundingClientRect 一律返回 0，排序目标位置永远
    // 算不出来。这里按 DOM 顺序伪造一份等高的行布局 —— 测的是拖拽逻辑本身
    // （长按 → 提起 → 移动 → 落库），不是浏览器怎么排版
    const reorderRows = [
      ...rootEl.querySelectorAll<HTMLElement>('.reorderable [data-reorder-id]'),
    ];
    eq('身体页把每个可排序指标都标了出来', reorderRows.length, 3);
    check('给出了长按排序的提示', has('长按拖动排序'));
    const orderedBefore = reorderRows.map((r) => r.dataset.reorderId ?? '');
    const fullOrderBefore = (await listMeasureTypes(true)).map((t) => t.id);

    const originalRect = dom.window.Element.prototype.getBoundingClientRect;
    dom.window.Element.prototype.getBoundingClientRect = function (this: Element) {
      const i = reorderRows.indexOf(this as HTMLElement);
      if (i < 0) return originalRect.call(this);
      const top = 200 + i * 56;
      return {
        top,
        bottom: top + 56,
        height: 56,
        y: top,
        left: 0,
        right: 320,
        width: 320,
        x: 0,
        toJSON: () => ({}),
      } as DOMRect;
    };
    const touchEvent = (type: string, y: number, touches: unknown[]) => {
      const ev = new dom.window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'touches', { value: touches });
      return ev;
    };
    try {
      reorderRows[0]!.dispatchEvent(
        touchEvent('touchstart', 228, [{ identifier: 11, clientX: 40, clientY: 228 }]),
      );
      await act(async () => {
        // 长按阈值是 420ms，这里等它真的触发
        await new Promise((r) => setTimeout(r, 500));
      });
      check(
        '按住约半秒后那一行被提起来',
        reorderRows[0]!.style.transform.includes('translateY'),
        `实际样式：${reorderRows[0]!.getAttribute('style') ?? '(空)'}`,
      );
      reorderRows[0]!.dispatchEvent(
        touchEvent('touchmove', 400, [{ identifier: 11, clientX: 40, clientY: 400 }]),
      );
      await act(async () => {});
      check(
        '拖动时其余行给它让位',
        reorderRows[1]!.style.transform.includes('translateY'),
        `实际样式：${reorderRows[1]!.getAttribute('style') ?? '(空)'}`,
      );
      reorderRows[0]!.dispatchEvent(touchEvent('touchend', 400, []));
      await act(async () => {});
      await settle();

      const expectedOrder = [orderedBefore[1], orderedBefore[2], orderedBefore[0]];
      const orderLanded = await waitForAsync(async () => {
        const list = (await listMeasureTypes()).filter((t) => orderedBefore.includes(t.id));
        return list.map((t) => t.id).join(',') === expectedOrder.join(',');
      });
      check(
        '松手后新顺序落库',
        orderLanded,
        `期望 ${expectedOrder.join(',')}，库里 ${(await listMeasureTypes())
          .filter((t) => orderedBefore.includes(t.id))
          .map((t) => t.id)
          .join(',')}`,
      );
      const domOrder = [
        ...rootEl.querySelectorAll<HTMLElement>('.reorderable [data-reorder-id]'),
      ].map((n) => n.dataset.reorderId ?? '');
      eq('界面跟着换了顺序', domOrder.join(','), expectedOrder.join(','));

      // 还原顺序，后面的用例仍按原来的顺序看
      await setMeasureTypeOrder(fullOrderBefore);
      await settle();

      // ── 往上拖：空位不能提前一整格 ──
      // 以前取的是「中心点已经越过的那一格」，往上拖时第一帧就越过了自己那一格，
      // 手指才动 10px 空位就跳上去一行，越拖越领先 —— 真机上看着就是空位跑得
      // 比行快。现在按「离手指最近的一格」算，过半才换位。
      const upStart = 200 + 1 * 56 + 28; // 第二行的中心
      const keySecond = { identifier: 12, clientX: 40, clientY: upStart };
      reorderRows[1]!.dispatchEvent(touchEvent('touchstart', upStart, [keySecond]));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 500));
      });
      check(
        '按住第二行也能提起来',
        reorderRows[1]!.style.transform.includes('translateY'),
        `实际样式：${reorderRows[1]!.getAttribute('style') ?? '(空)'}`,
      );
      reorderRows[1]!.dispatchEvent(
        touchEvent('touchmove', upStart - 10, [
          { identifier: 12, clientX: 40, clientY: upStart - 10 },
        ]),
      );
      await act(async () => {});
      check(
        '往上挪 10px 时上一行不让位',
        !reorderRows[0]!.style.transform.includes('translateY'),
        `实际样式：${reorderRows[0]!.getAttribute('style') ?? '(空)'}`,
      );
      check(
        '被拖那一行 1:1 跟手',
        reorderRows[1]!.style.transform.includes('translateY(-10'),
        `实际样式：${reorderRows[1]!.getAttribute('style') ?? '(空)'}`,
      );
      // 228 与 284 的中点是 256，过了中线才换格
      reorderRows[1]!.dispatchEvent(
        touchEvent('touchmove', 240, [{ identifier: 12, clientX: 40, clientY: 240 }]),
      );
      await act(async () => {});
      check(
        '越过中线后上一行才让位',
        reorderRows[0]!.style.transform.includes('translateY('),
        `实际样式：${reorderRows[0]!.getAttribute('style') ?? '(空)'}`,
      );
      reorderRows[1]!.dispatchEvent(touchEvent('touchend', 240, []));
      await act(async () => {});
      await settle();
      const upExpected = [orderedBefore[1], orderedBefore[0], orderedBefore[2]];
      const upLanded = await waitForAsync(async () => {
        const list = (await listMeasureTypes()).filter((t) => orderedBefore.includes(t.id));
        return list.map((t) => t.id).join(',') === upExpected.join(',');
      });
      check(
        '往上拖也落库',
        upLanded,
        `期望 ${upExpected.join(',')}，库里 ${(await listMeasureTypes())
          .filter((t) => orderedBefore.includes(t.id))
          .map((t) => t.id)
          .join(',')}`,
      );
      await setMeasureTypeOrder(fullOrderBefore);
      await settle();
    } finally {
      dom.window.Element.prototype.getBoundingClientRect = originalRect;
    }
    const bodyRow = [...rootEl.querySelectorAll('.row')].find((r) =>
      r.textContent?.includes('历史最大握力'),
    );
    check('身体页那一行带「计算」标记', bodyRow?.textContent?.includes('计算') ?? false);

    // 指标库：同样的行，但没有「＋ 每日」开关
    await click('指标库');
    await waitFor(() => has('历史最大握力'));
    const libRow = [...rootEl.querySelectorAll('.row')].find((r) =>
      r.textContent?.includes('历史最大握力'),
    );
    check('指标库那一行带「计算」标记', libRow?.textContent?.includes('计算') ?? false);
    check(
      '自动计算指标没有「加入每日记录」按钮',
      libRow?.querySelector('button[aria-label^="加入每日记录"]') == null,
    );

    // 详情页：算法 + 来源 + 不能手输
    await clickAria('查看 历史最大握力');
    check('进入自动计算指标详情', headerTitle() === '历史最大握力', `实际「${headerTitle()}」`);
    check('详情页显示两个分项的最大值', has('64.0') && has('62.0'), text().slice(0, 300));
    check('详情页写出算法与来源', has('全历史最大值') && has('来自「晨间握力」'), text().slice(0, 400));
    check('详情页说明不能手动填写', has('不能手动填写'), text().slice(0, 400));
    check(
      '详情页没有「记录」入口',
      ![...rootEl.querySelectorAll('.header button')].some((b) => b.textContent === '记录'),
      text().slice(0, 200),
    );

    // 换算法：编辑弹层里选平均值，存完详情页跟着变
    await clickExactButton('编辑');
    check('编辑弹层里有「计算方式」', dialogOpen() && has('计算方式'));
    await clickDialogButton('全历史平均值');
    await clickDialogButton('保存');
    const meanShown = await waitFor(() => has('全历史平均值'), 1500);
    check('换算法后详情页跟着变', meanShown, text().slice(0, 400));
    check('平均值按全部记录算', has('62.0') && has('61.5'), text().slice(0, 400));
    eq(
      '算法落库',
      (await listMeasureTypes(true)).find((t) => t.label === '历史最大握力')?.derived?.agg,
      'mean',
    );

    await click('‹');
    check('返回指标库', headerTitle() === '指标库', `实际「${headerTitle()}」`);
    await click('‹');
    check('再返回落在身体页', headerTitle() === '身体', `实际「${headerTitle()}」`);
    await waitFor(() => has('62.0'), 1500);
    check('身体页的值也跟着算法换成了平均', has('左手 62.0 · 右手 61.5 kg'), text().slice(0, 400));
  });

  console.log('\n▸ 历史数据：单项编辑');
  await step('历史数据单项编辑', async () => {
    // 用户报的原始问题：更新一条历史握力，却必须先填上那天的体重体脂。
    // 根因是那时候点历史行开的是「一整天」的表单 —— 它保存时会把整天重写一遍，
    // 改日期还会把数据从原来那天搬走。现在点历史行开的是**单项**弹层。
    const gripType = (await listMeasureTypes(true)).find((t) => t.label === '最大握力')!;
    const hrType = (await listMeasureTypes(true)).find((t) => t.label === '静息心率')!;
    // 2026-08-15 有握力和静息心率，独独没有体重。补一条体重 ——
    // 「只改握力」得有个同一天的体重摆在旁边，才验得出它没被动过
    await upsertBodyMetric('2026-08-15', { weightKg: 73.3, bodyFatPct: 19.9 });

    const bodyOn = async (d: string) => (await listBodyMetrics()).find((m) => m.date === d);
    const measureOn = async (typeId: string, d: string) =>
      (await listMeasures()).find((m) => m.typeId === typeId && m.date === d);

    /** 弹层里每个输入框的 aria-label，按 DOM 顺序。空数组 = 弹层还没渲染出来 */
    const dialogInputs = (): string[] =>
      [...rootEl.querySelectorAll('[role="dialog"] input')].map(
        (n) => n.getAttribute('aria-label') ?? '(无名)',
      );
    /** 弹层里某个框当前的值。框不在（换日期的重挂载间隙）时是 undefined，不是空串 */
    const dialogValue = (label: string): string | undefined =>
      (
        rootEl.querySelector(`[role="dialog"] input[aria-label="${label}"]`) as HTMLInputElement | null
      )?.value;
    /** 弹层里的「保存」是不是禁用的 */
    const saveDisabled = (): boolean =>
      [...rootEl.querySelectorAll('[role="dialog"] button')].some(
        (b) => (b.textContent ?? '').trim() === '保存' && (b as HTMLButtonElement).disabled,
      );
    /** 体重记录默认只列最近 7 条。要更早的日子先展开。已经在展开态就什么也不做 */
    const showAllBodyRows = async () => {
      const n = (await listBodyMetrics()).length;
      const btn = [...rootEl.querySelectorAll('button')].find(
        (b) => (b.textContent ?? '').trim() === `全部 ${n} 条`,
      );
      if (!btn) return;
      await act(async () => {
        btn.click();
      });
      await settle();
    };

    // ── ① 点一条历史握力，弹层里只有握力 ──
    await click('指标库');
    check('从身体页回到指标库', headerTitle() === '指标库', `实际落在「${headerTitle()}」`);
    await clickAria('查看 最大握力');
    check('进入最大握力详情', headerTitle() === '最大握力', `实际落在「${headerTitle()}」`);
    await clickAria('修改 2026-08-15 的记录');
    check('点历史行打开的是弹层', dialogOpen());
    check('弹层标题说清了改的是哪一项', has('记录最大握力'), `实际：${text().slice(0, 160)}`);
    check(
      '弹层里没有体重、体脂率、身高',
      !['体重', '体脂率', '身高'].some((l) => dialogInputs().includes(l)),
      dialogInputs().join(' | '),
    );
    check(
      '弹层里只有日期和握力那两个框',
      dialogInputs().length === 3 &&
        dialogInputs().includes('最大握力 左手') &&
        dialogInputs().includes('最大握力 右手'),
      dialogInputs().join(' | '),
    );
    check(
      '左手回填的是那一天的值，不是今天那条',
      dialogValue('最大握力 左手') === '44',
      `实际 ${String(dialogValue('最大握力 左手'))}`,
    );

    // ── ② 只改右手：左手、同一天的体重、同一天的其他指标都不许动 ──
    const bodyBefore = await bodyOn('2026-08-15');
    await typeInto('最大握力 右手', '51');
    await clickDialogButton('保存');
    check('保存后弹层关闭', !dialogOpen());
    check(
      '右手改成了 51',
      await waitForAsync(
        async () => (await measureOn(gripType.id, '2026-08-15'))?.values.right === 51,
      ),
      JSON.stringify((await measureOn(gripType.id, '2026-08-15'))?.values),
    );
    const gripAfter = await measureOn(gripType.id, '2026-08-15');
    check('左手没被抹掉', gripAfter?.values.left === 44, JSON.stringify(gripAfter?.values));
    const bodyAfter = await bodyOn('2026-08-15');
    check(
      '那天的体重体脂一个字没动',
      bodyAfter?.weightKg === bodyBefore?.weightKg && bodyAfter?.bodyFatPct === bodyBefore?.bodyFatPct,
      `之前 ${bodyBefore?.weightKg}/${bodyBefore?.bodyFatPct}，之后 ${bodyAfter?.weightKg}/${bodyAfter?.bodyFatPct}`,
    );
    check(
      '那天的静息心率也没被动',
      (await measureOn(hrType.id, '2026-08-15'))?.values.value === 58,
      JSON.stringify((await measureOn(hrType.id, '2026-08-15'))?.values),
    );

    // ── ③ 全空不给保存：清空这件事归「删除」，两条路各有各的名字 ──
    await clickAria('修改 2026-08-15 的记录');
    check(
      '重开弹层带出了刚改的 51',
      dialogValue('最大握力 右手') === '51',
      `实际 ${String(dialogValue('最大握力 右手'))}`,
    );
    check(
      '那天本来有记录，所以给删除按钮',
      [...rootEl.querySelectorAll('[role="dialog"] button')].some(
        (b) => (b.textContent ?? '').trim() === '删除',
      ),
    );
    await typeInto('最大握力 左手', '');
    await typeInto('最大握力 右手', '');
    check(
      '两个框都空着时保存是禁用的',
      saveDisabled(),
      `实际 ${saveDisabled() ? '禁用' : '可点'}（若可点，说明清空+保存会变成一次静默删除）`,
    );
    await clickDialogButton('关闭');

    // ── ④ 体重行只管体重 ──
    await click('‹');
    await click('‹');
    check('退回身体页', headerTitle() === '身体', `实际落在「${headerTitle()}」`);
    await showAllBodyRows();
    await clickAria('修改 2026-08-15 的身体数据');
    check('体重行的弹层打开了', dialogOpen());
    check('弹层标题是「记录体重体脂」', has('记录体重体脂'), `实际：${text().slice(0, 160)}`);
    check(
      '弹层里只有日期、体重、体脂率',
      dialogInputs().length === 3 &&
        dialogInputs().includes('体重') &&
        dialogInputs().includes('体脂率') &&
        dialogInputs().includes('日期'),
      dialogInputs().join(' | '),
    );
    check(
      '弹层里没有握力的框',
      !dialogInputs().some((l) => l.includes('最大握力')),
      dialogInputs().join(' | '),
    );
    check('体重回填的是那天那条', dialogValue('体重') === '73.3', `实际 ${String(dialogValue('体重'))}`);
    const gripBefore2 = await measureOn(gripType.id, '2026-08-15');
    await typeInto('体重', '73.8');
    await clickDialogButton('保存');
    check(
      '体重改成了 73.8',
      await waitForAsync(async () => (await bodyOn('2026-08-15'))?.weightKg === 73.8),
      `实际 ${String((await bodyOn('2026-08-15'))?.weightKg)}`,
    );
    check(
      '同一天的握力没被动',
      (await measureOn(gripType.id, '2026-08-15'))?.values.left === gripBefore2?.values.left &&
        (await measureOn(gripType.id, '2026-08-15'))?.values.right === gripBefore2?.values.right,
      `之前 ${JSON.stringify(gripBefore2?.values)}，之后 ${JSON.stringify((await measureOn(gripType.id, '2026-08-15'))?.values)}`,
    );
    check(
      '没被顺手写掉的体脂率还在',
      (await bodyOn('2026-08-15'))?.bodyFatPct === 19.9,
      `实际 ${String((await bodyOn('2026-08-15'))?.bodyFatPct)}`,
    );

    // ── ⑤ 整日表单：改日期不是搬家（用户报的那条 bug 的直接回归）──
    await clickExactButton('记录');
    check('整日弹层打开了', dialogOpen());
    check('整日弹层里仍然有身高', dialogInputs().includes('身高'), dialogInputs().join(' | '));
    check(
      '整日弹层里仍然有每个已追踪指标',
      dialogInputs().includes('最大握力 左手') &&
        dialogInputs().includes('最大握力 右手') &&
        dialogInputs().includes('静息心率'),
      dialogInputs().join(' | '),
    );
    check(
      '整日弹层回填了今天的体重',
      dialogValue('体重') === '71.5',
      `实际 ${String(dialogValue('体重'))}`,
    );
    const todayBodyBefore = await bodyOn(todayStr());
    const todayGripBefore = await measureOn(gripType.id, todayStr());

    await typeInto('日期', '2026-08-24');
    // 这一条同时锁住那个坑：useLiveQuery 换 deps 不会把结果重置成 undefined，
    // 所以「弹层自己拿着日期、同一个实例接着渲染」的写法会把上一天的值填进来
    check(
      '换到空白日后体重框自己清空了，不是还留着上一天的值',
      await waitFor(() => dialogValue('体重') === ''),
      `实际 ${String(dialogValue('体重'))}`,
    );
    check(
      '握力框也清空了',
      dialogValue('最大握力 右手') === '',
      `实际 ${String(dialogValue('最大握力 右手'))}`,
    );
    await typeInto('体重', '74.4');
    await clickDialogButton('保存');
    check('整日弹层保存后关闭', !dialogOpen());
    check(
      '新日期拿到了新值',
      await waitForAsync(async () => (await bodyOn('2026-08-24'))?.weightKg === 74.4),
      `实际 ${String((await bodyOn('2026-08-24'))?.weightKg)}`,
    );
    const todayBodyAfter = await bodyOn(todayStr());
    const todayGripAfter = await measureOn(gripType.id, todayStr());
    check(
      '原来那天的体重一条不少，字段也没变',
      todayBodyAfter?.weightKg === todayBodyBefore?.weightKg &&
        todayBodyAfter?.bodyFatPct === todayBodyBefore?.bodyFatPct,
      `之前 ${todayBodyBefore?.weightKg}/${todayBodyBefore?.bodyFatPct}，之后 ${todayBodyAfter?.weightKg}/${todayBodyAfter?.bodyFatPct}`,
    );
    check(
      '原来那天的握力也一条不少',
      todayGripAfter?.values.left === todayGripBefore?.values.left &&
        todayGripAfter?.values.right === todayGripBefore?.values.right,
      `之前 ${JSON.stringify(todayGripBefore?.values)}，之后 ${JSON.stringify(todayGripAfter?.values)}`,
    );

    // ── ⑥ 单项弹层改日期同理：换一天 = 换一个编辑对象 ──
    await showAllBodyRows();
    await clickAria('修改 2026-08-24 的身体数据');
    check('打开 08-24 那条', dialogValue('体重') === '74.4', `实际 ${String(dialogValue('体重'))}`);
    await typeInto('日期', '2026-08-25');
    check(
      '换到空白日后框已清空',
      await waitFor(() => dialogValue('体重') === ''),
      `实际 ${String(dialogValue('体重'))}`,
    );
    await typeInto('体重', '75.1');
    await clickDialogButton('保存');
    check(
      '新日期拿到了 75.1',
      await waitForAsync(async () => (await bodyOn('2026-08-25'))?.weightKg === 75.1),
      `实际 ${String((await bodyOn('2026-08-25'))?.weightKg)}`,
    );
    check(
      '原来那天（08-24）那条原封不动',
      (await bodyOn('2026-08-24'))?.weightKg === 74.4,
      `实际 ${String((await bodyOn('2026-08-24'))?.weightKg)}`,
    );

    // ── ⑦ 已归档的指标也要能改历史 ──
    // 归档只是「不再每天记」，不是「以前的记录不能改」。而默认那档查询会把归档的排除掉，
    // 换单项弹层之前，这条路径靠一个 focusTypeId 硬塞进来才走得通
    await click('指标库');
    await clickAria('查看 静息心率');
    check('进入静息心率详情', headerTitle() === '静息心率', `实际落在「${headerTitle()}」`);
    await clickExactButton('归档这个指标');
    check('归档后详情页标出已归档', has('已归档'), `实际：${text().slice(0, 200)}`);
    await click('‹');
    await clickExactButton('查看已归档（1）');
    await clickAria('查看 静息心率');
    await clickAria('修改 2026-08-15 的记录');
    check('归档指标的历史行也能打开弹层', dialogOpen());
    check(
      '弹层里是静息心率那个框，也没有体重',
      dialogInputs().includes('静息心率') && !dialogInputs().includes('体重'),
      dialogInputs().join(' | '),
    );
    check(
      '回填了那天的 58',
      dialogValue('静息心率') === '58',
      `实际 ${String(dialogValue('静息心率'))}`,
    );
    await clickDialogButton('关闭');
    // 归档是全局状态，用完必须还原 —— 后面每一节都在同一份库上接着跑
    await clickExactButton('取消归档');
    check('取消归档后又能归档了', has('归档这个指标'), `实际：${text().slice(0, 200)}`);
    await click('‹');
    await click('‹');
    check('退回身体页', headerTitle() === '身体', `实际落在「${headerTitle()}」`);
  });

  console.log('\n▸ 皮褶体脂计算器');
  await step('皮褶体脂计算器', async () => {
    // 用户在手机上建的就是「一个指标、三个分项（胸/腹/腿、mm）」，照那个形状造一份。
    // 年龄不写死：出生日期固定，年龄随运行当天变，期望值必须由 ageOn 现算
    const caliperType = await createMeasureType({
      label: '皮脂钳',
      unit: 'mm',
      category: 'other',
      decimals: 0,
      componentLabels: ['胸', '腹', '腿'],
    });
    const birthday = '1999-03-02';
    await updateSettings({ birthday, sex: 'male' });
    const age = ageOn(birthday, new Date())!;
    const expected = caliperBodyFat([5, 8, 9], age, 'male')!;
    const expectText = `≈ ${expected.toFixed(1)}%`;

    await clickTab('身体');
    await clickExactButton('记录');
    const blockOk = await waitFor(
      () => rootEl.querySelector('input[aria-label="皮脂钳 胸"]') !== null,
    );
    check('每日记录里有皮褶三处', blockOk, text().slice(-400));
    check(
      '三处输入框按男性部位命名',
      ['胸', '腹', '大腿'].every(
        (s) => rootEl.querySelector(`input[aria-label="皮脂钳 ${s}"]`) !== null,
      ),
    );
    check('不满三处时不给数字', !has(expectText));

    await typeInto('皮脂钳 胸', '5');
    await typeInto('皮脂钳 腹', '8');
    check('填两处时仍然不给数字', !has(expectText), text().slice(-200));
    await typeInto('皮脂钳 大腿', '9');
    const liveOk = await waitFor(() => has(expectText));
    check('三处填满就实时算出体脂率', liveOk, text().slice(-300));

    await clickDialogButton('保存');
    check('保存后弹层关闭', !dialogOpen());
    const saved = (await listMeasuresByType(caliperType.id)).find(
      (m) => m.date === todayStr(),
    );
    check(
      '三处读数一起落库',
      saved?.values.c1 === 5 && saved?.values.c2 === 8 && saved?.values.c3 === 9,
      JSON.stringify(saved?.values),
    );

    // 身体页：估算卡挂回来，值由库里那条记录现算
    check('身体页出现皮褶体脂卡', has('皮褶体脂（估算）'), text().slice(0, 400));
    check('身体页显示推算值', has(expectText), text().slice(0, 400));
    check(
      '卡上带日期和三处读数',
      has('胸 5 · 腹 8 · 大腿 9 mm'),
      text().slice(0, 400),
    );

    await click('怎么算的');
    const helpOk = await waitFor(() => has('皮褶体脂怎么算的'));
    check('计算说明打开了', helpOk, text().slice(-300));
    check(
      '说明里写全了公式与常数',
      has('1.10938') && has('495') && has('D − 450') && has('Jackson-Pollock'),
      text().slice(-800),
    );
    check('说明里强调单位是毫米', has('毫米'), text().slice(-600));
    check(
      '说明里用当前这组数演算了一遍',
      has('5 + 8 + 9 = 22 mm') && has(`${expected.toFixed(1)}%`),
      text().slice(-600),
    );
    await clickDialogButton('关闭');
    check('说明能关掉', !dialogOpen());

    // 缺性别/生日时给提示，不给假数字
    await act(async () => {
      await updateSettings({ sex: null });
    });
    await settle();
    check('缺性别时卡上给提示而不是数字', !has(expectText) && has('先在 设置 › 个人 填性别和生日'), text().slice(0, 500));
    check('提示旁边有「去设置」', has('去设置'));

    // 收尾：把资料清掉，别把性别/生日留给后面的用例（皮褶类型本身留着，不影响别的断言）
    await act(async () => {
      await updateSettings({ sex: 'male', birthday: null });
    });
    await settle();
  });

  console.log('\n▸ 进步页');
  await step('进步页', async () => {
    await clickTab('进步');
    check('进步页给出力量水平', has('三大项总和') && has('相对力量'), `实际：${text().slice(0, 200)}`);
    // 硬拉一组都没有，1RM 算不出来。这时候总和要写「—」并点名是哪一项缺，
    // 不能拿最大重量去凑 —— 一个由两种口径拼出来的数字比没有数字更糟
    check(
      '算不出的项要说明原因',
      has('硬拉还没有 12 次以内的记录'),
      `实际：${text().slice(0, 260)}`,
    );
    // 分母是「最近一次记的体重」，不是写死的某个值 —— 前面记过体重的
    // 那一步会改数，所以从库里现取一次来对，而不是钉一个数字
    const withWeight = (await listBodyMetrics()).filter((m) => (m.weightKg ?? 0) > 0);
    const bw = withWeight[withWeight.length - 1]?.weightKg;
    check(
      '相对力量用最近一次体重做分母',
      bw !== undefined && has(`体重 ${bw}kg`),
      `库里最近一次体重 ${String(bw)}kg，屏幕：${text().slice(0, 200)}`,
    );

    check('默认跟踪三大项', has('杠铃卧推') && has('杠铃深蹲') && has('硬拉'));
    check('有记录的动作显示估算 1RM', has('估算 1RM'), `实际：${text().slice(0, 260)}`);
    check('没记录的动作也留在列表里', has('还没有记录'));

    check('目标完成情况也在这页给出', has('目标完成情况') && has('增重到 73kg'));

    // ── 目标完成情况的筛选 ──
    // 默认「全部」：加筛选之前看到什么，现在还是什么。一进来就把东西藏掉
    // 不是筛选控件该做的事
    eq(
      '目标筛选默认停在「全部」',
      rootEl.querySelector('.seg__item--active')?.textContent?.trim(),
      '全部',
    );
    await clickSeg('进行中');
    check('「进行中」里能看到还没达成的目标', has('增重到 73kg'));
    await clickSeg('已达成');
    check(
      '「已达成」里不出现还没达成的目标',
      !has('增重到 73kg'),
      `实际：${text().slice(0, 300)}`,
    );
    check('空态说明数据到了会自动跳过来', has('不用去改状态'));

    // 手动标成已达成、但数据没到目标值的目标：两套口径都要认，
    // 否则用户标完状态，这一栏反而找不到它
    const markedGoal = await createGoal({
      title: '已结束的目标',
      metric: 'weight',
      exerciseId: null,
      startValue: 60,
      targetValue: 80,
      startDate: '2026-01-01',
      targetDate: '2026-06-01',
      direction: 'increase',
      status: 'achieved',
    });
    await act(async () => {});
    await settle();
    check('手动标为已达成的目标出现在「已达成」里', await waitFor(() => has('已结束的目标')));
    check('没有把进行中的目标混进「已达成」', !has('增重到 73kg'));
    await clickSeg('全部');
    check('「全部」同时列出两种', has('增重到 73kg') && has('已结束的目标'));

    // ── 点目标进趋势详情 ──
    await clickRow('增重到 73kg');
    check(
      '目标行打开的是趋势详情，而不是跳去目标标签页',
      // headerTitle() 会把空白折掉，期望值也得折
      headerTitle() === '增重到73kg',
      `实际落在「${headerTitle()}」`,
    );
    check('详情有目标期内趋势', has('目标期内趋势'));
    check('详情画出折线', rootEl.querySelectorAll('.screen svg path').length > 0);
    check('详情列出起点与趋势窗口', has('起点') && has('趋势窗口'));
    check('窗口从目标开始日算起', has('2026年9月1日'), `实际：${text().slice(0, 400)}`);
    // 窗口右端取「今天」和截止日里较早的一天。测试跑在截止日之前还是之后
    // 要都能过，不能把当前日期写死
    const windowEnd = todayStr() > '2026-12-01' ? '2026-12-01' : todayStr();
    const [wy, wm, wd] = windowEnd.split('-').map(Number);
    check(
      '窗口右端是今天和截止日里较早的那天',
      has(`${wy}年${wm}月${wd}日`),
      `库里今天 ${todayStr()}，屏幕：${text().slice(0, 400)}`,
    );
    check(
      todayStr() > '2026-12-01'
        ? '过了截止日时说明图只画到截止日'
        : '未到截止日时说明图会继续更新',
      todayStr() > '2026-12-01'
        ? has('图只画到截止日')
        : has('图从目标开始那天画到今天'),
      `实际：${text().slice(0, 400)}`,
    );
    await clickAria('返回');
    check('从趋势详情返回落在进步页', headerTitle() === '进步', `实际落在「${headerTitle()}」`);

    // 收尾：别把多出来的目标留给后面的用例
    await act(async () => {
      await deleteGoal(markedGoal.id);
    });
    await settle();
    // 容量和组数是「投入」，归历史/统计；留在这一页会把「练得多了但没变强」
    // 这个最该被看见的信号盖掉。这几条断言就是防它哪天又被搬回来
    check(
      '这一页不重复统计页的内容',
      !has('每周容量') && !has('总容量') && !has('本周'),
      `实际：${text().slice(0, 260)}`,
    );
    check('说明跟踪列表不进备份', has('不进备份'));

    // 跟踪列表可管理。默认三项 + 再加三个就到上限
    await clickExactButton('管理');
    check('打开动作选择器', dialogOpen());
    eq('选择器显示默认已选三项', pickerCountLabel(), '完成（3）');
    // 每次勾完都要等到底部那个数字真的跳上去再勾下一个。签名里的
    // `tracked.ids` 是上一次查询的结果，上一次写库还没回来就点下一个，
    // 新的一笔会盖掉上一笔 —— 界面停在 4 个，测试却一路绿到「完成（6）」
    for (const [name, n] of [
      ['引体向上', 4],
      ['杠铃划船', 5],
      ['站姿杠铃推举', 6],
    ] as const) {
      await clickDialogRow(name);
      const landed = await waitFor(() => pickerCountLabel() === `完成（${n}）`);
      check(
        `加上「${name}」后选中数到 ${n}`,
        landed,
        `停在 ${pickerCountLabel()}，期望 完成（${n}）`,
      );
    }

    // 到顶之后必须说一声。静默忽略的话用户看到的是「点了没反应」，
    // 只会以为界面卡了
    await clickDialogRow('哑铃侧平举');
    check('到上限后再勾会说明原因', has('最多跟踪 6 个动作'), `实际：${text().slice(0, 260)}`);
    eq('被拒的那一次没有加进去', pickerCountLabel(), '完成（6）');

    await clickDialogButton('完成（6）');
    check('关闭后新跟踪的动作出现在列表里', has('引体向上'), `实际：${text().slice(0, 260)}`);
  });

  console.log('\n▸ 目标：锁存与成就档案');
  await step('目标：锁存与成就档案', async () => {
    resetAchievementQueue();

    // 一条「降到 78kg」：05-02 达标，05-03 回弹到 78.4。这正是用户报的那种情况
    await upsertBodyMetric('2026-05-01', { weightKg: 79, bodyFatPct: null });
    await upsertBodyMetric('2026-05-02', { weightKg: 78, bodyFatPct: null });
    await upsertBodyMetric('2026-05-03', { weightKg: 78.4, bodyFatPct: null });
    const latchGoal = await createGoal({
      title: '降到 78kg', metric: 'weight', exerciseId: null,
      startValue: 80, targetValue: 78,
      startDate: '2026-05-01', targetDate: '2026-06-01',
      direction: 'decrease', status: 'active',
    });
    await act(async () => {
      await markGoalAchievements();
    });
    await settle();
    eq(
      '写库时记下第一次达标的日期',
      (await getGoal(latchGoal.id))?.achievedAt,
      '2026-05-02',
    );

    // 横幅：达成那一刻出现一次，点一下去回顾
    announceAchievements([(await getGoal(latchGoal.id))!]);
    await settle();
    check('达成时出现横幅', has('目标达成 · 降到 78kg'), `实际：${text().slice(0, 200)}`);

    await clickTab('目标');
    check('顶栏数出「待收进成就」', has('待收进成就'), `实际：${text().slice(0, 160)}`);
    const cardOf = (title: string) =>
      [...rootEl.querySelectorAll('button.card')].find((n) =>
        (n.textContent ?? '').includes(title),
      );
    // 卡片下面那排按钮（收进成就 / 延期 / 结束 / 先放着）是卡片的兄弟节点，
    // 不嵌在卡片里 —— 按钮套按钮在 HTML 里不合法，点了会冒泡成「打开编辑」
    const clickCardAction = async (cardTitle: string, label: string) => {
      const card = cardOf(cardTitle);
      const btn = card?.parentElement
        ? [...card.parentElement.querySelectorAll('button')].find(
            (b) => (b.textContent ?? '').trim() === label,
          )
        : undefined;
      if (!btn) throw new Error(`找不到「${cardTitle}」卡片下的按钮：${label}`);
      await act(async () => {
        btn.click();
      });
      await settle();
    };
    check(
      '达标但未归档：卡片标「已达成」',
      cardOf('降到 78kg')?.textContent?.includes('✓ 已达成') === true,
      `实际：${cardOf('降到 78kg')?.textContent?.slice(0, 200)}`,
    );
    check('卡片下面有「收进成就」按钮', has('✓ 收进成就'));

    // 第二天称出 78.4 —— 不能自己变回进行中
    await act(async () => {
      await upsertBodyMetric('2026-05-04', { weightKg: 78.6, bodyFatPct: null });
    });
    await settle();
    check(
      '回弹到 78.6 后仍是已达成',
      cardOf('降到 78kg')?.textContent?.includes('✓ 已达成') === true,
      `实际：${cardOf('降到 78kg')?.textContent?.slice(0, 200)}`,
    );
    eq(
      '回弹后达标日仍是第一天',
      (await getGoal(latchGoal.id))?.achievedAt,
      '2026-05-02',
    );

    // 收进成就先弹确认，确认前不动库
    await clickExactButton('✓ 收进成就');
    check('收进成就先弹确认', dialogOpen());
    eq('确认之前状态没变', (await getGoal(latchGoal.id))?.status, 'active');
    await clickDialogButton('收进成就');
    eq('确认后状态是已达成', (await getGoal(latchGoal.id))?.status, 'achieved');
    check('归档后卡片移进成就档案', await waitFor(() => has('成就档案')));
    check('不再催「收进成就」', !has('✓ 收进成就'), `实际：${text().slice(0, 240)}`);

    // —— 成就档案全量页 ——
    await clickRow('全部回顾');
    eq('打开成就档案', headerTitle(), '成就档案');
    check('统计里有达成率', has('达成率'));
    check('达成率 100%', has('100%'), `实际：${text().slice(0, 260)}`);
    check('统计里有平均提前', has('平均提前') && has('30 天'), `实际：${text().slice(0, 300)}`);
    check('列出达成的目标', has('降到 78kg'));
    check('写出达标日与达标值', has('5月2日 达标') && has('78kg'), `实际：${text().slice(0, 300)}`);

    await clickSeg('已放弃 0');
    check('切到「已放弃」是空的', has('没有这一类'), `实际：${text().slice(0, 240)}`);
    await clickSeg('已达成 1');

    // —— 回顾页 ——
    await clickRow('降到 78kg');
    eq('打开回顾页', headerTitle(), '降到78kg');
    check('回顾页有结果块', has('结果'));
    check('结果写的是达标值', has('达标 · 目标 78kg'), `实际：${text().slice(0, 300)}`);
    check('结果写了用时', has('用时 2 天'), `实际：${text().slice(0, 300)}`);
    check('写出这段时期做了什么', has('这段时间你做了什么'));
    check(
      '统计出记录天数',
      await waitFor(() => has('记录了 2 天')),
      `实际：${text().slice(0, 400)}`,
    );
    check('有回顾备注入口', has('写备注'));

    // 备注可改、每次留痕
    await clickExactButton('写备注');
    check('备注弹层打开', dialogOpen());
    await typeIntoTextarea('回顾备注', '第一版：每周三次，睡眠不足的两周没进展。');
    await clickDialogButton('保存');
    check('备注显示出来', has('第一版：每周三次，睡眠不足的两周没进展。'));
    eq('备注落库', (await getGoal(latchGoal.id))?.review, '第一版：每周三次，睡眠不足的两周没进展。');
    eq('第一次提交也留一条', (await getGoal(latchGoal.id))?.reviewHistory?.length, 1);

    await clickExactButton('修改备注');
    await typeIntoTextarea('回顾备注', '第二版：改成每周三次加一组硬拉，有用。');
    await clickDialogButton('保存');
    check('改后的文本显示', has('第二版：改成每周三次加一组硬拉，有用。'));
    eq('两次提交都在', (await getGoal(latchGoal.id))?.reviewHistory?.length, 2);
    await clickExactButton('修改记录 2');
    check('修改记录列出旧版本', has('第一版：每周三次'));
    check('修改记录标出当前版本', has('当前'));
    await clickDialogButton('关闭');

    // 再来一次：沿用指标与目标值，起点重新取当前值
    await clickExactButton('再来一次');
    check('「再来一次」打开预填表单', dialogOpen());
    eq(
      '预填了原名',
      (rootEl.querySelector('[role="dialog"] input[aria-label="目标名称"]') as HTMLInputElement)?.value,
      '降到 78kg',
    );
    eq(
      '预填了目标值',
      (rootEl.querySelector('[role="dialog"] input[aria-label="目标值"]') as HTMLInputElement)?.value,
      '78',
    );
    await clickDialogButton('关闭');

    // 回到目标页：到期三选
    await clickAria('返回');
    await clickAria('返回');
    check('两次返回回到目标标签页', has('新建'), `实际：${text().slice(0, 160)}`);

    let snoozeGoalId = '';
    await act(async () => {
      snoozeGoalId = (
        await createGoal({
          title: '到期·先放着', metric: 'weight', exerciseId: null,
          startValue: 90, targetValue: 60,
          startDate: '2024-01-01', targetDate: '2024-06-01',
          direction: 'decrease', status: 'active',
        })
      ).id;
    });
    await settle();
    check('到期未达标给出三个选择', has('延期') && has('结束') && has('先放着'));
    await clickExactButton('先放着');
    // 卡片标题本身就叫「到期·先放着」，不能用 has 判 —— 要看按钮还在不在。
    // 只看这张卡：夹具里「增重到 73kg」的截止日是定死的，跑测试这天一过也会
    // 到期并弹同样的按钮，全局数按钮会让这条断言到日子就红
    const nagButtons = () => {
      const card = [...rootEl.querySelectorAll('.card')].find(
        (el) => (el.querySelector('.card__title')?.textContent ?? '').trim() === '到期·先放着',
      );
      return [...(card?.querySelectorAll('button') ?? [])].filter((b) => {
        const t = (b.textContent ?? '').trim();
        return t === '先放着' || t === '延期';
      }).length;
    };
    check('先放着之后不再追问', nagButtons() === 0, `实际：${text().slice(0, 240)}`);
    check('先放着写进库', Boolean((await getGoal(snoozeGoalId))?.expirySnoozedUntil));

    let extendGoalId = '';
    await act(async () => {
      extendGoalId = (
        await createGoal({
          title: '到期·延期', metric: 'weight', exerciseId: null,
          startValue: 90, targetValue: 60,
          startDate: '2024-01-01', targetDate: '2024-06-01',
          direction: 'decrease', status: 'active',
        })
      ).id;
    });
    await settle();
    await clickCardAction('到期·延期', '延期');
    check('延期弹层打开', dialogOpen());
    await typeInto('新的截止日期', '2099-01-01');
    await clickDialogButton('确定');
    eq('延期改的是截止日', (await getGoal(extendGoalId))?.targetDate, '2099-01-01');
    eq('延期不会顺手结束目标', (await getGoal(extendGoalId))?.status, 'active');

    let endGoalId = '';
    await act(async () => {
      endGoalId = (
        await createGoal({
          title: '到期·结束', metric: 'weight', exerciseId: null,
          startValue: 90, targetValue: 60,
          startDate: '2024-01-01', targetDate: '2024-06-01',
          direction: 'decrease', status: 'active',
        })
      ).id;
    });
    await settle();
    await clickCardAction('到期·结束', '结束');
    check('结束前先确认', dialogOpen());
    await clickDialogButton('结束');
    eq('结束后状态是已放弃', (await getGoal(endGoalId))?.status, 'abandoned');
    check('已放弃的目标也进成就档案', has('成就档案'), `实际：${text().slice(0, 300)}`);

    // 横幅点一下能去回顾页。先清空队列：第一条横幅如果还在，点掉的只是它
    const goBack = cardOf('降到 78kg');
    check('归档目标的卡片已经不在进行中列表里', !goBack);
    resetAchievementQueue();
    announceAchievements([(await getGoal(latchGoal.id))!]);
    await settle();
    const bannerBtn = [...rootEl.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('目标达成 · 降到 78kg'),
    );
    check('横幅还在', bannerBtn !== undefined, `实际：${text().slice(0, 240)}`);
    await act(async () => {
      (bannerBtn as HTMLElement | undefined)?.click();
    });
    await settle();
    eq('点横幅进的是回顾页', headerTitle(), '降到78kg');
    await clickAria('返回');
  });

  console.log('\n▸ 动作库');
  await step('动作库', async () => {
    await clickTab('训练');
    await click('动作库');
    check('动作库列出内置动作', has('杠铃深蹲'));
    await click('杠铃深蹲');
    check('进入动作详情', has('最大重量') || has('累计组数'), `实际：${text().slice(0, 140)}`);
    await click('‹');
    // 从动作详情返回必须落回动作库，而不是一路弹回训练标签页
    check('返回落在动作库', headerTitle() === '动作库', `实际落在「${headerTitle()}」`);
    // 走回标签页。动作库是全屏独占的一层，不回去的话后面所有
    // clickTab(...) 都会因为页面上没有 .tabbar__item 而失败
    await click('‹');
  });

  console.log('\n▸ 内置动作的说明');
  await step('内置动作的说明', async () => {
    await clickTab('训练');
    await click('动作库');
    await click('杠铃深蹲');

    // 四段标题按 DOM 顺序读，不看全页文本：这几个词在别处也可能出现，
    // 而且顺序错了（比如误区排到收益前面）全页文本一样能过
    const labels = () =>
      [...rootEl.querySelectorAll('.guide__label')].map((n) => (n.textContent ?? '').trim());
    eq(
      '内置动作有四段说明',
      labels().join(','),
      '训练方法,核心要点,预期收益,常见误区',
    );
    check('训练方法的正文渲染出来了', has('压住腹腔'), `实际：${text().slice(0, 200)}`);
    // 训练方法是一段话，其余三段是列表：四段一个样会变成一堵墙
    eq('训练方法渲染成一段话', rootEl.querySelectorAll('.guide__text').length, 1);
    eq('要点/收益/误区渲染成列表', rootEl.querySelectorAll('.guide__list').length, 3);
    check('还没写备注时不出现「我的备注」', !has('我的备注'));

    // 写一段自己的备注：内置说明是通用的，用户的器械档位、旧伤这些只能自己写
    await click('编辑');
    await typeIntoTextarea('我的备注', '经常用的那台，脚跟下面垫一片，膝盖更舒服');
    await clickDialogButton('保存');
    check('备注保存后显示在详情页', has('脚跟下面垫一片'), `实际：${text().slice(0, 200)}`);
    eq('内置说明后面多了「我的备注」一段', labels().join(','), '训练方法,核心要点,预期收益,常见误区,我的备注');

    // 清空要真的清掉，不能留下一个空段落挂在页面上
    await click('编辑');
    await typeIntoTextarea('我的备注', '');
    await clickDialogButton('保存');
    check('清空后备注那一段整个消失', !has('我的备注'), `实际：${text().slice(0, 200)}`);
    eq('四段说明还在', labels().length, 4);

    await click('‹');
    await click('‹');
  });

  console.log('\n▸ 自建动作的说明');
  await step('自建动作的说明', async () => {
    // 这一段同时是第一份「新建 / 编辑 / 删除动作」的覆盖 —— 自建动作没有内置
    // 说明，它那一段文字是用户自己写的，两条路径要分开验
    await clickTab('训练');
    await click('动作库');
    await click('新建');
    await typeInto('动作名称', '史密斯机卧推');
    await clickDialogButton('保存');
    check('新建的动作出现在列表里', await waitFor(() => has('史密斯机卧推')), `实际：${text().slice(0, 200)}`);

    await click('史密斯机卧推');
    check('自建动作没有内置说明，给一句提示', has('还没有写说明'));
    eq('自建动作不显示四段说明', rootEl.querySelectorAll('.guide__label').length, 0);

    await click('编辑');
    await typeIntoTextarea('我的备注', '史密斯机，凳子放第 3 格，肩胛要夹住');
    await clickDialogButton('保存');
    check('自建动作的说明显示出来', has('凳子放第 3 格'), `实际：${text().slice(0, 200)}`);
    eq('自建动作的说明只有一段', rootEl.querySelectorAll('.guide__label').length, 0);

    // 删掉，别给后面的步骤留下一个多余的动作
    await clickExactButton('删除这个动作');
    await clickDialogButton('删除');
    check('删除后回到动作库', headerTitle() === '动作库', `实际落在「${headerTitle()}」`);
    check('列表里没有它了', !has('史密斯机卧推'), `实际：${text().slice(0, 200)}`);
    await click('‹');
  });

  console.log('\n▸ 准备页：选好动作再开始');
  await step('准备页', async () => {
    // 先把手上这次训练走完。有进行中的训练时首页显示的是「继续训练」，
    // 「新建训练」这个入口根本不出现
    await click('继续训练');
    await click('完成');
    await clickDialogButton('完成');
    check('完成训练后回到首页', has('＋ 新建训练'), `实际：${text().slice(0, 160)}`);

    // 用户报的就是这个：点进训练页的那一刻计时就该还没开始
    await click('＋ 新建训练');
    check('进入准备页', headerTitle() === '准备训练', `实际落在「${headerTitle()}」`);
    check('进准备页不产生任何训练记录', (await getActiveSession()) === undefined);
    check('准备页提示还没选动作', has('还没有选动作'));
    check('准备页不显示任何计时', !has('开始 ·'));

    // 禁用态要靠 disabled 属性断言，不能靠点一下试试：
    // .btn:disabled 有 pointer-events:none，但 jsdom 的 click() 根本不看这个
    const startBtn = [...rootEl.querySelectorAll('button')].find(
      (b) => (b.textContent ?? '').trim() === '开始训练',
    );
    check('没选动作时「开始训练」不可点', startBtn?.disabled === true, '按钮不存在或没禁用');

    check('空态提供「复制上次」', has('复制上次：腿日 A'), `实际：${text().slice(0, 200)}`);
    await click('复制上次：腿日 A');
    check('复制上次把整套动作填了进来', has('本次动作（3）'), `实际：${text().slice(0, 200)}`);
    // 移除按钮就是那一行本身
    for (const name of ['杠铃深蹲', '杠铃卧推', '绳索夹胸']) await click(name);
    check('逐个移除后回到空态', has('今天练什么？'));

    await click('＋ 选择动作');
    check('弹出选择动作的弹层', dialogOpen());
    check('多选弹层没有「关闭」，只有「完成」', !(rootEl.querySelector('[role="dialog"]')?.textContent ?? '').includes('关闭'));

    await clickDialogRow('杠铃深蹲');
    check('多选模式下点一行不会关掉弹层', dialogOpen());
    check(
      '选中的那行标了勾',
      (rootEl.querySelector('[role="dialog"]')?.textContent ?? '').includes('✓'),
    );

    await clickDialogButton('完成（1）');
    check('点「完成」才关掉弹层', !dialogOpen());
    check('动作进了本次清单', has('本次动作（1）'));

    // 再挑一个，验证多选是累加而不是替换
    await click('＋ 选择动作');
    await clickDialogRow('杠铃卧推');
    await clickDialogButton('完成（2）');
    check('连续挑选会累加', has('本次动作（2）'), `实际：${text().slice(0, 200)}`);

    // 这一步要等事务写完、记录页的查询再跑一轮，是整条链最长的一处
    await click('开始训练');
    check('落在记录页', await waitFor(() => has('＋ 添加一组')), `实际：${text().slice(0, 160)}`);
    check('挑的动作已落库', has('杠铃深蹲') && has('杠铃卧推'));
    check('计时从这一刻起算', has('开始 ·'), `实际：${text().slice(0, 160)}`);
    check('点「开始训练」才真正建训练', (await getActiveSession()) !== undefined);

    await click('‹');
    check('返回落在训练页而不是过期的准备页', headerTitle() === '训练', `实际落在「${headerTitle()}」`);
    check('首页此时提示可以继续训练', has('继续训练'));

    // 收尾：把刚建的那次结束掉，别把进行中的训练留给后面的用例
    await click('继续训练');
    await click('完成');
    await clickDialogButton('完成');
    check('收尾后没有进行中的训练', (await getActiveSession()) === undefined);
  });

  console.log('\n▸ 训练计划：模板、目标、按计划开始');
  await step('训练计划', async () => {
    await clickTab('训练');
    await click('训练计划');
    check('进入计划库', headerTitle() === '训练计划', `实际落在「${headerTitle()}」`);
    check('空计划库给出解释', has('还没有训练计划'));

    // ── 新建一份热身模板，并给它定目标 ──
    await click('＋ 新建模板');
    check('进入新建计划编辑器', headerTitle() === '新建计划', `实际落在「${headerTitle()}」`);
    check('默认形态是可复用模板', has('可复用模板'));
    check(
      '模板不显示「哪天执行」的日期输入',
      rootEl.querySelector('input[type="date"]') === null,
      '模板上也出现了日期输入',
    );

    await typeInto('计划名称', '热身模板');
    await click('＋ 选择动作');
    await clickDialogRow('杠铃深蹲');
    await clickDialogRow('杠铃卧推');
    await clickDialogButton('完成（2）');
    check('两个动作进了编辑器', has('动作与目标（2）'), text().slice(0, 200));

    // 3 组、统一 60kg × 8：加三行，填第一行，再「统一为第 1 组」
    await clickAria('杠铃深蹲 加一组');
    await clickAria('杠铃深蹲 加一组');
    await clickAria('杠铃深蹲 加一组');
    await typeInto('杠铃深蹲 第1组次数', '8');
    await typeInto('杠铃深蹲 第1组重量', '60');
    await clickAria('杠铃深蹲 统一为第 1 组');
    await clickAria('杠铃卧推 加一组');
    await typeInto('杠铃卧推 第1组次数', '10');
    await typeInto('杠铃卧推 第1组重量', '50');
    await click('保存');
    const tplOk = await waitForAsync(async () =>
      (await listWorkoutPlans()).some((p) => p.title === '热身模板'),
    );
    check('确认保存后模板落库', tplOk);
    check('保存后回到计划库', await waitFor(() => headerTitle() === '训练计划'));

    const tpl = (await listWorkoutPlans()).find((p) => p.title === '热身模板')!;
    eq('形态落的是模板', tpl.status, 'template');
    eq('目标组数落库', tpl.items[0]?.targetSets, 3);
    eq('目标次数落库', tpl.items[0]?.targetReps, 8);
    eq('目标重量落库', tpl.items[0]?.targetWeightKg, 60);
    eq('逐组目标也落库', tpl.items[0]?.targets?.length, 3);
    check('卡片上直接读得出目标', has('3 组 · 60kg × 8'), text().slice(0, 240));

    // ── 编辑：改一个目标，不能把别的字段弄丢 ──
    await click('编辑');
    check('编辑页带回了计划名', headerTitle() === '编辑计划');
    const nameInput = rootEl.querySelector('input[aria-label="计划名称"]') as HTMLInputElement | null;
    eq('计划名预填', nameInput?.value, '热身模板');
    await typeInto('杠铃卧推 第1组重量', '55');
    await click('保存');
    const editOk = await waitForAsync(async () => {
      const p = (await listWorkoutPlans()).find((x) => x.title === '热身模板');
      return p?.items[1]?.targets?.[0]?.weightKg === 55;
    });
    check('改后的目标落库', editOk);
    const edited = (await listWorkoutPlans()).find((p) => p.title === '热身模板')!;
    eq('没改的动作仍在', edited.items.length, 2);
    eq('原动作目标没被顺手清掉', edited.items[0]?.targetSets, 3);
    eq('逐组行数没被顺手清掉', edited.items[0]?.targets?.length, 3);
    await waitFor(() => headerTitle() === '训练计划');

    // ── 误删恢复：删除后进「最近删除」，点恢复能回到列表 ──
    await click('编辑');
    check('编辑页有删除入口', has('删除这份计划'));
    await click('删除这份计划');
    await clickDialogButton('删除');
    check('删除后回到计划库', await waitFor(() => headerTitle() === '训练计划'));
    check(
      '删除的计划进「最近删除」并给出恢复入口',
      await waitFor(() => has('最近删除') && has('恢复')),
      text().slice(0, 400),
    );
    await click('恢复');
    check(
      '恢复后「最近删除」消失',
      await waitFor(() => !has('最近删除')),
      text().slice(0, 400),
    );
    await waitFor(() => headerTitle() === '训练计划');

    // ── 准备页加载模板：动作和目标都要带过来 ──
    await click('‹');
    check('返回训练页', headerTitle() === '训练', `实际落在「${headerTitle()}」`);
    await click('＋ 新建训练');
    check(
      '准备页列出模板加载按钮',
      has('加载模板：热身模板（2 个动作）'),
      text().slice(0, 240),
    );
    await click('加载模板：热身模板（2 个动作）');
    check('模板里的动作被加载', has('本次动作（2）'), text().slice(0, 240));
    check('动作行上带着目标', has('目标 3 组 · 60kg × 8'), text().slice(0, 240));
    await typeInto('训练名称', '腿日 B');

    // ── 把当前这套存成模板 ──
    await click('存为模板');
    check('弹出存模板的弹层', dialogOpen());
    const saveName = rootEl.querySelector('input[aria-label="模板名称"]') as HTMLInputElement | null;
    eq('模板名默认沿用训练名', saveName?.value, '腿日 B');
    await clickExactButton('保存模板');
    const savedTplOk = await waitForAsync(async () =>
      (await listWorkoutPlans()).some((p) => p.title === '腿日 B' && p.status === 'template'),
    );
    check('存为模板真的写进了计划库', savedTplOk);
    await click('取消');
    check('取消后回到训练页', headerTitle() === '训练', `实际落在「${headerTitle()}」`);

    // ── 今天的单次计划：首页直接提示，按计划开始 ──
    const due = await createWorkoutPlan({
      title: '今日腿日',
      role: 'session',
      status: 'planned',
      scheduledFor: todayStr(),
      items: [
        {
          exerciseId: squat.id,
          exerciseName: squat.name,
          targetSets: 2,
          targetReps: 5,
          targetWeightKg: 100,
        },
      ],
    });
    // 换一次标签页，让首页的 liveQuery 拿到的计划库是最新的
    await clickTab('历史');
    await clickTab('训练');
    check(
      '首页提示今天有计划',
      has('今天的计划') && has('今日腿日'),
      text().slice(0, 240),
    );
    await click('按计划开始');
    const activeOk = await waitForAsync(async () => (await getActiveSession()) !== undefined);
    check('按计划开始建出了训练', activeOk);
    const active = (await getActiveSession())!;
    check('落在记录页', await waitFor(() => has('＋ 添加计划外一组')));

    // 首页「按计划开始」是从根标签页直接进记录页：按返回必须能回主界面，
    // 否则训练中想进动作库加动作都没有入口
    await clickAria('返回');
    check(
      '按计划开始后按返回能回主界面',
      await waitFor(() => headerTitle() === '训练' && has('继续训练') && has('动作库')),
      `实际落在「${headerTitle()}」：${text().slice(0, 160)}`,
    );
    await click('继续训练');
    check('从主界面能继续回到这次训练', await waitFor(() => has('＋ 添加计划外一组')));

    const startedPlan = await getWorkoutPlan(due.id);
    eq('单次计划开始一次后标记完成', startedPlan?.status, 'done');
    eq('计划记下了用它的那次训练', startedPlan?.usedSessionId, active.id);
    const wes = await listWorkoutExercises(active.id);
    eq(
      '目标在开始那一刻快照到这次训练',
      `${wes[0]?.targetSets}×${wes[0]?.targetReps}@${wes[0]?.targetWeightKg}`,
      '2×5@100',
    );
    check(
      '记录页按计划逐组显示要求',
      has('按计划 2 组') && has('计划容量 1,000 kg') && has('100kg × 5'),
      text().slice(0, 300),
    );

    const we = wes[0]!;
    await addSet({
      workoutExerciseId: we.id,
      sessionId: active.id,
      exerciseId: squat.id,
      weightKg: 100,
      reps: 5,
      planRow: 0,
      qualityMet: true,
    });
    check(
      '做完一组后这一行显示实际值与达标',
      await waitFor(() => has('✓ 达标') && has('目标 100kg × 5')),
      text().slice(0, 300),
    );
    await addSet({
      workoutExerciseId: we.id,
      sessionId: active.id,
      exerciseId: squat.id,
      weightKg: 100,
      reps: 5,
      planRow: 1,
    });
    check(
      '做满目标组数后标出已达标',
      await waitFor(() => has('✓ 已达标 · 按计划 2 组')),
      text().slice(0, 300),
    );

    await click('完成');
    await clickDialogButton('完成');
    check('结束训练后回到首页', await waitFor(() => has('＋ 新建训练')));

    // ── 历史详情：练完能看到这份计划的达标总结 ──
    await clickTab('历史');
    check('历史日历里能点进这次训练', has('今日腿日'), text().slice(0, 240));
    await click('今日腿日');
    check('详情页有「计划内动作」卡', has('计划内动作'), text().slice(0, 300));
    check(
      '达标动作数与计划/实际容量并列',
      has('1/1 个动作达标') &&
        has('2/2 组达标') &&
        has('计划容量 1,000 kg · 实际 1,000 kg'),
      text().slice(0, 400),
    );
    check(
      '摘要把质量合格率算成百分比',
      has('质量合格率 100%'),
      text().slice(0, 400),
    );
    check('有按计划/按项目切换', has('按计划') && has('按项目'));
    check(
      '计划卡默认收起，不直接铺逐组明细',
      !has('实际 100kg × 5'),
      text().slice(0, 400),
    );

    await click('计划内动作');
    check('展开后有全部展开/收起按钮', has('全部展开'));
    await click('全部展开');
    check(
      '计划卡展开后逐组给出实际与质量',
      has('实际 100kg × 5') && has('质量✓') && has('全部收起'),
      text().slice(0, 500),
    );
    check('动作行标出完成组数和质量率', has('2/2 组') && has('质量 100%'));

    // 训练中手动加进计划训练里的动作：不占计划行，应该出现在「计划外动作」
    const extraWe = await addWorkoutExercise(active.id, bench.id);
    await addSet({
      workoutExerciseId: extraWe.id,
      sessionId: active.id,
      exerciseId: bench.id,
      weightKg: 80,
      reps: 8,
      planRow: null,
      qualityMet: true,
    });
    check(
      '计划外动作单独成卡，和计划内动作一样默认收起',
      await waitFor(() => has('计划外动作（1）') && !has('80kg × 8')),
      text().slice(0, 600),
    );
    await click('计划外动作（1）');
    check(
      '展开计划外动作后列出动作摘要',
      has('杠铃卧推') && has('1 组 · 最重 80kg'),
      text().slice(0, 600),
    );
    await click('杠铃卧推');
    check(
      '计划外动作再展开是逐组明细',
      await waitFor(() => has('80kg × 8') && has('质量✓')),
      text().slice(0, 600),
    );

    await click('按项目');
    check(
      '按项目视图把组平铺，并给计划内/自定义标签',
      has('计划内') &&
        has('自定义') &&
        has('100kg × 5') &&
        has('80kg × 8') &&
        !has('计划内动作'),
      text().slice(0, 600),
    );
    const planTags = [...rootEl.querySelectorAll('.badge')];
    const planInTag = planTags.find((b) => (b.textContent ?? '').trim() === '计划内');
    const planOutTag = planTags.find((b) => (b.textContent ?? '').trim() === '自定义');
    check('计划内标签是绿色', planInTag?.classList.contains('badge--green') === true);
    check('自定义标签是黄色', planOutTag?.classList.contains('badge--pr') === true);
    check(
      '按项目视图不再重复计划逐组要求',
      !has('实际 100kg × 5'),
      text().slice(0, 500),
    );

    await click('按计划');
    check('切回按计划视图', has('计划内动作'));
    // 练完才发现的旧名字（自动沿用了计划名）在这里就能改
    await clickTitleRename();
    await typeInto('训练名称', '腿日改名');
    await click('保存');
    check(
      '历史详情能改训练名',
      await waitFor(() => headerTitle().startsWith('腿日改名')),
      `实际落在「${headerTitle()}」`,
    );
    eq('改名落库', (await getSession(active.id))?.title, '腿日改名');

    check('训练详情能跳回原计划', has('查看原计划'));
    await click('查看原计划');
    check(
      '跳回计划明细能看到每组要求',
      await waitFor(() => has('动作与要求（1）') && has('第1组')),
      text().slice(0, 300),
    );
    await click('‹');

    // 用户实机上误删了训练对应的计划：训练详情要能把软删除的计划捞回来
    await deleteWorkoutPlan(due.id);
    check(
      '原计划被删后，训练详情给出恢复入口',
      await waitFor(() => has('恢复原计划')),
      text().slice(0, 400),
    );
    await click('恢复原计划');
    check(
      '恢复原计划后直接打开计划明细',
      await waitFor(() => has('动作与要求（1）')),
      text().slice(0, 300),
    );
    await click('‹');
    await click('‹');

    // 收尾：这次训练和这套计划都不留给后面的用例
    await deleteSession(active.id);
    await deleteWorkoutPlan(due.id);
    for (const p of await listWorkoutPlans()) {
      if (p.title === '热身模板' || p.title === '腿日 B') await deleteWorkoutPlan(p.id);
    }
    eq('收尾后计划库清空', (await listWorkoutPlans()).length, 0);

    // ── 最近删除：彻底删除要二次确认 ──
    for (const p of await listDeletedWorkoutPlans()) await purgeWorkoutPlan(p.id);
    const purgeMe = await createWorkoutPlan({
      title: '待彻底删除',
      role: 'session',
      status: 'template',
      items: [],
    });
    await deleteWorkoutPlan(purgeMe.id);
    await clickTab('训练');
    await click('训练计划');
    check(
      '最近删除里提供彻底删除',
      await waitFor(() => has('待彻底删除') && has('彻底删除')),
      text().slice(0, 400),
    );
    await click('彻底删除');
    check(
      '彻底删除前要先确认',
      has('彻底删除计划') && has('无法恢复'),
      text().slice(0, 400),
    );
    await clickDialogButton('彻底删除');
    check(
      '确认后从最近删除消失',
      await waitFor(() => !has('待彻底删除')),
      text().slice(0, 400),
    );
    eq('彻底删除后数据库里也没有', await db.workoutPlans.get(purgeMe.id), undefined);
    await click('‹');
    await settle();
  });

  console.log('\n▸ 设置页');
  await step('设置页', async () => {
    await clickTab('训练');
    await clickAria('设置');
    check('进入设置页', has('备份'));
    check('未安装时提示加到主屏幕', has('添加到主屏幕'));
    check('显示备份状态', has('从未备份'));
    check('设置页有模型配置入口', has('模型配置'));
    // 加了 AI 之后这句话就是假话了。留着它比没有更糟：
    // 用户会据此判断「发出去的数据没人看见」
    check('设置页不再声称不联网', !has('纯本地运行，不联网'));
    check('备份卡说明了会发给服务商', has('会直接发给模型服务商'));
    // 版本号从 package.json 经 vite 的 define 注进来，这一屏是唯一的展示处。
    // 断言不写死版本号而是比着 APP_VERSION 来：要钉的是「这行字读的是注入进来的值」，
    // 而不是「这行字等于 1.3.0」—— 后者每发一版就得改一次测试
    check('关于一行显示当前版本号', has(`v${APP_VERSION}`), `实际：${text().slice(-300)}`);

    // ── 原生模式下同一屏 ──
    //
    // isNative() 是**渲染时**读全局标志的（src/lib/platform.ts），所以翻一下
    // 再重渲染就能走另一条分支，不必重新 import App —— 重新 import 会换掉
    // App 的身份，导航栈连同「现在停在设置页」这件事一起重来。
    //
    // 这一屏必须两种模式各测一遍：WKWebView 里 matchMedia('(display-mode:
    // standalone)') 与 navigator.standalone 都是 false，不特判的话，一个
    // 已经装在主屏幕上的 app 会叫用户去添加主屏幕图标。而下面那条
    // 「未安装时提示加到主屏幕」在原生下**照样会通过** —— 断言通过而应用是错的
    setNative(true);
    await render(createElement(App));
    check('切到原生后仍在设置页', headerTitle() === '设置', `实际「${headerTitle()}」`);
    check('原生下不再提示添加到主屏幕', !has('添加到主屏幕'), `实际：${text().slice(0, 200)}`);
    check('原生下备份提醒改说「删除 app」', has('删除 app 就会一起没了'));
    check('原生下不提 Safari 清数据', !has('长期不打开后清除'));

    // 翻回去，并确认刚才那几条是真的由这个标志决定的，而不是碰巧
    setNative(false);
    await render(createElement(App));
    check('翻回网页模式后提示又出现', has('添加到主屏幕'));
    check('网页模式下仍是 Safari 那套说辞', has('长期不打开后清除'));
  });

  console.log('\n▸ 个人资料、头像与主题');
  await step('个人资料、头像与主题', async () => {
    // ── 生日 / 性别 ──
    const birthday = '1999-03-02';
    await typeInto('生日', birthday);
    const age = ageOn(birthday, new Date());
    check(
      '填了生日就显示现算的年龄',
      age !== null && has(`年龄 ${age} 岁`),
      text().slice(0, 300),
    );
    eq('生日落库了', (await getSettings()).birthday, birthday);

    await clickAria('性别 男');
    eq('性别落库了', (await getSettings()).sex, 'male');
    eq(
      '选中的芯片标了 aria-pressed',
      rootEl.querySelector('[aria-label="性别 男"]')?.getAttribute('aria-pressed'),
      'true',
    );

    // ── 头像 ──
    // 文件输入在头像页，而不是设置页：设置页那个 input[type=file] 是备份导入
    check('设置页显示头像还没设置', has('头像') && has('未设置'), text().slice(0, 200));
    await click('头像');
    check('进入头像页', headerTitle() === '头像', `实际「${headerTitle()}」`);
    check(
      '没头像时是占位',
      rootEl.querySelector('[aria-label="还没有头像"]') !== null,
    );
    const fileInput = rootEl.querySelector(
      'input[aria-label="选择头像图片"]',
    ) as HTMLInputElement | null;
    check('头像页有文件选择框', fileInput !== null);
    const file = new dom.window.File(['tiny-png'], 'a.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
    await act(async () => {
      fileInput!.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    const pickedOk = await waitForAsync(async () => !!(await getSettings()).avatarDataUrl);
    check('选图之后头像存进设置', pickedOk);
    check('头像页显示出这张图', rootEl.querySelector('img.avatar') !== null);
    check('写了「当前头像」', has('当前头像'));

    await clickAria('返回');
    check('设置页读到已设置的头像', has('已设置'), text().slice(0, 200));
    check(
      '设置页那一行也显示了缩略图',
      rootEl.querySelector('img.avatar[alt="当前头像"]') !== null,
    );
    await click('头像');
    await clickExactButton('移除头像');
    const clearedOk = await waitForAsync(async () => (await getSettings()).avatarDataUrl === null);
    check('移除头像后清空', clearedOk);
    check(
      '移除后回到占位',
      rootEl.querySelector('[aria-label="还没有头像"]') !== null,
    );

    // ── 主题 ──
    await clickAria('返回');
    check('设置页写着当前主题', has('当前：黑曜'), text().slice(0, 300));
    await click('主题');
    check('进入主题页', headerTitle() === '主题', `实际「${headerTitle()}」`);
    eq(
      '主题页有六张卡',
      rootEl.querySelectorAll('[aria-label^="主题 "]').length,
      6,
    );
    check(
      '六套主题名字都在',
      ['黑曜', '铁板', '水泥', '黑石', '皮质', '木板'].every((n) => has(n)),
      text().slice(0, 400),
    );
    check(
      '每套材质主题都带一句说明',
      ['防滑花纹钢板', '抹过的水泥墙', '近黑的大理石', '棕色牛皮的粒面', '浅色松木'].every((n) => has(n)),
      text().slice(0, 600),
    );
    await clickAria('主题 铁板');
    eq(
      '点一下就换了主题',
      dom.window.document.documentElement.dataset['theme'],
      'steel',
    );
    eq(
      '偏好写进了 localStorage',
      dom.window.localStorage.getItem('bbnote.theme'),
      'steel',
    );
    await clickAria('返回');
    check('回到设置页显示新主题', has('当前：铁板'), text().slice(0, 300));

    // 复原：后面的步骤按默认主题跑
    await click('主题');
    await clickAria('主题 黑曜');
    eq(
      '换回默认主题',
      dom.window.document.documentElement.dataset['theme'],
      'obsidian',
    );
    await clickAria('返回');

    // 收尾：性别/生日不留给后面的用例
    await act(async () => {
      await updateSettings({ sex: null, birthday: null });
    });
    await settle();
    eq('性别已清空', (await getSettings()).sex, null);
  });

  console.log('\n▸ 备份导出与导入');
  await step('备份导出与导入', async () => {
    // 这条通路原先零覆盖，而它在 Capacitor 的 WKWebView 里曾经是**坏的**：
    // canShare({files}) 通常为 false、`<a download>` 不被支持，于是它什么都
    // 不做 —— 调用方却照样写 lastBackupAt 并显示「备份已导出」。所以断言必须
    // 落到「导出的那份 JSON 里到底有什么」，而不是「界面上说了什么」。
    //
    // jsdom 没有 URL.createObjectURL，这里补的是「浏览器能力」而不是本项目
    // 代码，和上面补 ResizeObserver 一个道理；顺带把传进去的 Blob 截下来。
    // <a> 的点击同理：真点下去 jsdom 会尝试导航并报错
    const realCreateObjectURL = URL.createObjectURL;
    const realRevokeObjectURL = URL.revokeObjectURL;
    const realAnchorClick = dom.window.HTMLAnchorElement.prototype.click;
    let exportedName = '';
    let exportedBlob: Blob | null = null;
    URL.createObjectURL = ((b: Blob) => {
      exportedBlob = b;
      return 'blob:bbnote-test';
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;
    dom.window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      exportedName = this.download;
    } as () => void;

    try {
      await clickExactButton('导出备份');
      check(
        '导出后有成功提示',
        await waitFor(() => has('备份已导出')),
        `实际：${text().slice(0, 200)}`,
      );
      check('导出后状态从「从未备份」变成日期', !has('从未备份'));
      // 这里**独立**算一遍本地日期，不调 src/lib/date 里的 backupFilename ——
      // 调它等于自证（实现和期望同源，写错了也一起错）。原来的断言只验形状
      // `/^bbnote-backup-\d{4}-\d{2}-\d{2}\.json$/`，UTC 和本地日期都能过，
      // 所以对「用了 toISOString()」这个 bug 完全没有牙。
      //
      // 说清这条的射程：导出用的是真实的当前时间，所以只有在本地 00:00–08:00
      // （+0800 下本地日期 ≠ UTC 日期）之间跑，它才抓得住那个 bug。全时段的
      // 保证在 smoke 套件的「日期工具」一段里 —— 那边把时刻写死成 00:13。
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      eq(
        '文件名用本地日期（不是 UTC）',
        exportedName,
        `bbnote-backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`,
      );

      if (!exportedBlob) throw new Error('导出按钮点下去了，但没有任何文件被交给浏览器');
      const backup = JSON.parse(await exportedBlob.text()) as {
        format: string;
        schemaVersion: number;
        data: {
          exercises: unknown[];
          sets: { id: string; sessionId: string; reps: number; updatedAt: number }[];
        };
      };
      eq('导出的是 bbnote 备份格式', backup.format, 'bbnote-backup');
      eq('schemaVersion 是 5', backup.schemaVersion, 5);
      check(
        '导出的 JSON 里装着真数据而不是空壳',
        backup.data.exercises.length > 0 && backup.data.sets.length > 0,
        `动作 ${backup.data.exercises.length} 个、组 ${backup.data.sets.length} 条`,
      );

      // ── 导入 ──
      //
      // 光看「导入完成」证明不了什么：importBackup 只在 updatedAt 更新时才写，
      // 往一个已有的库里导入一份旧备份会**一条都不写**却照样返回 ok。所以把
      // 其中一条记录改成更新、改成一个不会自然出现的数值，再验证它真的落库
      // 不能用 sets[0]：导出是 `toArray()`，顺序按 id 的字典序而不是「先记的在前」，
      // 随手取第一条可能落在早已软删的训练上（导出会一并带上删掉的记录）。
      // 那样导入后 `listSetsBySession` 永远查不到它，这条断言在 CI 上就会偶发
      // 「期望 987，实际 undefined」。固定挑夹具里那次仍然活着的训练。
      const target = backup.data.sets.find((s) => s.sessionId === s1.id);
      if (!target) throw new Error('备份里没有夹具训练的那几组，导入验证无从谈起');
      const originalReps = target.reps;
      const marker = 987;
      target.reps = marker;
      target.updatedAt = Date.now() + 60_000;

      const input = rootEl.querySelector('input[type="file"]');
      if (!input) throw new Error('设置页里找不到文件选择框');
      /** 把一个备份对象当成用户选的文件喂进去 */
      const pickFile = async (payload: unknown) => {
        const file = new File([JSON.stringify(payload)], 'bbnote-backup-test.json', {
          type: 'application/json',
        });
        // jsdom 的 input.files 是只读的 FileList，只能整个换掉
        Object.defineProperty(input, 'files', { value: [file], configurable: true });
        await act(async () => {
          input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        });
        await settle();
      };

      await pickFile(backup);
      check('选了文件之后弹出确认框', dialogOpen());
      check('确认框说明了要合并多少条', has('将合并其中的'));
      await clickDialogButton('导入');
      check(
        '导入完成后有提示',
        await waitFor(() => has('导入完成')),
        `实际：${text().slice(0, 200)}`,
      );

      eq(
        '导入确实写进了库（不是只弹了句提示）',
        (await listSetsBySession(target.sessionId)).find((s) => s.id === target.id)?.reps,
        marker,
      );

      // 上面是拿一条真记录做的变异，测完必须还原 —— 否则后面每个步骤都在一份
      // 被动过手脚的数据上跑，将来某条断言挂了会先从这上面怀疑起。
      // 先把「导入完成」那条提示关掉：它不会自动消失，留着的话下面那句
      // waitFor 会立刻返回，等于在写入落库之前就去读
      await clickExactButton('好');
      target.reps = originalReps;
      target.updatedAt = Date.now() + 120_000;
      await pickFile(backup);
      await clickDialogButton('导入');
      await waitFor(() => has('导入完成'));
      eq(
        '再次导入把这条改回去了',
        (await listSetsBySession(target.sessionId)).find((s) => s.id === target.id)?.reps,
        originalReps,
      );
    } finally {
      URL.createObjectURL = realCreateObjectURL;
      URL.revokeObjectURL = realRevokeObjectURL;
      dom.window.HTMLAnchorElement.prototype.click = realAnchorClick;
    }
  });

  console.log('\n▸ AI 助手');
  await step('AI 助手', async () => {
    // 语音输入的桩必须在 AI 页挂载**之前**注入：能力探测是挂载时读一次的
    let speechPartial: ((matches: string[]) => void) | null = null;
    let speechState: ((status: string) => void) | null = null;
    let speechStartError: string | null = null;
    const speechCalls = {
      starts: [] as {
        language: string;
        maxResults: number;
        partialResults: boolean;
        addsPunctuation?: boolean;
        contextualStrings?: string[];
      }[],
      stops: 0,
      removed: 0,
    };
    setSpeechBackend({
      available: async () => ({ available: true }),
      checkPermissions: async () => ({ speechRecognition: 'granted' }),
      requestPermissions: async () => ({ speechRecognition: 'granted' }),
      start: async (options) => {
        speechCalls.starts.push(options);
        if (speechStartError !== null) throw new Error(speechStartError);
        speechState?.('started');
      },
      stop: async () => {
        speechCalls.stops += 1;
        speechState?.('stopped');
      },
      onPartial: (cb) => {
        speechPartial = cb;
      },
      onState: (cb) => {
        speechState = cb;
      },
      removeListeners: async () => {
        speechCalls.removed += 1;
      },
    });

    // 先用 repo 把配置、会话、消息都摆好。界面负责的是渲染和交互，
    // 让它自己走一遍「新建配置」的表单只会把这一段变成表单测试
    const prov = await createAIProvider({
      label: '冒烟用服务',
      protocol: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-ui-secret',
      model: 'test-model',
      maxTokens: 0,
      supportsVision: true,
    });
    const thread = await createAIThread(prov.id);
    await appendAIMessage(thread.id, 'user', '我最近三个月进步了吗？');
    await appendAIMessage(thread.id, 'assistant', '杠铃深蹲从 100kg 涨到了 110kg。');

    // 设置页不是标签根，上面没有标签栏，得先退回训练页
    await clickAria('返回');
    await clickTab('AI');
    check('AI 标签页是会话列表', headerTitle() === 'AI助手', `实际「${headerTitle()}」`);
    check('列表里能看到刚才那条回复', has('杠铃深蹲从 100kg 涨到了 110kg'));
    check('标签栏现在是六格', rootEl.querySelectorAll('.tabbar__item').length === 6);

    await click('我最近三个月进步了吗？');
    check('点进会话后不再渲染标签栏', rootEl.querySelector('.tabbar') === null);
    check('历史消息完整显示', has('杠铃深蹲从 100kg 涨到了 110kg'));
    check('表头标出了当前模型', has('test-model'));

    // 「本次会发送什么」—— 把看不见的东西给用户看，这是这个功能的信任基础
    await clickAria('本次会发送的内容');
    check('上下文预览弹层打开了', dialogOpen());
    const previewOk = await waitFor(() => has('## 今天'));
    check('预览里是真正的数据段', previewOk, text().slice(0, 140));
    check('预览里有库里最新的体重', has('71.5'));
    await clickDialogButton('关闭');
    check('预览弹层能关掉', !dialogOpen());

    // ── 流式回复 ──
    // 分两个 chunk、中间卡住，才能观察到「流没结束时」的中间态
    const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const sse = (text: string) => `data: {"choices":[{"delta":{"content":"${text}"}}]}\n\n`;
    const enc = new TextEncoder();

    stubFetch(async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      const stream = new ReadableStream<Uint8Array>({
        async start(c) {
          c.enqueue(enc.encode(sse('可以加')));
          await gate;
          c.enqueue(enc.encode(`${sse('到 115kg')}data: [DONE]\n\n`));
          c.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });

    await typeIntoTextarea('输入消息', '那我该加量吗？');
    await click('发送');
    // 这是本应用第一次往外发数据，必须用户明确同意之后才动
    check('第一次发送前先要用户同意', dialogOpen() && has('第一次联网'));
    check('同意页说清了发给谁', has('冒烟用服务'));
    check('同意之前一个请求都没有发出去', calls.length === 0, `实际发了 ${calls.length} 次`);

    await clickDialogButton('同意并发送');
    const partialOk = await waitFor(() => has('可以加'));
    check('流还没结束时就能看到部分文本', partialOk, text().slice(-120));
    check('流还没结束时按钮是「停止」', has('停止'));
    // 提问是先落库再发请求的（失败了重试才不必让用户重打一遍），
    // 所以此刻多出来的是那条用户消息；**半截回复只在内存里** ——
    // 这正是「结束时落一次」与「逐帧打补丁」的可观测差别
    const mid = await listAIMessages(thread.id);
    eq('流还没结束时库里只有刚存下的提问', mid.length, 3);
    eq('半截回复还没有落库', mid.at(-1)?.role, 'user');
    eq('半截文本在库里一个字都找不到', mid.at(-1)?.content, '那我该加量吗？');

    release();
    const fullOk = await waitFor(() => has('可以加到 115kg'));
    check('流结束后完整文本上屏', fullOk);
    check('完整文本上屏后按钮变回「发送」', !has('停止'));
    const savedOk = await waitForAsync(async () => (await listAIMessages(thread.id)).length === 4);
    check('流结束后才落库，且只落一条', savedOk, `实际 ${(await listAIMessages(thread.id)).length} 条`);
    const stored = await listAIMessages(thread.id);
    eq('落库的 finish 是 ok', stored.at(-1)?.finish, 'ok');
    eq('落库的内容是完整的', stored.at(-1)?.content, '可以加到 115kg');

    eq(
      '请求打到的是 chat/completions',
      calls[0]?.url,
      'https://api.example.com/v1/chat/completions',
    );
    eq('带上了 Bearer Key', calls[0]?.headers.Authorization, 'Bearer sk-ui-secret');
    const sent = calls[0]?.body.messages as { role: string; content: string }[];
    eq('system 是第一条', sent[0]?.role, 'system');
    check('首条对话轮次带上了用户数据状态卡', (sent[1]?.content ?? '').includes('## 今天'));
    check('状态卡里是库里的真实数字', (sent[1]?.content ?? '').includes('71.5'));
    check('历史消息也发出去了', sent.some((m) => m.content.includes('100kg 涨到了 110kg')));
    check('提问本身也在里面', sent.some((m) => m.content === '那我该加量吗？'));

    // ── 换 Anthropic 协议再发一次 ──
    const anthProv = await createAIProvider({
      label: 'Anthropic 冒烟',
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'sk-ant-ui',
      model: 'claude-sonnet-4-5',
      maxTokens: 0,
      supportsVision: true,
    });
    await setActiveProvider(anthProv.id);
    await settle();
    await typeIntoTextarea('输入消息', '换个模型再问一次');
    await click('发送');
    const secondOk = await waitFor(() => calls.length === 2);
    check('第二次请求发出去了', secondOk);
    eq('Anthropic 打的是 /messages', calls[1]?.url, 'https://api.anthropic.com/v1/messages');
    // 漏了这个头就是 CORS 预检失败，浏览器只给一句「Failed to fetch」
    eq(
      'Anthropic 带上了浏览器直连头',
      calls[1]?.headers['anthropic-dangerous-direct-browser-access'],
      'true',
    );
    const sent2 = calls[1]?.body.messages as { role: string; content: string }[];
    check('Anthropic 的 messages 里没有 system 角色', !sent2.some((m) => m.role === 'system'));
    check('Anthropic 的 system 是顶层字段', typeof calls[1]?.body.system === 'string');
    check('消息顺序是 user 开头', sent2[0]?.role === 'user');
    await waitForAsync(async () => (await listAIMessages(thread.id)).length === 6);

    // ── 出错路径 ──
    stubFetch(async () =>
      new Response('{"error":{"message":"内容太长了"}}', { status: 400 }),
    );
    await typeIntoTextarea('输入消息', '再来一次');
    await click('发送');
    const errOk = await waitFor(() => has('内容太长了'));
    check('服务端给的原话直接上屏', errOk, text().slice(-140));
    check('错误里带上了状态码', has('请求被拒绝（400）'));
    check('失败的回复给了重试入口', has('重试'));
    // 失败的回复也落库，失败原因挂在消息自己身上 —— 切走再回来，
    // 「为什么没答上来」和重试入口都还在
    const afterErr = await listAIMessages(thread.id);
    eq('失败的回复也落了库', afterErr.at(-1)?.finish, 'error');
    eq('失败的那条内容为空', afterErr.at(-1)?.content, '');
    check('失败原因存在消息上', (afterErr.at(-1)?.errorText ?? '').includes('内容太长了'));
    const beforeRetry = afterErr.length;

    stubFetch(async () => {
      // 当前启用的是 Anthropic 配置，帧格式也得按 Anthropic 来
      const athSse =
        `data: ${JSON.stringify({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: '好的' },
        })}\n\n` + `data: ${JSON.stringify({ type: 'message_stop' })}\n\n`;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(athSse));
          c.close();
        },
      });
      return new Response(stream, { status: 200 });
    });
    await click('重试');
    const retryOk = await waitForAsync(
      async () => (await listAIMessages(thread.id)).at(-1)?.finish === 'ok',
    );
    check('重试成功后留下的是正常回复', retryOk);
    eq('重试的回复内容正常落库', (await listAIMessages(thread.id)).at(-1)?.content, '好的');
    // 重试是「删掉失败的那条再重来」，所以总数不变而不是多一条
    eq('失败的那条被替换掉了，条数不变', (await listAIMessages(thread.id)).length, beforeRetry);

    // ── 语音输入：说出来的话填进输入框，不自动发送 ──
    check(
      '有语音后端时显示麦克风',
      rootEl.querySelector('button[aria-label="语音输入"]') !== null,
    );
    await typeIntoTextarea('输入消息', '补充：');
    await clickAria('语音输入');
    const micStartOk = await waitFor(() => speechCalls.starts.length === 1);
    check('点了麦克风就开始识别', micStartOk);
    eq('识别语言是中文', speechCalls.starts[0]?.language, 'zh-CN');
    eq('只要一条结果', speechCalls.starts[0]?.maxResults, 1);
    eq('要中间结果才能边说边看', speechCalls.starts[0]?.partialResults, true);
    eq('要求系统补标点和断句', speechCalls.starts[0]?.addsPunctuation, true);
    check(
      '把肌群词和动作名喂给识别器',
      (speechCalls.starts[0]?.contextualStrings ?? []).includes('肩袖肌群') &&
        (speechCalls.starts[0]?.contextualStrings ?? []).includes('杠铃深蹲'),
      JSON.stringify(speechCalls.starts[0]?.contextualStrings?.slice(0, 8)),
    );
    await settle();
    check(
      '识别中按钮变成停止',
      rootEl.querySelector('button[aria-label="停止语音输入"]') !== null,
    );

    const boxNow = () =>
      (rootEl.querySelector('textarea[aria-label="输入消息"]') as HTMLTextAreaElement | null)
        ?.value ?? '';
    await act(async () => {
      speechPartial?.(['我最近']);
    });
    await settle();
    eq('识别结果接在已经打好的字后面', boxNow(), '补充：我最近');
    await act(async () => {
      speechPartial?.(['我最近三个月进步了吗']);
    });
    await settle();
    eq('第二次 partial 是整句，替换而不是叠加', boxNow(), '补充：我最近三个月进步了吗');
    eq('识别过程中没有自动发送', (await listAIMessages(thread.id)).length, beforeRetry);

    await clickAria('停止语音输入');
    eq('再点一下会让系统停止', speechCalls.stops, 1);
    check('停止后识别出来的文字还在', boxNow() === '补充：我最近三个月进步了吗');
    check('按钮变回麦克风', rootEl.querySelector('button[aria-label="语音输入"]') !== null);
    // 系统把最终结果（带标点、准确率更高）放在停止之后才吐出来，不能提前拆监听
    await act(async () => {
      speechPartial?.(['我最近三个月进步了吗？']);
    });
    await settle();
    eq('停止后仍接收最终结果', boxNow(), '补充：我最近三个月进步了吗？');

    // —— 停止后马上手改：迟到的最终结果不能覆盖用户刚输入的文字 ——
    await typeIntoTextarea('输入消息', '补充：我最近三个月进步了吗？手改');
    await act(async () => {
      speechPartial?.(['我最近三个月进步了吗？最终版']);
    });
    await settle();
    eq('手改之后迟到的最终结果不会覆盖输入', boxNow(), '补充：我最近三个月进步了吗？手改');

    // —— 识别中直接手改：立刻停麦，之后的结果也不再回填 ——
    const stopsBeforeEdit = speechCalls.stops;
    const startsBeforeEdit = speechCalls.starts.length;
    await clickAria('语音输入');
    const editStartOk = await waitFor(() => speechCalls.starts.length === startsBeforeEdit + 1);
    check('手改场景：开始识别', editStartOk);
    await settle();
    await act(async () => {
      speechPartial?.(['正在说的内容']);
    });
    await settle();
    eq('手改场景：识别内容先进入输入框', boxNow(), '补充：我最近三个月进步了吗？手改正在说的内容');
    await typeIntoTextarea('输入消息', '我手动改成这句');
    eq('识别中手改会停掉麦克风', speechCalls.stops, stopsBeforeEdit + 1);
    check(
      '手改后按钮变回麦克风',
      rootEl.querySelector('button[aria-label="语音输入"]') !== null,
    );
    await act(async () => {
      speechPartial?.(['正在说的内容最终版']);
    });
    await settle();
    eq('手改后迟到的识别结果不再覆盖', boxNow(), '我手动改成这句');

    // —— 发送语音输入的内容后：输入框清空，迟到的结果也不能把它填回来 ——
    await typeIntoTextarea('输入消息', '');
    const startsBeforeSend = speechCalls.starts.length;
    await clickAria('语音输入');
    const sendSpeechStartOk = await waitFor(
      () => speechCalls.starts.length === startsBeforeSend + 1,
    );
    check('语音发送场景：开始识别', sendSpeechStartOk);
    await settle();
    await act(async () => {
      speechPartial?.(['帮我看看今天练什么']);
    });
    await settle();
    eq('语音发送场景：识别内容进入输入框', boxNow(), '帮我看看今天练什么');
    const msgsBeforeSpeechSend = (await listAIMessages(thread.id)).length;
    await click('发送');
    const speechSentOk = await waitForAsync(
      async () => (await listAIMessages(thread.id)).length >= msgsBeforeSpeechSend + 2,
    );
    check('语音输入的内容正常发出', speechSentOk);
    eq('发送后输入框立即清空', boxNow(), '');
    await act(async () => {
      speechPartial?.(['帮我看看今天练什么？']);
    });
    await settle();
    eq('发送后迟到的最终识别结果不会把文字填回输入框', boxNow(), '');
    await settle(50);

    // 失败路径：系统把权限拒了，界面得给一句能照着做的话
    speechStartError = 'Permission denied';
    await clickAria('语音输入');
    const speechErrOk = await waitFor(() => has('没有语音识别或麦克风的权限'));
    check('语音权限被拒时说清去哪儿开', speechErrOk, text().slice(-160));
    speechStartError = null;
    await typeIntoTextarea('输入消息', '');

    // —— 长文本：系统单段识别自己收尾时自动续听，文字累积不截断 ——
    const startsBeforeLong = speechCalls.starts.length;
    const stopsBeforeLong = speechCalls.stops;
    await clickAria('语音输入');
    const longStartOk = await waitFor(() => speechCalls.starts.length === startsBeforeLong + 1);
    check('长文本：开始第一段识别', longStartOk);
    await settle();
    await act(async () => {
      speechPartial?.(['第一段话。']);
    });
    await settle();
    eq('长文本：第一段进入输入框', boxNow(), '第一段话。');
    await act(async () => {
      speechState?.('stopped');
    });
    const restartedOk = await waitFor(() => speechCalls.starts.length === startsBeforeLong + 2);
    check('系统单段收尾后自动开始下一段', restartedOk);
    await settle();
    check(
      '续听期间按钮仍是停止状态',
      rootEl.querySelector('button[aria-label="停止语音输入"]') !== null,
    );
    eq('续听时已识别的文字保留着', boxNow(), '第一段话。');
    await act(async () => {
      speechPartial?.(['第二段话。']);
    });
    await settle();
    eq('第二段接在第一段后面，不是覆盖', boxNow(), '第一段话。第二段话。');
    await act(async () => {
      speechState?.('stopped');
    });
    const restartedTwiceOk = await waitFor(
      () => speechCalls.starts.length === startsBeforeLong + 3,
    );
    check('可以连续自动续听多段', restartedTwiceOk);
    await settle();
    await act(async () => {
      speechPartial?.(['第三段话']);
    });
    await settle();
    eq('第三段也累积进来', boxNow(), '第一段话。第二段话。第三段话');
    await clickAria('停止语音输入');
    eq('长文本结束时仍然只需要用户点一次停止', speechCalls.stops, stopsBeforeLong + 1);
    await act(async () => {
      speechPartial?.(['第三段话。']);
    });
    await settle();
    eq('停止后的最终结果仍替换当前这一段', boxNow(), '第一段话。第二段话。第三段话。');
    check('长文本停止后按钮变回麦克风', rootEl.querySelector('button[aria-label="语音输入"]') !== null);

    // 自动续听如果一直收不到任何文字又反复被停，不能无限重启
    await typeIntoTextarea('输入消息', '');
    const startsBeforeEmpty = speechCalls.starts.length;
    await clickAria('语音输入');
    await waitFor(() => speechCalls.starts.length === startsBeforeEmpty + 1);
    await settle();
    await act(async () => {
      speechState?.('stopped');
    });
    const emptyRestartOk = await waitFor(() => speechCalls.starts.length === startsBeforeEmpty + 2);
    check('空段也会先尝试续听一次', emptyRestartOk);
    await settle();
    await act(async () => {
      speechState?.('stopped');
    });
    await settle();
    check(
      '连续两段都没识别出文字就不再无限重启',
      speechCalls.starts.length === startsBeforeEmpty + 2 &&
        rootEl.querySelector('button[aria-label="语音输入"]') !== null,
    );

    // ── 输入框高度跟着内容长（微信/飞书那样），超过上限改为框内滚动 ──
    const composer = rootEl.querySelector(
      'textarea[aria-label="输入消息"]',
    ) as HTMLTextAreaElement;
    // jsdom 不做布局，scrollHeight 恒为 0。这里手动喂一个高度，验证界面的计算
    let fakeScrollHeight = 0;
    Object.defineProperty(composer, 'scrollHeight', {
      configurable: true,
      get: () => fakeScrollHeight,
    });
    fakeScrollHeight = 300;
    await typeIntoTextarea('输入消息', '很长的输入\n'.repeat(20));
    eq('长文本把输入框撑到上限', composer.style.height, '132px');
    eq('超过上限后在框内滚动', composer.style.overflowY, 'auto');
    fakeScrollHeight = 52;
    await typeIntoTextarea('输入消息', '短');
    eq('删掉长文本后高度缩回去', composer.style.height, '52px');
    eq('没有溢出时不显示滚动条', composer.style.overflowY, 'hidden');
    await typeIntoTextarea('输入消息', '');

    // 没有语音能力的环境（网页版、模拟器或旧系统）不显示这颗按钮
    setSpeechBackend(null);
    await clickAria('返回');
    // 离开会话会触发一次记忆提炼（后台请求）。等它走完当前的 SSE 桩，
    // 否则会在本段末尾 restoreFetch 之后才发出，落到真实网络上
    await settle(80);
    await click('我最近三个月进步了吗？');
    check(
      '没有语音能力时不显示麦克风',
      rootEl.querySelector('button[aria-label="语音输入"]') === null,
    );

    // ── 文稿导入：文件/字幕内容要能变成一条消息 ──
    await clickAria('添加附件');
    check(
      '附件菜单打开了',
      dialogOpen() && has('选择文件') && has('粘贴字幕或文稿') && has('从相册选照片'),
    );
    await clickDialogButton('粘贴字幕或文稿');
    check('粘贴字幕的面板打开了', dialogOpen() && has('粘贴字幕或文稿'));

    // 带时间轴的 SRT 直接贴进来，插入后只留正文
    await typeIntoTextarea(
      '粘贴的文稿',
      '1\n00:00:01,000 --> 00:00:02,000\n<i>深蹲 5×5</i>\n\n2\n00:00:02,000 --> 00:00:04,000\n组间休息 3 分钟',
    );
    await clickDialogButton('插入输入框');
    check('粘贴面板插完就关掉', !dialogOpen());
    const imported = boxNow();
    check('导入块有文件名标记', imported.includes('【导入文件：粘贴的文稿】'));
    check('字幕正文进了输入框', imported.includes('深蹲 5×5'));
    check('正文第二行也在', imported.includes('组间休息 3 分钟'));
    check('时间轴被去掉了', !imported.includes('-->'));
    check('格式标签被去掉了', !imported.includes('<i>'));

    // 再贴一段超长的：不悄悄截断，面板里说明原因，输入框不动
    await clickAria('添加附件');
    await clickDialogButton('粘贴字幕或文稿');
    await typeIntoTextarea('粘贴的文稿', '字'.repeat(20001));
    await clickDialogButton('插入输入框');
    check('超长文稿留在面板里并说明原因', has('超过 20000 字的上限'));
    await clickDialogButton('关闭');
    eq('被拒绝的导入没有改输入框', boxNow(), imported);

    // ── B 站链接：先解释看不了，再给字幕入口 ──
    const beforeVideo = (await listAIMessages(thread.id)).length;
    await typeIntoTextarea('输入消息', '学一下这个 https://www.bilibili.com/video/BV1xx411c7mD');
    await click('发送');
    check('发 B 站链接时先弹说明', dialogOpen() && has('这个链接我读不到内容'));
    check('说明里给了字幕入口', has('粘贴字幕或文稿'));
    eq('说明阶段一条消息都没发', (await listAIMessages(thread.id)).length, beforeVideo);
    await clickDialogButton('取消');
    check('取消后说明关掉', !dialogOpen());
    eq('取消后草稿原样保留', boxNow(), '学一下这个 https://www.bilibili.com/video/BV1xx411c7mD');
    await typeIntoTextarea('输入消息', '');

    // ── 图片输入：附件菜单 → 相册 → 预览 → 只带图片也能发 ──
    await clickAria('添加附件');
    check(
      '能看图的模型在附件菜单里有相册入口',
      rootEl.querySelector('button[aria-label="从相册选照片"]') !== null,
    );
    await clickAria('从相册选照片');
    check('选完相册入口自动关掉', !dialogOpen());
    const picCalls: { url: string; body: any }[] = [];
    stubFetch(async (url, init) => {
      picCalls.push({ url, body: JSON.parse(init.body) });
      // 当前启用的是 Anthropic 配置，帧格式得按 Anthropic 来 ——
      // OpenAI 的 choices/delta 它一个字都不认
      const athSse = (t: string) =>
        `data: ${JSON.stringify({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: t },
        })}\n\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(athSse('看到了，体脂秤显示 20.1%')));
          c.close();
        },
      });
      return new Response(stream, { status: 200 });
    });

    const imgInput = rootEl.querySelector(
      'input[type=file][accept*="image"]',
    ) as HTMLInputElement | null;
    check('聊天页有隐藏的选图框', imgInput !== null);
    // 必须用 jsdom 的 File：Node 全局的 File 和 jsdom 的 FileReader 不是同一套 Blob
    const png = new dom.window.File(['tiny-png'], 'scale.png', { type: 'image/png' });
    const jpg = new dom.window.File(['tiny-jpg'], 'meal.jpg', { type: 'image/jpeg' });
    Object.defineProperty(imgInput!, 'files', { value: [png, jpg], configurable: true });
    await act(async () => {
      imgInput!.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    await waitFor(
      () => rootEl.querySelectorAll('img[alt="待发送的图片"]').length === 2,
    );
    eq(
      '一次选两张就出现两个预览',
      rootEl.querySelectorAll('img[alt="待发送的图片"]').length,
      2,
    );
    check(
      '预览旁边有逐张移除键',
      rootEl.querySelector('button[aria-label="移除第 1 张图片"]') !== null,
    );
    check('预览上写着点发送才发出', has('点发送才发出'));
    check(
      '只有图片、没有文字时也能点发送',
      (rootEl.querySelector('.chat-composer .btn--primary') as HTMLButtonElement | null)
        ?.disabled === false,
    );

    await click('发送');
    const picOk = await waitFor(() => has('体脂秤显示 20.1%'));
    check('图片消息发出后拿到回复', picOk, text().slice(-160));
    eq('图片请求只发了一次', picCalls.length, 1);
    const picMsgs = (picCalls[0]?.body.messages ?? []) as {
      role: string;
      content: string | { type: string; source?: { media_type: string; data: string } }[];
    }[];
    const picUser = [...picMsgs].reverse().find((m) => m.role === 'user');
    const picBlocks = Array.isArray(picUser?.content)
      ? picUser.content.filter((p) => p.type === 'image')
      : [];
    eq('两张图作为同一条消息的两个 image 块', picBlocks.length, 2);
    check(
      '图片按 Anthropic 的 image 块发出去',
      picBlocks[0]?.source?.media_type === 'image/png' &&
        picBlocks[1]?.source?.media_type === 'image/jpeg',
      JSON.stringify(picBlocks).slice(0, 200),
    );
    const picSaved = await waitForAsync(async () =>
      (await listAIMessages(thread.id)).some((m) => (m.images?.length ?? 0) > 0),
    );
    check('图片跟着消息落了库', picSaved);
    const picStored = (await listAIMessages(thread.id)).find(
      (m) => (m.images?.length ?? 0) > 0,
    );
    eq('两张图都落库了', picStored?.images?.length, 2);
    check(
      '落库的是 data URL',
      picStored?.images?.[0]?.dataUrl.startsWith('data:image/png;base64,') === true,
    );
    check(
      '历史里按图片渲染',
      rootEl.querySelector('img[alt="发送的图片"]') !== null,
    );
    check(
      '发送后待发送预览清空了',
      rootEl.querySelector('img[alt="待发送的图片"]') === null,
    );

    // ── 配置被删 / 没有启用的配置 ──
    await deleteAIProvider(prov.id);
    await settle();
    check('原配置被删后历史照常显示', has('杠铃深蹲从 100kg 涨到了 110kg'));
    check('并且说明了现在由谁在答', has('原来的模型配置已被删除'));
    check('输入框还在，可以继续聊', rootEl.querySelector('textarea[aria-label="输入消息"]') !== null);

    // 走应用自己的接口到不了「有历史但一份配置都没启用」这个状态
    // （setActiveProvider 保证恰好一份，deleteAIProvider 拒绝删最后一份），
    // 但旧版本或手工改过的库里会有。界面必须扛得住，而不是白屏
    await db.aiProviders.update(anthProv.id, { isActive: false });
    await settle();
    const box = rootEl.querySelector('textarea[aria-label="输入消息"]') as
      | HTMLTextAreaElement
      | null;
    check('没有启用的配置时输入框被禁用', box?.disabled === true);
    check('并且告诉用户先去配置', has('还没有可用的模型配置'));
    await setActiveProvider(anthProv.id);
    await settle();

    // 段末必须回到标签根：非 tabs 路由下不渲染标签栏，
    // 后面任何一次 clickTab 都会直接抛「找不到标签页」
    await clickAria('返回');
    check('返回后回到会话列表', headerTitle() === 'AI助手', `实际「${headerTitle()}」`);
    check('标签栏又回来了', rootEl.querySelector('.tabbar') !== null);

    // ── 会话列表：卡片外观 + 自定义标题 ──
    check(
      '会话列表是卡片而不是普通行',
      rootEl.querySelectorAll('.thread-card').length >= 1,
    );
    check(
      '列表行上有重命名入口',
      rootEl.querySelector('button[aria-label="重命名 我最近三个月进步了吗？"]') !== null,
    );
    await clickAria('重命名 我最近三个月进步了吗？');
    check('重命名面板打开', dialogOpen() && has('重命名会话'));
    await typeInto('会话标题', '夏季增肌计划');
    await clickDialogButton('保存');
    const renamedOk = await waitFor(() => has('夏季增肌计划'));
    check('改完的标题出现在列表里', renamedOk);
    eq('标题写回了库里', (await getAIThread(thread.id))?.title, '夏季增肌计划');
  });
  // 无论上面哪一步抛了异常，桩都必须拆掉
  restoreFetch();
  setSpeechBackend(null);

  console.log('\n▸ 长期记忆');
  await step('长期记忆', async () => {
    // 上一段在会话列表上，正好从标签根出发
    resetMemoryExtraction();
    clearPendingMemories();
    addPendingMemories([
      {
        content: '左膝做过前交叉韧带手术，深蹲不宜超过自重',
        category: 'health',
        threadId: 'extract-thread',
        threadTitle: '膝盖与替代动作',
      },
      {
        content: '习惯早上六点训练',
        category: 'preference',
        threadId: 'extract-thread',
        threadTitle: '膝盖与替代动作',
      },
      {
        content: '不喜欢早起训练',
        category: 'preference',
        threadId: 'extract-thread',
        threadTitle: '膝盖与替代动作',
      },
    ]);
    await settle();

    check('会话列表出现待确认横幅', has('有 3 条记忆等你确认'));
    await click('有 3 条记忆等你确认');
    check('进入长期记忆页', headerTitle() === '长期记忆', `实际「${headerTitle()}」`);
    check('候选内容上屏', has('左膝做过前交叉韧带手术，深蹲不宜超过自重'));
    check('候选默认全选', has('写入选中的 3 条'));

    await click('左膝做过前交叉韧带手术');
    check('取消勾选后按钮数字跟着变', has('写入选中的 2 条'));
    await click('左膝做过前交叉韧带手术');
    check('重新勾上又能写三条', has('写入选中的 3 条'));

    await click('不喜欢早起训练');
    check('没勾选的条数不计入写入', has('写入选中的 2 条'));
    await click('写入选中的 2 条');
    const wroteCandidates = await waitForAsync(async () => (await listAIMemories()).length === 2);
    check('点了按钮才写进库里', wroteCandidates);
    check('没勾选的那条没写进库', !(await listAIMemories()).some((m) => m.content === '不喜欢早起训练'));
    check('写完之后候选区消失', !has('写入选中的'));
    check('候选队列清空了', getPendingMemories().length === 0);
    check(
      '没勾选的候选被记成忽略',
      (await listIgnoredMemoryContents()).includes('不喜欢早起训练'),
    );
    addPendingMemories([
      {
        content: '不喜欢早起训练',
        category: 'preference',
        threadId: 'extract-thread',
        threadTitle: '膝盖与替代动作',
      },
    ]);
    check('忽略过的候选不会再回到提醒队列', getPendingMemories().length === 0);
    check('已保存列表里能看到刚写的那条', has('习惯早上六点训练'));
    check('条目上标了类别', has('身体') && has('偏好'));

    // —— 全部忽略也要记住，不能下次再提醒 ——
    addPendingMemories([
      {
        content: '习惯晚上十一点睡',
        category: 'other',
        threadId: 'extract-thread',
        threadTitle: '作息',
      },
    ]);
    await settle();
    check('新候选重新出现在候选区', has('习惯晚上十一点睡'));
    await clickExactButton('全部忽略');
    const ignoredAllOk = await waitForAsync(async () =>
      getPendingMemories().length === 0 &&
      (await listIgnoredMemoryContents()).includes('习惯晚上十一点睡'),
    );
    check('全部忽略会持久记下并清空队列', ignoredAllOk);
    check('全部忽略后候选区消失', !has('写入选中的'));

    // —— 手动添加 ——
    await clickExactButton('添加');
    check('添加面板打开', dialogOpen() && has('添加记忆'));
    await typeIntoTextarea('记忆内容', '出差时只做自重训练');
    await clickExactButton('训练');
    await clickExactButton('保存');
    const added = await waitForAsync(async () =>
      (await listAIMemories()).some((m) => m.content === '出差时只做自重训练'),
    );
    check('手动添加的也落库了', added);
    check('新加的出现在列表里', has('出差时只做自重训练'));

    // —— 编辑 ——
    await clickRow('出差时只做自重训练');
    check('点开条目能编辑', dialogOpen() && has('编辑记忆'));
    await typeIntoTextarea('记忆内容', '出差时只做自重训练和弹力带');
    await clickExactButton('保存');
    const edited = await waitForAsync(async () =>
      (await listAIMemories()).some((m) => m.content === '出差时只做自重训练和弹力带'),
    );
    check('改完的内容落库了', edited);
    check('列表跟着换了文字', has('出差时只做自重训练和弹力带'));

    // —— 删除 ——
    await clickRow('出差时只做自重训练和弹力带');
    await clickExactButton('删除');
    check('删除前先要确认', dialogOpen() && has('会从这台设备上删除'));
    await clickDialogButton('删除');
    const deleted = await waitForAsync(
      async () => (await listAIMemories()).length === 2,
    );
    check('确认后才软删除', deleted);
    check('列表里没有了', !has('出差时只做自重训练和弹力带'));

    // —— 合并：选多条 → 调模型 → 预览确认前不动库 ——
    check('有两条以上时可以点合并', [...rootEl.querySelectorAll('button')].some((b) => (b.textContent ?? '').trim() === '合并'));
    await clickExactButton('合并');
    check('进入合并选择模式', headerTitle() === '合并记忆', `实际「${headerTitle()}」`);
    check('合并按钮初始不可用', has('合并选中的 0 条'));
    await clickRow('左膝做过前交叉韧带手术，深蹲不宜超过自重');
    check('选中一条后计数变化', has('合并选中的 1 条'));
    await clickRow('习惯早上六点训练');
    check('选中两条后可以合并', has('合并选中的 2 条'));

    const mergeCalls: any[] = [];
    const encMerge = new TextEncoder();
    stubFetch(async (url, init) => {
      mergeCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(
            encMerge.encode(
              // 此时启用中的是前面验证过的 Anthropic 配置，帧格式按 Anthropic 来
              `data: ${JSON.stringify({
                type: 'content_block_delta',
                index: 0,
                delta: {
                  type: 'text_delta',
                  text: '{"content":"左膝做过手术，避免自重深蹲；习惯早上六点训练","category":"health"}',
                },
              })}\n\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
            ),
          );
          c.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    await clickExactButton('合并选中的 2 条');
    const mergeDialogOk = await waitFor(() => dialogOpen() && has('确认合并'));
    check('模型返回后先打开合并确认卡', mergeDialogOk, text().slice(-160));
    eq('合并请求确实调用了模型', mergeCalls.length, 1);
    const mergeSent = mergeCalls[0]?.body.messages as { role: string; content: string }[];
    check(
      '发送给模型的是选中的两条记忆',
      mergeSent.some((m) => m.content.includes('左膝做过前交叉韧带手术')) &&
        mergeSent.some((m) => m.content.includes('习惯早上六点训练')),
    );
    check(
      '合并请求不包含模型配置和 API Key',
      !JSON.stringify(mergeCalls[0]?.body).includes('sk-') &&
        !JSON.stringify(mergeCalls[0]?.body).includes('apiKey'),
    );
    const mergePreviewBox = rootEl.querySelector(
      'textarea[aria-label="合并后的记忆"]',
    ) as HTMLTextAreaElement | null;
    eq(
      '确认卡里预填模型提炼出的记忆',
      mergePreviewBox?.value,
      '左膝做过手术，避免自重深蹲；习惯早上六点训练',
    );
    const beforeConfirm = await listAIMemories();
    eq('确认之前库里仍然是原来两条', beforeConfirm.length, 2);
    check(
      '确认之前没有写入合并后的新记忆',
      !beforeConfirm.some((m) => m.content.includes('避免自重深蹲')),
    );
    await typeIntoTextarea('合并后的记忆', '左膝做过手术，不宜自重深蹲；习惯早上六点训练');
    await clickExactButton('确认合并');
    const mergedOk = await waitForAsync(async () => {
      const now = await listAIMemories();
      return now.length === 1 && now[0]?.content === '左膝做过手术，不宜自重深蹲；习惯早上六点训练';
    });
    check('点确认后两条旧记忆合并为一条', mergedOk);
    const mergedList = await listAIMemories();
    eq('合并后的分类沿用预览选择', mergedList[0]?.category, 'health');
    eq('旧条目是软删除保留的', (await db.aiMemories.get(beforeConfirm[0]!.id))?.deletedAt != null, true);
    check('列表里显示合并后的记忆', has('左膝做过手术，不宜自重深蹲；习惯早上六点训练'));
    eq(
      '列表里只剩合并后的这一条',
      rootEl.querySelectorAll('.card--flush .row').length,
      1,
    );
    check('列表里不再显示旧条目', !has('左膝做过前交叉韧带手术，深蹲不宜超过自重'));
    check('合并完成后退出了选择模式', headerTitle() === '长期记忆', `实际「${headerTitle()}」`);
    restoreFetch();

    await clickAria('返回');
    check('回到会话列表', headerTitle() === 'AI助手', `实际「${headerTitle()}」`);
    check('列表里出现长期记忆入口', has('助手记住的 1 条事实'));
  });

  console.log('\n▸ 会话压缩');
  await step('会话压缩', async () => {
    const prov = await getActiveProvider();
    const thread = await createAIThread(prov!.id);
    for (let i = 1; i <= 16; i += 1) {
      await appendAIMessage(thread.id, i % 2 === 1 ? 'user' : 'assistant', `旧消息 ${i}`);
    }
    const msgs = await listAIMessages(thread.id);
    // 只覆盖前 4 条；第 5 条起应该仍然按原文发送
    await updateAIThread(thread.id, {
      summary: '用户之前说要备战半马，每周跑三次。',
      summaryUpToSeq: msgs[3]!.seq,
    });
    await settle();
    check('会话列表能看到这条长会话', has('旧消息 1'));
    await clickThread('旧消息 1');
    check('历史消息照常全部显示', has('旧消息 16'));

    const calls: { body: any }[] = [];
    const enc = new TextEncoder();
    stubFetch(async (_url, init) => {
      calls.push({ body: JSON.parse(init.body) });
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(
            enc.encode(
              `data: {"choices":[{"delta":{"content":"收到"}}]}\n\ndata: [DONE]\n\n`,
            ),
          );
          c.close();
        },
      });
      return new Response(stream, { status: 200 });
    });

    await typeIntoTextarea('输入消息', '继续');
    await click('发送');
    const sentOk = await waitFor(() => calls.length === 1);
    check('请求发出去了', sentOk);
    const bodyMessages = calls[0]?.body.messages as { role: string; content: string }[];
    const firstUser = bodyMessages.find((m) => m.role === 'user');
    check('首条用户消息带上了前情提要', firstUser?.content.includes('## 这次会话的前情提要') === true);
    check('摘要内容在里面', firstUser?.content.includes('备战半马') === true);
    check(
      '摘要覆盖到的旧消息不再逐条重发',
      !bodyMessages.some((m) => m.content === '旧消息 1'),
    );
    check(
      '摘要之后的原文照常发送',
      bodyMessages.some((m) => m.content === '旧消息 5'),
    );
    check('刚问的那句也在里面', bodyMessages.some((m) => m.content === '继续'));

    await clickAria('返回');
    restoreFetch();
  });

  console.log('\n▸ 切走页面后继续接收');
  await step('切走页面后继续接收', async () => {
    // 上一段用的可能是 Anthropic 协议；这里明着用一份 OpenAI 的，桩只造了它的 SSE
    const prov = await createAIProvider({
      label: '后台冒烟',
      protocol: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-ui-bg',
      model: 'bg-model',
      maxTokens: 0,
    });
    await setActiveProvider(prov.id);
    const thread = await createAIThread(prov.id);
    await appendAIMessage(thread.id, 'user', '后台接收测试');
    await settle();
    await clickThread('后台接收测试');

    const enc = new TextEncoder();
    const sse = (text: string) => `data: {"choices":[{"delta":{"content":"${text}"}}]}\n\n`;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    stubFetch(async () => {
      const stream = new ReadableStream<Uint8Array>({
        async start(c) {
          c.enqueue(enc.encode(sse('后台也能')));
          await gate;
          c.enqueue(enc.encode(`${sse('答完')}data: [DONE]\n\n`));
          c.close();
        },
      });
      return new Response(stream, { status: 200 });
    });

    await typeIntoTextarea('输入消息', '切走会不会断？');
    await click('发送');
    const started = await waitFor(() => has('后台也能'));
    check('流开始吐字了', started);

    // 关键动作：回到会话列表（这会卸载聊天界面）
    await clickAria('返回');
    check('已经离开会话', headerTitle() === 'AI助手', `实际「${headerTitle()}」`);
    const mid = await listAIMessages(thread.id);
    check('半截回复此刻还没落库', !mid.some((m) => m.content.includes('后台也能')));

    // 组件走了，请求这边才吐出后半段
    release();
    const saved = await waitForAsync(async () =>
      (await listAIMessages(thread.id)).some(
        (m) => m.role === 'assistant' && m.content === '后台也能答完',
      ),
    );
    check('切走后流仍然跑完并完整落库', saved);

    // 回来还能看到这条回答，且不是停在「停止」状态
    await clickThread('后台接收测试');
    const shown = await waitFor(() => has('后台也能答完'));
    check('重新进入会话能看到完整回答', shown);
    check('没有残留的流式状态', !has('停止'));

    // 下一段从标签根开始找会话
    await clickAria('返回');
    restoreFetch();
  });

  console.log('\n▸ AI 助手：工具调用');
  await step('AI 助手：工具调用', async () => {
    // 造一场 10-13 的硬拉：8 组重量次数各不相同。摘要里它只会显示成
    // 「硬拉 8组（最重一组 140kg×3）」—— 那正是最初那个 bug 的现场。
    // 这一段要证明的是：模型能自己把逐组数字查回来
    const dl = (await listExercises()).find((e) => e.name === '硬拉')!;
    const sess = await startSession('拉日');
    const we = await addWorkoutExercise(sess.id, dl.id);
    const plan: [number, number][] = [
      [100, 5],
      [120, 3],
      [140, 3],
      [140, 2],
      [130, 4],
      [125, 6],
      [120, 8],
      [110, 10],
    ];
    for (const [weightKg, reps] of plan) {
      await addSet({ workoutExerciseId: we.id, sessionId: sess.id, exerciseId: dl.id, weightKg, reps });
    }
    // addSet 把 completedAt 写成「此刻」，日期得回头改。
    // 会话和**每一组**都要改：范围查询走的是组的 completedAt 索引
    const at1013 = (h: number, m: number) => new Date(2026, 9, 13, h, m).getTime();
    await updateSession(sess.id, {
      startedAt: at1013(19, 0),
      endedAt: at1013(20, 30),
      status: 'completed',
    });
    for (const s of await listSetsBySession(sess.id)) {
      await updateSet(s.id, { completedAt: at1013(20, 0) });
    }

    const prov2 = await createAIProvider({
      label: '工具冒烟',
      protocol: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-ui-tools',
      model: 'tool-model',
      maxTokens: 0,
    });
    await setActiveProvider(prov2.id);
    const thread2 = await createAIThread(prov2.id);
    // 先塞一条提问，只为了在列表里给这条会话一个**唯一的**可点文字
    await appendAIMessage(thread2.id, 'user', '我 10-13 硬拉做了哪几组？');
    await settle();
    await click('我 10-13 硬拉做了哪几组');
    check('进入了这条会话', rootEl.querySelector('.tabbar') === null);

    // ── 两轮的工具对话 ──
    // 第一轮不回答，只调工具（参数还切成三帧送来）；第二轮才给最终答案
    const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
    const enc = new TextEncoder();
    let hit = 0;
    const callId = 'call_dl_1';
    /** 一道 SSE 流由若干个 data: 帧拼成 */
    const sseRes = (parts: string[]) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            for (const p of parts) c.enqueue(enc.encode(p));
            c.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    const frame = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;
    const txt = (t: string) =>
      frame({ choices: [{ delta: { content: t } }] });
    const openCall = frame({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: 'function',
                function: { name: 'get_workouts', arguments: '' },
              },
            ],
          },
        },
      ],
    });
    const argChunk = (frag: string) =>
      frame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: frag } }] } }] });
    const endCall = frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
    const toolArgs = '{"exercise":"硬拉","from":"2026-10-13","to":"2026-10-13"}';
    const ANSWER = '那天 8 组：100×5、120×3、140×3、140×2、130×4、125×6、120×8、110×10。';

    stubFetch(async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      hit += 1;
      if (hit === 1) {
        return sseRes([
          openCall,
          argChunk(toolArgs.slice(0, 18)),
          argChunk(toolArgs.slice(18, 34)),
          argChunk(toolArgs.slice(34)),
          endCall,
          'data: [DONE]\n\n',
        ]);
      }
      return sseRes([txt(ANSWER), 'data: [DONE]\n\n']);
    });

    await typeIntoTextarea('输入消息', '再说一遍每一组');
    await click('发送');
    const twoRoundsOk = await waitForAsync(async () => calls.length === 2);
    check('模型要求查数据后，第二轮请求真的发出去了', twoRoundsOk, `实际发了 ${calls.length} 次`);

    // 第一次出站：带上了工具表，但还没有任何结果
    const tools = calls[0]?.body.tools as { type: string; function: { name: string } }[] | undefined;
    eq('第一次出站就带上了工具表（8 读 + 17 写）', tools?.length, 25);
    check('工具表里有 get_workouts', (tools ?? []).some((t) => t.function?.name === 'get_workouts'));
    check('写工具也在里面', (tools ?? []).some((t) => t.function?.name === 'create_exercise'));
    // 工具定义是每次请求都发出去的东西，Key 绝不能混进来
    check(
      '出站的工具定义里没有 Key 和模型配置',
      !/apikey|baseurl|sk-/i.test(JSON.stringify(tools ?? [])),
    );
    eq('工具按 OpenAI 兼容的写法包了一层 function', tools?.[0]?.type, 'function');
    check(
      '第一次出站里还没有任何工具结果',
      !JSON.stringify(calls[0]?.body.messages).includes('"role":"tool"'),
    );

    // 第二次出站：assistant 的 tool_calls，以及紧随其后配对的 tool 消息
    const sent = calls[1]?.body.messages as {
      role: string;
      content: unknown;
      tool_call_id?: string;
      tool_calls?: { id: string; function: { name: string } }[];
    }[];
    const wire = sent.find((m) => m.role === 'assistant' && (m.tool_calls?.length ?? 0) > 0);
    check('assistant 轮次带着 tool_calls 回传了', wire !== undefined);
    eq('回传的调用 id 与收到的一致', wire?.tool_calls?.[0]?.id, callId);
    eq('回传的工具名一致', wire?.tool_calls?.[0]?.function?.name, 'get_workouts');
    const resultMsg = sent.find((m) => m.role === 'tool' && m.tool_call_id === callId);
    check('配对了一条 role:"tool" 的消息', resultMsg !== undefined);

    // 这一条是整个改动的目的：模型手里是逐组数字，
    // 而不是摘要里那句「8组（最重一组 140kg×3）」
    const payload = JSON.parse(String(resultMsg?.content ?? '{}')) as {
      sessions?: { exercises?: { sets: { weightKg: number; reps: number }[] }[] }[];
    };
    eq(
      '模型拿到的是 8 组各自的数字',
      (payload.sessions?.[0]?.exercises?.[0]?.sets ?? [])
        .map((s) => `${s.weightKg}×${s.reps}`)
        .join(','),
      '100×5,120×3,140×3,140×2,130×4,125×6,120×8,110×10',
    );

    const answerOk = await waitFor(() => has('100×5、120×3'));
    check('最终答案上屏', answerOk, text().slice(-160));
    check('界面上多了一行工具活动', has('硬拉 10-13'));

    const msgs = await listAIMessages(thread2.id);
    eq('两轮工具对话只落一条回复', msgs.filter((m) => m.role === 'assistant').length, 1);
    const reply = msgs.at(-1);
    eq('回复整体是成功的', reply?.finish, 'ok');
    check('落库的回复是完整文本', (reply?.content ?? '').includes('110×10'));
    eq('回复带上了工具活动记录', reply?.toolCalls?.length, 1);
    eq('记录的这次调用', reply?.toolCalls?.[0]?.name, 'get_workouts');
    eq('状态是成功', reply?.toolCalls?.[0]?.status, 'ok');
    eq('那一行中文', reply?.toolCalls?.[0]?.label, '硬拉 10-13~10-13');

    // ── 扁平化：带 tool_calls 的轮次绝不进历史 ──
    await typeIntoTextarea('输入消息', '那我下次该练多少？');
    await click('发送');
    const thirdOk = await waitForAsync(async () => calls.length === 3);
    check('第三次请求发出去了', thirdOk, `实际发了 ${calls.length} 次`);
    const thirdRaw = JSON.stringify(calls[2]?.body);
    // 这一条是「工具消息永不落库」的端到端证明，也是它 400 不掉的保证
    check('出站消息里再没有 tool_calls', !thirdRaw.includes('tool_calls'));
    check('也没有悬空的 role:"tool" 消息', !thirdRaw.includes('"role":"tool"'));
    check('上一次的回答照常当历史发出去', thirdRaw.includes('110×10'));

    // ── 重开界面后活动行还在 ──
    await clickAria('返回');
    await click('那天 8 组');
    const backOk = await waitFor(() => has('硬拉 10-13'));
    check('重新进入会话后工具活动仍然显示', backOk, text().slice(-160));
    check('历史回答也在', has('100×5、120×3'));

    // ── Anthropic 原生协议：结果收在 user 轮的 tool_result 块里 ──
    const anth2 = await createAIProvider({
      label: '工具冒烟（原生）',
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'sk-ant-tools',
      model: 'claude-sonnet-4-5',
      maxTokens: 1024,
    });
    await setActiveProvider(anth2.id);
    await settle();

    hit = 0;
    const useId = 'toolu_1';
    stubFetch(async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      hit += 1;
      if (hit === 1) {
        // 无参工具：Args 只有 content_block_start 里那个 input:{}（那不是参数），
        // 收口时按空串处理成 {}
        return sseRes([
          frame({ type: 'message_start', message: { id: 'msg_1', role: 'assistant' } }),
          frame({
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'tool_use', id: useId, name: 'get_goals', input: {} },
          }),
          frame({ type: 'content_block_stop', index: 0 }),
          frame({ type: 'message_delta', delta: { stop_reason: 'tool_use' } }),
          frame({ type: 'message_stop' }),
        ]);
      }
      return sseRes([
        frame({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: '你现在有 1 个目标。' },
        }),
        frame({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }),
        frame({ type: 'message_stop' }),
      ]);
    });

    await typeIntoTextarea('输入消息', '我现在有哪些目标？');
    await click('发送');
    const anthOk = await waitForAsync(async () => calls.length >= 5);
    check('Anthropic 那边也走了两轮', anthOk, `实际 ${calls.length} 次请求`);
    eq('Anthropic 打的是 /messages', calls[3]?.url, 'https://api.anthropic.com/v1/messages');
    check(
      'Anthropic 的工具用 input_schema',
      ((calls[3]?.body.tools ?? []) as { input_schema?: unknown }[]).every(
        (t) => t.input_schema !== undefined,
      ),
    );
    const a2 = calls[4]?.body.messages as { role: string; content: unknown }[];
    const aWire = a2.find((m) => m.role === 'assistant' && Array.isArray(m.content));
    check('assistant 轮的 content 是内容块数组', aWire !== undefined);
    check('里面有 tool_use 块', JSON.stringify(aWire?.content).includes('"type":"tool_use"'));
    const aResult = a2.find(
      (m) => m.role === 'user' && JSON.stringify(m.content).includes('tool_result'),
    );
    check('工具结果收在 user 轮的 tool_result 块里', aResult !== undefined);
    check(
      'tool_result 的 id 对得上',
      JSON.stringify(aResult?.content).includes(`"tool_use_id":"${useId}"`),
    );
    check(
      '结果里是库里的真实目标',
      JSON.stringify(aResult?.content).includes('增重到 73kg'),
    );
    const anthAnswerOk = await waitFor(() => has('你现在有 1 个目标'));
    check('Anthropic 那边的最终答案也上屏了', anthAnswerOk, text().slice(-160));

    // ── 工具轮次用尽：不再判失败，最后要一个基于已有结果的回答 ──
    const capCalls: { url: string; headers: Record<string, string>; body: any }[] = [];
    let capHit = 0;
    const CAP_ROUNDS = 12;
    const CAP_ANSWER = '根据已经查到的目标，你现在有一个：增重到 73kg。';
    stubFetch(async (url, init) => {
      capCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      capHit += 1;
      if (capHit < CAP_ROUNDS) {
        // 前四次都只会调工具，模拟一个在库里绕圈、迟迟不肯收口的模型
        return sseRes([
          frame({ type: 'message_start', message: { id: `msg_cap_${capHit}`, role: 'assistant' } }),
          frame({
            type: 'content_block_start',
            index: 0,
            content_block: {
              type: 'tool_use',
              id: `toolu_cap_${capHit}`,
              name: 'get_goals',
              input: {},
            },
          }),
          frame({ type: 'content_block_stop', index: 0 }),
          frame({ type: 'message_delta', delta: { stop_reason: 'tool_use' } }),
          frame({ type: 'message_stop' }),
        ]);
      }
      return sseRes([
        frame({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: CAP_ANSWER },
        }),
        frame({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }),
        frame({ type: 'message_stop' }),
      ]);
    });

    await typeIntoTextarea('输入消息', '把所有目标再查一遍');
    await click('发送');
    const capOk = await waitForAsync(async () => capCalls.length === CAP_ROUNDS);
    check(
      `工具轮次用尽时正好发满 ${CAP_ROUNDS} 次请求`,
      capOk,
      `实际 ${capCalls.length} 次`,
    );
    check(
      `前 ${CAP_ROUNDS - 1} 次都带着工具表`,
      capCalls
        .slice(0, CAP_ROUNDS - 1)
        .every((c) => (c.body.tools as unknown[] | undefined)?.length === 25),
    );
    eq('最后一次不再提供工具', capCalls[CAP_ROUNDS - 1]?.body.tools, undefined);
    check(
      '最后一次要求模型用已有结果收口',
      String(capCalls[CAP_ROUNDS - 1]?.body.system ?? '').includes('工具预算已用完'),
    );
    const capAnswerOk = await waitFor(() => has('根据已经查到的目标'));
    check('轮次用尽后仍给出回答', capAnswerOk, text().slice(-160));
    check('不再是「查询次数太多」', !has('查询次数太多'));
    check('告诉用户这次是基于已查到的内容', has('工具查询轮次已用完'));
    const capReply = (await listAIMessages(thread2.id)).at(-1);
    eq('这一轮回复正常落库', capReply?.finish, 'ok');
    check('落库的是最终回答', (capReply?.content ?? '').includes('增重到 73kg'));

    // ── DSML 泄漏：模型把工具调用当正文吐出来时，客户端也要能执行 ──
    // 用户真机上遇到的形态：全角双竖线、三个 invoke、参数 string="true"、
    // 空参数的 invoke。标记还必须被藏起来，不能糊到气泡里
    await setActiveProvider(prov2.id);
    await settle();
    const DSML_ANSWER = '按查询结果：10-13 硬拉 8 组，目前有 1 个目标。';
    const DSML_MARKUP =
      '<｜｜DSML｜｜ calls>\n' +
      '<｜｜DSML｜｜ invoke name="get_workouts">\n' +
      '<｜｜DSML｜｜ parameter name="from" string="true">2026-10-13</｜｜DSML｜｜ parameter>\n' +
      '<｜｜DSML｜｜ parameter name="to" string="true">2026-10-13</｜｜DSML｜｜ parameter>\n' +
      '<｜｜DSML｜｜ parameter name="exercise" string="true">硬拉</｜｜DSML｜｜ parameter>\n' +
      '</｜｜DSML｜｜ invoke>\n' +
      '<｜｜DSML｜｜ invoke name="get_goals">\n\n</｜｜DSML｜｜ invoke>\n' +
      '</｜｜DSML｜｜ calls>';
    const dsmlCalls: { body: any }[] = [];
    let dsmlHit = 0;
    stubFetch(async (_url, init) => {
      dsmlCalls.push({ body: JSON.parse(init.body) });
      dsmlHit += 1;
      if (dsmlHit === 1) {
        const chunks: string[] = [];
        // 故意按 11 个字符切帧，把标签和参数都从中间切开
        for (let i = 0; i < DSML_MARKUP.length; i += 11) {
          chunks.push(txt(DSML_MARKUP.slice(i, i + 11)));
        }
        return sseRes([...chunks, 'data: [DONE]\n\n']);
      }
      return sseRes([txt(DSML_ANSWER), 'data: [DONE]\n\n']);
    });

    await typeIntoTextarea('输入消息', '帮我看看我今天该练什么');
    await click('发送');
    const dsmlOk = await waitForAsync(async () => dsmlCalls.length === 2);
    check('DSML 工具调用后发出了带结果的第二轮请求', dsmlOk, `实际 ${dsmlCalls.length} 次`);
    const dsmlWire = (
      dsmlCalls[1]?.body.messages as {
        role: string;
        tool_calls?: { id: string; function: { name: string; arguments: string } }[];
      }[]
    ).find((m) => m.role === 'assistant' && (m.tool_calls?.length ?? 0) > 0);
    eq('两个 invoke 都变成了 tool_calls', dsmlWire?.tool_calls?.length, 2);
    eq(
      '调用名按出现顺序',
      (dsmlWire?.tool_calls ?? []).map((c) => c.function.name).join(','),
      'get_workouts,get_goals',
    );
    eq(
      'string="true" 的参数原样变成字符串',
      JSON.parse(dsmlWire?.tool_calls?.[0]?.function.arguments ?? '{}').exercise,
      '硬拉',
    );
    const dsmlToolMsg = (
      dsmlCalls[1]?.body.messages as { role: string; tool_call_id?: string; content?: string }[]
    ).find((m) => m.role === 'tool' && m.tool_call_id === dsmlWire?.tool_calls?.[0]?.id);
    check('硬拉的结果回到了模型手里', dsmlToolMsg?.content?.includes('100') === true);
    const dsmlGoalMsg = (
      dsmlCalls[1]?.body.messages as { role: string; tool_call_id?: string; content?: string }[]
    ).find((m) => m.role === 'tool' && m.tool_call_id === dsmlWire?.tool_calls?.[1]?.id);
    check('无参 get_goals 也拿到了目标', dsmlGoalMsg?.content?.includes('增重到 73kg') === true);
    const dsmlAnswerOk = await waitFor(() => has('按查询结果：10-13 硬拉 8 组'));
    check('DSML 那一轮之后的最终回答上屏', dsmlAnswerOk, text().slice(-200));
    check('原始 DSML 标记没有上屏', !text().includes('DSML') && !text().includes('｜｜DSML'));
    check('工具活动里能看到这次查询', has('硬拉 10-13'));
    const dsmlReply = (await listAIMessages(thread2.id)).at(-1);
    eq('落库的回复是最终答案', dsmlReply?.content, DSML_ANSWER);
    eq(
      '落库的工具记录包含两条',
      (dsmlReply?.toolCalls ?? []).map((t) => t.name).join(','),
      'get_workouts,get_goals',
    );

    // ── 长按气泡：默认复制整条，同时进入可改选状态 ──
    const copied: string[] = [];
    Object.defineProperty(dom.window.navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          copied.push(value);
        },
      },
    });
    const touchEv = (type: string, x: number, y: number, touches: unknown[]) => {
      const ev = new dom.window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'touches', { value: touches });
      return ev;
    };
    const bubbles = [...rootEl.querySelectorAll<HTMLElement>('.chat__bubble')];
    const answerBubble = bubbles.find((b) => (b.textContent ?? '').includes('按查询结果：10-13'));
    check('找到了要长按的回答气泡', answerBubble !== undefined);
    if (answerBubble) {
      // 太短不算长按
      answerBubble.dispatchEvent(
        touchEv('touchstart', 50, 100, [{ identifier: 7, clientX: 50, clientY: 100 }]),
      );
      await act(async () => {
        await new Promise((r) => setTimeout(r, 150));
      });
      answerBubble.dispatchEvent(touchEv('touchend', 50, 100, []));
      await act(async () => {});
      eq('短按不会触发复制', copied.length, 0);

      // 按住约半秒：默认复制整条，同时全选文字
      answerBubble.dispatchEvent(
        touchEv('touchstart', 50, 100, [{ identifier: 7, clientX: 50, clientY: 100 }]),
      );
      await act(async () => {
        await new Promise((r) => setTimeout(r, 480));
      });
      const copyOk = await waitForAsync(async () => copied.length === 1);
      check('长按后复制了整条气泡文字', copyOk, `实际复制了 ${copied.length} 次`);
      eq('复制内容是气泡全文', copied[0], DSML_ANSWER);
      check('给出了复制成功提示', has('已复制整条消息'));
      check(
        '气泡进入可拖动改选状态',
        answerBubble.classList.contains('chat__bubble--selecting'),
      );
      await act(async () => {});
      eq(
        '选区默认覆盖整条气泡',
        dom.window.getSelection()?.toString() ?? '',
        DSML_ANSWER,
      );
      answerBubble.dispatchEvent(touchEv('touchend', 50, 100, []));
      await act(async () => {});

      // 点别处退出改选状态
      const screenEl = rootEl.querySelector<HTMLElement>('.screen.chat');
      screenEl?.dispatchEvent(touchEv('touchstart', 5, 5, [{ identifier: 8, clientX: 5, clientY: 5 }]));
      await act(async () => {});
      screenEl?.dispatchEvent(touchEv('touchend', 5, 5, []));
      check(
        '点别处后退出改选状态',
        !answerBubble.classList.contains('chat__bubble--selecting'),
      );
      eq('选区也跟着清掉', dom.window.getSelection()?.toString() ?? '', '');

      // 手指一滑（滚动）不算长按
      answerBubble.dispatchEvent(
        touchEv('touchstart', 50, 100, [{ identifier: 9, clientX: 50, clientY: 100 }]),
      );
      await act(async () => {
        await new Promise((r) => setTimeout(r, 80));
      });
      answerBubble.dispatchEvent(
        touchEv('touchmove', 50, 130, [{ identifier: 9, clientX: 50, clientY: 130 }]),
      );
      await act(async () => {
        await new Promise((r) => setTimeout(r, 480));
      });
      answerBubble.dispatchEvent(touchEv('touchend', 50, 130, []));
      await act(async () => {});
      eq('滑动取消长按、不会重复复制', copied.length, 1);
    }
    delete (dom.window.navigator as unknown as { clipboard?: unknown }).clipboard;

    await clickAria('返回');
    check('返回后回到会话列表', headerTitle() === 'AI助手', `实际「${headerTitle()}」`);
  });
  restoreFetch();

  console.log('\n▸ AI 助手：写操作（先弹卡，点了才写）');
  await step('AI 助手：写操作（先弹卡，点了才写）', async () => {
    // 这一段钉的是那一层闸本身，四条路径各走一遍：
    //   确认 → 才写 ／ 取消 → 不写 ／ 卡开着时按停止 → 不挂死 ／ 一轮两个写 → 两张卡
    // 每一条都在「弹卡之后、点按钮之前」断言库里没变 —— 那才是这轮的承诺
    const prov3 = await createAIProvider({
      label: '写操作冒烟',
      protocol: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-ui-write',
      model: 'write-model',
      maxTokens: 0,
    });
    await setActiveProvider(prov3.id);
    const thread3 = await createAIThread(prov3.id);
    await appendAIMessage(thread3.id, 'user', '帮我把保加利亚分腿蹲加进动作库');
    await settle();
    await click('帮我把保加利亚分腿蹲加进动作库');
    check('进入了写操作这条会话', rootEl.querySelector('.tabbar') === null);

    const enc = new TextEncoder();
    const sse = (parts: string[]) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            for (const p of parts) c.enqueue(enc.encode(p));
            c.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    const frame = (p: unknown) => `data: ${JSON.stringify(p)}\n\n`;
    const answer = (t: string) => sse([frame({ choices: [{ delta: { content: t } }] }), 'data: [DONE]\n\n']);
    /** 一次工具调用，参数照旧切成两帧送来 */
    const calls$ = (list: { id: string; name: string; args: string }[]) =>
      sse([
        frame({
          choices: [
            {
              delta: {
                tool_calls: list.map((c, i) => ({
                  index: i,
                  id: c.id,
                  type: 'function',
                  function: { name: c.name, arguments: '' },
                })),
              },
            },
          ],
        }),
        ...list.map((c, i) =>
          frame({ choices: [{ delta: { tool_calls: [{ index: i, function: { arguments: c.args } }] } }] }),
        ),
        frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
        'data: [DONE]\n\n',
      ]);

    const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
    /** 按顺序安排每次请求回什么。用完之后的请求走下面的兜底并记一笔 */
    const queue: (() => Response)[] = [];
    let unexpected = 0;
    stubFetch(async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      const next = queue.shift();
      if (!next) {
        unexpected += 1;
        return answer('（测试没有安排这次请求的回复）');
      }
      return next();
    });

    const exCountBefore = (await listExercises(true)).length;
    /**
     * 当前确认卡正文的文字。
     *
     * 不能拿整页 `has()` 判断卡上有什么 —— 屏幕上还挂着用户那句
     * 「帮我把相扑硬拉和泽奇深蹲都加上」，两个名字都在里面
     */
    const cardText = () =>
      [...rootEl.querySelectorAll('.chat__confirm')].map((n) => n.textContent ?? '').join(' ');

    // ── 确认路径 ──
    queue.push(() =>
      calls$([
        {
          id: 'call_new_ex',
          name: 'create_exercise',
          args: '{"name":"保加利亚分腿蹲","muscleGroup":"legs","equipment":"dumbbell","secondaryMuscles":["glutes"]}',
        },
      ]),
    );
    queue.push(() => answer('我整理好了，你确认一下卡片。'));

    await typeIntoTextarea('输入消息', '帮我把保加利亚分腿蹲加进动作库');
    await click('发送');
    const cardOk = await waitFor(() => has('确认写入'));
    check('确认卡弹出来了', cardOk, text().slice(-200));
    check('卡标题写清了要干什么', has('新增动作'));
    check('卡上列了要写的字段', has('保加利亚分腿蹲') && has('主要肌群') && has('哑铃'));
    check('卡上说明了确认前不会写', has('没有点确认之前'));
    check('两个按钮都在', has('取消') && has('确认写入'));
    // 这一条是整段的中心：卡在屏幕上，而库里还没有它
    check(
      '弹卡之后、点确认之前，动作库里还没有它',
      !(await listExercises(true)).some((e) => e.name === '保加利亚分腿蹲'),
    );
    eq('动作库行数也没变', (await listExercises(true)).length, exCountBefore);

    await clickExactButton('确认写入');
    const wroteOk = await waitForAsync(async () =>
      (await listExercises(true)).some((e) => e.name === '保加利亚分腿蹲'),
    );
    check('点了确认之后才真的写进去', wroteOk);
    check('卡收起来了', !has('确认写入'));

    const afterConfirmOk = await waitForAsync(async () => calls.length >= 2);
    check('确认之后循环继续，第二轮请求发出去了', afterConfirmOk, `实际 ${calls.length} 次`);
    const sentAfter = JSON.stringify(calls[1]?.body.messages);
    check('回给模型的是配对好的工具结果', sentAfter.includes('"role":"tool"'));
    check('结果里带上了新动作的 id', sentAfter.includes('保加利亚分腿蹲'));
    check('结果里没有 Key', !sentAfter.includes('sk-ui-write'));

    const msgs1 = await listAIMessages(thread3.id);
    const reply1 = msgs1.filter((m) => m.role === 'assistant').at(-1);
    eq('这一轮落了一条回复', reply1?.finish, 'ok');
    eq('回复挂了工具记录', reply1?.toolCalls?.length, 1);
    eq('记录的是这次写', reply1?.toolCalls?.[0]?.name, 'create_exercise');
    eq('状态是成功', reply1?.toolCalls?.[0]?.status, 'ok');
    const activityOk = await waitFor(() => has('新增动作 保加利亚分腿蹲'));
    check('活动行显示的是「写完了什么」而不是工具名', activityOk, text().slice(-160));

    // ── 取消路径 ──
    queue.push(() =>
      calls$([
        {
          id: 'call_cancel',
          name: 'create_exercise',
          args: '{"name":"哈克深蹲","muscleGroup":"legs","equipment":"machine"}',
        },
      ]),
    );
    queue.push(() => answer('那你想改成什么？'));

    const exCountBeforeCancel = (await listExercises(true)).length;
    const reqBefore = calls.length;
    await typeIntoTextarea('输入消息', '再加一个哈克深蹲');
    await click('发送');
    const card2 = await waitFor(() => has('确认写入'));
    check('第二张卡也弹出来了', card2, text().slice(-200));
    await clickExactButton('取消');
    check('取消之后卡收起来了', !has('确认写入'));
    check(
      '取消之后动作库里没有它',
      !(await listExercises(true)).some((e) => e.name === '哈克深蹲'),
    );
    eq('动作库行数一点没变', (await listExercises(true)).length, exCountBeforeCancel);

    const cancelOk = await waitForAsync(async () => calls.length > reqBefore + 1);
    check('取消不会打断这一轮，模型照常收到结果继续答', cancelOk, `实际 ${calls.length} 次`);
    const canceledSent = JSON.stringify(calls[calls.length - 1]?.body.messages);
    // 工具结果是 `content` 里的一**串** JSON，所以引号在整份 body 里是转义过的
    check('回给模型的是「用户拒绝了」', canceledSent.includes('denied'));
    check('并明说不要重试', canceledSent.includes('不要重试'));

    const msgs2 = await listAIMessages(thread3.id);
    const reply2 = msgs2.filter((m) => m.role === 'assistant').at(-1);
    eq('落库记录标成 denied 而不是 error', reply2?.toolCalls?.[0]?.status, 'denied');
    const deniedLineOk = await waitFor(() => has('（已取消）'));
    check('活动行标成「已取消」', deniedLineOk, text().slice(-160));

    // ── 卡开着时按停止 ──
    // 不测这条的话，「等确认的 promise 必须能被 abort 解开」那个坑会在真机上
    // 以「界面永远转圈、输入框再也回不来」的形式出现
    queue.push(() =>
      calls$([
        {
          id: 'call_stop',
          name: 'create_exercise',
          args: '{"name":"暂停测试动作","muscleGroup":"core","equipment":"bodyweight"}',
        },
      ]),
    );
    const exCountBeforeStop = (await listExercises(true)).length;
    await typeIntoTextarea('输入消息', '再加一个暂停测试动作');
    await click('发送');
    const card3 = await waitFor(() => has('确认写入'));
    check('第三张卡弹出来了', card3, text().slice(-200));
    await clickExactButton('停止');
    const composerBack = await waitFor(() => has('发送'));
    check('按停止之后这一轮真的结束了（没有挂死）', composerBack, text().slice(-200));
    check(
      '停止也当成「没确认」，库里没有它',
      !(await listExercises(true)).some((e) => e.name === '暂停测试动作'),
    );
    eq('动作库行数还是一样', (await listExercises(true)).length, exCountBeforeStop);
    const msgs3 = await listAIMessages(thread3.id);
    const reply3 = msgs3.filter((m) => m.role === 'assistant').at(-1);
    eq('这条回复落库时是「被打断」', reply3?.finish, 'stopped');

    // ── 一轮里两个写调用 ──
    // 刻意串行两张卡：一次只让用户决定一件事，而且第二次 plan 读到的是
    // 第一个写完之后的状态
    queue.push(() =>
      calls$([
        { id: 'call_two_a', name: 'create_exercise', args: '{"name":"相扑硬拉","muscleGroup":"legs","equipment":"barbell"}' },
        { id: 'call_two_b', name: 'create_exercise', args: '{"name":"泽奇深蹲","muscleGroup":"legs","equipment":"barbell"}' },
      ]),
    );
    queue.push(() => answer('两个都加好了。'));

    await typeIntoTextarea('输入消息', '帮我把相扑硬拉和泽奇深蹲都加上');
    await click('发送');
    const firstCardOk = await waitFor(() => has('确认写入') && cardText().includes('相扑硬拉'));
    check('第一张卡先弹出来', firstCardOk, text().slice(-200));
    check('第二张卡没有抢在前面', !cardText().includes('泽奇深蹲'), cardText());
    await clickExactButton('确认写入');
    const secondCardOk = await waitFor(() => has('确认写入') && cardText().includes('泽奇深蹲'));
    check('第一个写完之后才弹第二张', secondCardOk, text().slice(-200));
    await clickExactButton('确认写入');
    const bothOk = await waitForAsync(async () => {
      const names = (await listExercises(true)).map((e) => e.name);
      return names.includes('相扑硬拉') && names.includes('泽奇深蹲');
    });
    check('两个都写进去了', bothOk);
    const msgs4 = await listAIMessages(thread3.id);
    const reply4 = msgs4.filter((m) => m.role === 'assistant').at(-1);
    eq('一条回复挂两条工具记录', reply4?.toolCalls?.length, 2);

    // ── 补录训练：卡上必须逐组 ──
    const liveForLog = await startSession('正在练的');
    const liveId = liveForLog.id;
    const logDay = '2026-10-09';
    queue.push(() =>
      calls$([
        {
          id: 'call_log',
          name: 'log_workout',
          args: JSON.stringify({
            date: logDay,
            exercises: [
              {
                exercise: '杠铃深蹲',
                sets: [
                  { weightKg: 60, reps: 10, isWarmup: true },
                  { weightKg: 100, reps: 5 },
                  { weightKg: 100, reps: 5 },
                ],
              },
              { exercise: '引体向上', sets: [{ reps: 8 }, { reps: 6 }] },
            ],
          }),
        },
      ]),
    );
    queue.push(() => answer('补录好了。'));

    const logFrom = new Date(2026, 9, 9).getTime();
    const logTo = new Date(2026, 9, 10).getTime();
    await typeIntoTextarea('输入消息', '帮我补录昨天深蹲 60kg 热身 10 个，100kg 两组各 5 个，还有引体 8 个 6 个');
    await click('发送');
    const logCardOk = await waitFor(() => has('确认写入') && has('杠铃深蹲'));
    check('补录卡弹出来了', logCardOk, text().slice(-300));
    // 这一条直接对着最初那个 bug：几组重量次数不同的动作被打包成一行
    check('每一组单独一行，重量次数都在', has('60kg × 10 次（热身）'), text().slice(-400));
    check('第二组也在', has('100kg × 5 次'));
    check('仅次数的动作不写 0kg', has('8 次、6 次'), text().slice(-400));
    check('卡上给了合计', has('2 个动作 · 5 组'));
    eq('弹卡时那天还是空的（确认前不写）', (await getWorkoutLogInRange(logFrom, logTo)).length, 0);

    await clickExactButton('确认写入');
    const loggedOk = await waitForAsync(async () => (await getWorkoutLogInRange(logFrom, logTo)).length === 1);
    check('确认之后补录落库', loggedOk);
    const backLog = await getWorkoutLogInRange(logFrom, logTo);
    eq('两个动作', backLog[0]?.exercises.length, 2);
    const backSets = backLog[0]?.exercises.find((e) => e.name === '杠铃深蹲')?.sets ?? [];
    eq('逐组数字与模型给的一致', backSets.map((s) => `${s.weightKg}×${s.reps}`).join(','), '60×10,100×5,100×5');
    eq('热身标记留着', backSets.filter((s) => s.isWarmup).length, 1);
    // 补录绝不能挂到进行中那次训练上
    const live = (await listSessions()).find((s) => s.id === liveId);
    eq('进行中的训练还是进行中', live?.status, 'in_progress');

    // ── 追加到已有的训练：绝不新建一次 ──
    // 用户在真机上失败的就是这一条：「把一组补录并合并到 9 月 26 日的某次训练中」
    // —— 它只能新建一次训练。先手写一次同一天的训练，凑出「一天两次」这个真实形态
    const appendDay = logDay;
    const appendFirstId = backLog[0]!.sessionId;
    const appendSecondId = 'ui-append-second';
    const appendSecondWe = 'ui-append-second-we';
    const appendSquatEx = (await listExercises(true)).find((e) => e.name === '杠铃深蹲')!;
    const appendNoon = new Date(2026, 9, 9, 12, 0, 0).getTime();
    await db.sessions.add({
      id: appendSecondId, startedAt: appendNoon, endedAt: appendNoon, status: 'completed',
      title: '同一天另一次', createdAt: appendNoon, updatedAt: appendNoon, deletedAt: null,
    });
    await db.workoutExercises.add({
      id: appendSecondWe, sessionId: appendSecondId, exerciseId: appendSquatEx.id, order: 0,
      exerciseNameSnapshot: '杠铃深蹲', createdAt: appendNoon, updatedAt: appendNoon, deletedAt: null,
    });
    await db.sets.add({
      id: 'ui-append-second-set', workoutExerciseId: appendSecondWe, sessionId: appendSecondId,
      exerciseId: appendSquatEx.id, setIndex: 1, weightKg: 80, reps: 5, isWarmup: false,
      completedAt: appendNoon, createdAt: appendNoon, updatedAt: appendNoon, deletedAt: null,
    });

    // 这两次数号是多少，由 src 自己算；测试不另写一套数法
    const appendLabels = buildSessionLabels(await listSessions());
    const appendWhich = appendLabels.get(appendFirstId)?.which ?? 1;

    queue.push(() =>
      calls$([
        {
          id: 'call_append',
          name: 'append_to_session',
          args: JSON.stringify({
            session: appendDay,
            which: appendWhich,
            exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 110, reps: 3 }] }],
          }),
        },
      ]),
    );
    queue.push(() => answer('并进去了。'));

    const appendSetsBefore = (await listSetsBySession(appendFirstId)).length;
    await typeIntoTextarea('输入消息', '把一组 110kg 3 个的深蹲补录到那天那次训练里');
    await click('发送');
    const appendCardOk = await waitFor(() => has('确认写入') && cardText().includes('接在已有的'));
    check('追加卡弹出来了', appendCardOk, text().slice(-300));
    check('卡上点名是当天第几次', cardText().includes(`第 ${appendWhich} 次`), cardText());
    check('卡上说清是并进已有的组后面', cardText().includes('接在已有的 3 组后面'), cardText());
    check('卡上摆出目标那一次让用户核对', cardText().includes('目标'), cardText());
    eq(
      '弹卡这一刻那一次训练一组都没多（确认前不写）',
      (await listSetsBySession(appendFirstId)).length,
      appendSetsBefore,
    );
    eq('弹卡时那天仍然只有两次训练', (await getWorkoutLogInRange(logFrom, logTo)).length, 2);

    await clickExactButton('确认写入');
    const appendOk = await waitForAsync(
      async () => (await listSetsBySession(appendFirstId)).length === appendSetsBefore + 1,
    );
    check('确认之后那一组真的写进去了', appendOk);
    const appendSetsAfter = await listSetsBySession(appendFirstId);
    eq(
      '新补的那一组在最后',
      `${appendSetsAfter.at(-1)?.weightKg}×${appendSetsAfter.at(-1)?.reps}`,
      '110×3',
    );
    eq('那天**还是两次**训练，没有多出一次', (await getWorkoutLogInRange(logFrom, logTo)).length, 2);
    eq('另一次训练一组都没被动', (await listSetsBySession(appendSecondId)).length, 1);
    const appendMsgs = await listAIMessages(thread3.id);
    const appendReply = appendMsgs.filter((m) => m.role === 'assistant').at(-1);
    eq('落库记录里记的是这次追加', appendReply?.toolCalls?.at(-1)?.name, 'append_to_session');
    eq('状态是成功', appendReply?.toolCalls?.at(-1)?.status, 'ok');

    // 取消路径：卡弹出来了、用户点了取消，那个组就不该存在
    queue.push(() =>
      calls$([
        {
          id: 'call_append_cancel',
          name: 'append_to_session',
          args: JSON.stringify({
            session: appendDay,
            which: appendWhich,
            exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 120, reps: 1 }] }],
          }),
        },
      ]),
    );
    queue.push(() => answer('好，那就不记。'));

    const appendBeforeCancel = (await listSetsBySession(appendFirstId)).length;
    await typeIntoTextarea('输入消息', '算了，这条不记了');
    await click('发送');
    const appendCancelOk = await waitFor(() => has('确认写入') && cardText().includes('120kg'));
    check('追加的取消卡也弹出来了', appendCancelOk, text().slice(-300));
    await clickExactButton('取消');
    check('取消之后卡收起来了', !has('确认写入'));
    eq('取消之后那一组没有落库', (await listSetsBySession(appendFirstId)).length, appendBeforeCancel);
    const appendCancelSent = JSON.stringify(calls[calls.length - 1]?.body.messages);
    check('回给模型的是「用户拒绝了」', appendCancelSent.includes('denied'));

    // 收尾：手写的那一次软删掉（连它的组一起），别影响后面的步骤
    await deleteSession(appendSecondId);

    // ── 建身体指标：同样是先弹卡 ──
    // 这一条对应用户报的原话：「AI 建不了指标，只能自己回指标页手建」
    queue.push(() =>
      calls$([
        {
          id: 'call_new_metric',
          name: 'create_measure_type',
          args: JSON.stringify({
            label: '皮褶厚度',
            unit: 'mm',
            category: 'other',
            decimals: 0,
            components: ['胸', '腹', '腿'],
            tracked: true,
          }),
        },
      ]),
    );
    queue.push(() => answer('指标建好了。'));

    const metricTypesBefore = (await listMeasureTypes(true)).length;
    await typeIntoTextarea('输入消息', '帮我建一个皮褶厚度指标，胸腹腿三项，单位毫米，加进每日记录');
    await click('发送');
    const metricCardOk = await waitFor(
      () => has('确认写入') && cardText().includes('皮褶厚度'),
    );
    check('建指标的确认卡弹出来了', metricCardOk, text().slice(-300));
    // 卡标题在 .chat__confirm 之外，只能按整页找
    check('卡标题是「新增指标」', has('新增指标'), text().slice(-300));
    check('卡上列了三个分项', cardText().includes('胸 / 腹 / 腿'), cardText());
    check(
      '卡上说明会加入每日记录',
      cardText().includes('每日记录') && cardText().includes('加入'),
      cardText(),
    );
    check('卡上说明了确认前不会写', cardText().includes('没有点确认之前'), cardText());
    eq(
      '弹卡之后、点确认之前，指标库一行都没多',
      (await listMeasureTypes(true)).length,
      metricTypesBefore,
    );

    await clickExactButton('确认写入');
    const metricOk = await waitForAsync(async () =>
      (await listMeasureTypes(true)).some((t) => t.label === '皮褶厚度'),
    );
    check('确认之后指标才出现在库里', metricOk);
    const newMetric = (await listMeasureTypes(true)).find((t) => t.label === '皮褶厚度')!;
    eq(
      '分项名按模型给的落库',
      newMetric.components.map((c) => c.label).join('/'),
      '胸/腹/腿',
    );
    eq('按模型说的加进了每日记录', newMetric.isTracked, true);
    eq('单位落的是毫米', newMetric.unit, 'mm');

    // ── 建自动计算指标：卡上要写出算法、来源和当前算得的值 ──
    queue.push(() =>
      calls$([
        {
          id: 'call_derived_metric',
          name: 'create_derived_metric',
          args: JSON.stringify({ label: 'AI 最大握力', source: '晨间握力', agg: 'max' }),
        },
      ]),
    );
    queue.push(() => answer('自动计算的指标建好了。'));

    const morningSrc = (await listMeasureTypes(true)).find((t) => t.label === '晨间握力')!;
    const derivedTypesBefore = (await listMeasureTypes(true)).length;
    await typeIntoTextarea('输入消息', '再建一个自动取历史最大值的握力指标');
    await click('发送');
    const derivedCardOk = await waitFor(
      () => has('确认写入') && cardText().includes('AI 最大握力'),
    );
    check('自动计算指标的确认卡弹出来了', derivedCardOk, text().slice(-300));
    check('卡标题是「建自动指标」', has('建自动指标'), text().slice(-300));
    check(
      '卡上写清了算法与来源',
      cardText().includes('全历史最大值') && cardText().includes('晨间握力'),
      cardText(),
    );
    check('卡上给出当前算得的值', cardText().includes('64.0'), cardText());
    eq(
      '弹卡之后、点确认之前，指标库一行都没多',
      (await listMeasureTypes(true)).length,
      derivedTypesBefore,
    );

    await clickExactButton('确认写入');
    const derivedOk = await waitForAsync(async () =>
      (await listMeasureTypes(true)).some((t) => t.label === 'AI 最大握力'),
    );
    check('确认之后自动计算指标才落库', derivedOk);
    const aiDerived = (await listMeasureTypes(true)).find((t) => t.label === 'AI 最大握力')!;
    eq('算法按模型给的落库', aiDerived.derived?.agg, 'max');
    eq('来源按 id 落库', aiDerived.derived?.sourceTypeId, morningSrc.id);
    eq('自动计算的指标没被加进每日记录', aiDerived.isTracked, false);

    // ── 建训练计划：计划不是已经发生的训练，同样先弹卡 ──
    queue.push(() =>
      calls$([
        {
          id: 'call_new_plan',
          name: 'create_training_plan',
          args: JSON.stringify({
            title: 'AI 腿日',
            kind: 'template',
            role: 'session',
            items: [
              { exercise: '杠铃深蹲', targetSets: 3, targetReps: 8, targetWeightKg: 100 },
            ],
            notes: '最后一组留 1 次余力',
          }),
        },
      ]),
    );
    queue.push(() => answer('计划建好了，点「开始」才真正开始训练。'));

    const plansBefore = (await listWorkoutPlans()).length;
    const inProgressBefore = (await listSessions()).filter(
      (s) => s.status === 'in_progress',
    ).length;
    await typeIntoTextarea('输入消息', '帮我做一个腿日模板');
    await click('发送');
    const planCardOk = await waitFor(() => has('确认写入') && cardText().includes('AI 腿日'));
    check('建计划的确认卡弹出来了', planCardOk, text().slice(-300));
    // 卡标题与正文不在同一个容器里，标题只能按整页找
    check('卡标题是「新建训练计划」', has('新建训练计划'), text().slice(-300));
    check(
      '卡上写清了形态与用途',
      cardText().includes('可复用模板') && cardText().includes('正式训练'),
      cardText(),
    );
    check('卡上逐动作列出目标', cardText().includes('3 组 · 100kg × 8'), cardText());
    check('卡上带了备注', cardText().includes('最后一组留 1 次余力'), cardText());
    eq(
      '弹卡之后、点确认之前，计划库一行都没多',
      (await listWorkoutPlans()).length,
      plansBefore,
    );

    await clickExactButton('确认写入');
    const planOk = await waitForAsync(async () =>
      (await listWorkoutPlans()).some((p) => p.title === 'AI 腿日'),
    );
    check('确认之后计划才落库', planOk);
    const aiPlan = (await listWorkoutPlans()).find((p) => p.title === 'AI 腿日')!;
    eq('来源记为 AI', aiPlan.source, 'ai');
    eq('形态按模型给的落库', aiPlan.status, 'template');
    eq('动作目标是模型给的那一组', aiPlan.items[0]?.targetWeightKg, 100);
    // 建计划不能顺手建出训练 —— 启动必须由用户点
    eq(
      '建计划没有擅自开始训练',
      (await listSessions()).filter((s) => s.status === 'in_progress').length,
      inProgressBefore,
    );

    eq('没有任何一次请求是「计划外」的', unexpected, 0);

    // 收尾：把进行中那次丢掉、退回列表。留着 in_progress 会让后面的步骤
    // 一进训练页就看到「继续训练」，测的就成了别的东西
    await discardSession(liveId);
    await clickAria('返回');
    check('看完写操作后回到会话列表', headerTitle() === 'AI助手', `实际「${headerTitle()}」`);

    // ── 会话列表左滑删除与回收站 ──
    const swipeThread = await createAIThread(prov3.id);
    await appendAIMessage(swipeThread.id, 'user', '左滑删除测试会话');
    await appendAIMessage(swipeThread.id, 'assistant', '这条回复会先进回收站');
    await settle();
    check('待删除会话出现在列表', has('左滑删除测试会话'));

    const swipeCard = [...rootEl.querySelectorAll('.thread-card')].find(
      (n) => (n.querySelector('.thread-card__title')?.textContent ?? '').trim() === '左滑删除测试会话',
    );
    check('找到要左滑的会话卡', swipeCard !== undefined);
    const swipeFg = swipeCard?.closest('.thread-swipe')?.querySelector<HTMLElement>(
      '.thread-swipe__foreground',
    );
    check('会话卡有可拖动的前景层', swipeFg !== undefined);
    const swipeTouch = (type: string, x: number, y: number, touches: unknown[]) => {
      const ev = new dom.window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'touches', { value: touches });
      return ev;
    };
    if (swipeFg) {
      swipeFg.dispatchEvent(
        swipeTouch('touchstart', 300, 200, [{ identifier: 31, clientX: 300, clientY: 200 }]),
      );
      await act(async () => {});
      swipeFg.dispatchEvent(
        swipeTouch('touchmove', 200, 202, [{ identifier: 31, clientX: 200, clientY: 202 }]),
      );
      await act(async () => {});
      swipeFg.dispatchEvent(swipeTouch('touchend', 200, 202, []));
      await settle();
      check(
        '左滑后卡片让出删除按钮的位置',
        (swipeFg.style.transform ?? '').includes('translateX(-76px)'),
        `实际样式：${swipeFg.getAttribute('style') ?? '(空)'}`,
      );
    }
    await clickAria('删除 左滑删除测试会话');
    const swipeDeleted = await waitForAsync(
      async () => !(await listAIThreads()).some((t) => t.id === swipeThread.id),
    );
    check('点删除后会话从列表移到回收站', swipeDeleted);
    check('删除后给出回收站提示', await waitFor(() => has('已移到回收站')));
    check('会话列表里不再显示被删会话', !has('左滑删除测试会话'));
    check('列表出现回收站入口', await waitFor(() => has('1 个已删除会话') && has('回收站')));

    await clickAria('回收站');
    check('进入回收站页面', headerTitle() === '回收站', `实际「${headerTitle()}」`);
    check('回收站列出被删会话', has('左滑删除测试会话'));
    check('回收站写明自动清空期限', has('天后自动清空'), text().slice(-300));

    await clickExactButton('恢复');
    const restoredOk = await waitForAsync(async () =>
      (await listAIThreads()).some((t) => t.id === swipeThread.id),
    );
    check('点恢复后会话回到列表', restoredOk);
    check('回收站恢复后变空', await waitFor(() => has('回收站是空的')));
    await clickAria('返回');
    check('返回列表能看到恢复的会话', await waitFor(() => has('左滑删除测试会话')));

    // 彻底删除：必须先确认，确认之前库里还在
    await deleteAIThread(swipeThread.id);
    await settle();
    await clickAria('回收站');
    check('再次进入回收站', await waitFor(() => has('左滑删除测试会话')));
    await click('彻底删除');
    check('彻底删除先弹确认', dialogOpen() && has('永久删除，无法恢复'));
    check('确认前会话还在库里', (await db.aiThreads.get(swipeThread.id)) !== undefined);
    await clickDialogButton('彻底删除');
    const purgedOk = await waitForAsync(async () =>
      (await db.aiThreads.get(swipeThread.id)) === undefined &&
      (await db.aiMessages.where('threadId').equals(swipeThread.id).toArray()).length === 0,
    );
    check('确认后会话和消息彻底删除', purgedOk);
    check('彻底删除后回收站空了', await waitFor(() => has('回收站是空的')));

    // 满 7 天自动清空：进入回收站页面时顺手清理
    const expiredThread = await createAIThread(prov3.id);
    await appendAIMessage(expiredThread.id, 'user', '过期回收站会话');
    await deleteAIThread(expiredThread.id);
    await db.aiThreads.update(expiredThread.id, {
      deletedAt: Date.now() - 8 * 24 * 60 * 60 * 1000,
    });
    await settle();
    await clickAria('返回');
    await settle();
    await clickAria('回收站');
    const expiredPurged = await waitForAsync(
      async () => (await db.aiThreads.get(expiredThread.id)) === undefined,
    );
    check('进入回收站时自动清掉超过 7 天的会话', expiredPurged);
    check('自动清空后页面显示空回收站', await waitFor(() => has('回收站是空的')));
    await clickAria('返回');
    check('回到会话列表继续测推理回传', headerTitle() === 'AI助手', `实际「${headerTitle()}」`);

    // ── DeepSeek 思考模式：reasoning_content 跨工具轮与跨对话回传 ──
    const reasonThread = await createAIThread(prov3.id);
    await appendAIMessage(reasonThread.id, 'user', '推理回传测试');
    await settle();
    await clickThread('推理回传测试');
    queue.push(() =>
      sse([
        frame({ choices: [{ delta: { reasoning_content: '先查一下今天的目标' } }] }),
        frame({
          choices: [
            {
              delta: {
                reasoning_content: '该调工具了',
                tool_calls: [
                  {
                    index: 0,
                    id: 'reason_call_1',
                    type: 'function',
                    function: { name: 'get_goals', arguments: '{}' },
                  },
                ],
              },
            },
          ],
        }),
        frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
        'data: [DONE]\n\n',
      ]),
    );
    queue.push(() =>
      sse([
        frame({ choices: [{ delta: { reasoning_content: '根据结果回答' } }] }),
        frame({ choices: [{ delta: { content: '这是推理后的回答' } }] }),
        'data: [DONE]\n\n',
      ]),
    );
    await typeIntoTextarea('输入消息', '帮我看看今天目标');
    await click('发送');
    const reasonAnswerOk = await waitFor(() => has('这是推理后的回答'));
    check('思考模式工具循环能正常回答', reasonAnswerOk, text().slice(-240));
    const reasonRound2 = calls[calls.length - 1]?.body;
    const reasonToolMsg = (reasonRound2?.messages ?? []).find(
      (m: any) => m.role === 'assistant' && Array.isArray(m.tool_calls),
    );
    eq(
      '工具调用轮把 reasoning_content 原样回传给 API',
      reasonToolMsg?.reasoning_content,
      '先查一下今天的目标该调工具了',
    );
    const reasonSaved = (await listAIMessages(reasonThread.id)).filter(
      (m) => m.role === 'assistant',
    );
    const finalReasonMsg = reasonSaved[reasonSaved.length - 1];
    eq('最终回答的 reasoning_content 落库', finalReasonMsg?.reasoningContent, '根据结果回答');

    queue.push(() => answer('好的，记住了。'));
    await typeIntoTextarea('输入消息', '那明天呢');
    await click('发送');
    check('下一次提问也能正常回答', await waitFor(() => has('好的，记住了。')));
    const reasonNextReq = calls[calls.length - 1]?.body;
    const historyAnswer = (reasonNextReq?.messages ?? []).find(
      (m: any) => m.role === 'assistant' && m.content === '这是推理后的回答',
    );
    eq(
      '历史回答的 reasoning_content 随请求回传',
      historyAnswer?.reasoning_content,
      '根据结果回答',
    );

    await clickAria('返回');
    check('推理回传测试后回到会话列表', headerTitle() === 'AI助手', `实际「${headerTitle()}」`);
  });
  restoreFetch();

  console.log('\n▸ 模型配置（原生）');
  await step('模型配置（原生）', async () => {
    // 这一屏此前一次都没被打开过，而 1.4 恰好改了它最关键的那条判据：
    // 原来用 `location.protocol === 'https:'` 判混合内容，在 Capacitor 里
    // `capacitor://localhost` 既不是 https 也不是 http ⇒ 恒为 false ⇒ **永远不告警**。
    // 原生下真正拦人的是 ATS，判据换成了地址本身，于是多了「哪些地址算局域网」
    // 这个新逻辑 —— 它必须两种结果都验到：该警的警、不该警的不警。
    // 判错的两种代价都真实：对局域网地址乱警是凭空吓人，放过了公网 http 则是
    // 用户点了发送才失败，而报错完全看不出是 ATS 干的
    setNative(true);
    try {
      await clickTab('训练');
      await clickAria('设置');
      await click('模型配置');
      check('进入了模型配置页', headerTitle() === '模型配置', `实际「${headerTitle()}」`);
      await clickExactButton('新建');
      check('弹出了新建配置表单', has('新建配置'), `实际：${text().slice(0, 160)}`);

      // 看图能力默认关着：给纯文本模型发图会直接 400
      const visionChip = (label: string) =>
        [...rootEl.querySelectorAll('button')].find(
          (b) => b.textContent?.trim() === label,
        );
      check('配置表单里有看图能力选项', has('看图能力'));
      check('有「能看图（多模态）」选项', visionChip('能看图（多模态）') !== undefined);
      eq(
        '默认选的是只能看文字',
        visionChip('只能看文字')?.getAttribute('aria-pressed'),
        'true',
      );
      await click('能看图（多模态）');
      eq(
        '点一下就切到能看图',
        visionChip('能看图（多模态）')?.getAttribute('aria-pressed'),
        'true',
      );
      await click('只能看文字');
      eq(
        '能切回来',
        visionChip('只能看文字')?.getAttribute('aria-pressed'),
        'true',
      );

      const warn = 'iOS 默认不允许发出明文 http 请求';
      await typeInto('接口地址', 'http://example.com/v1');
      check('原生下公网明文 http 会告警', has(warn), `实际：${text().slice(0, 200)}`);
      await typeInto('接口地址', 'http://192.168.1.5:11434/v1');
      // 先确认这一串真的进了输入框：下面几条都是「不出现某个东西」的断言，
      // 输入没填进去的话它们会因为地址为空而全部空过 —— 那是假绿
      check(
        '地址确实填进去了（否则下面几条是空过）',
        has('http://192.168.1.5:11434/v1/chat/completions'),
      );
      check('原生下私有网段不告警', !has(warn));
      await typeInto('接口地址', 'http://ollama:11434/v1');
      check('原生下不带点的内网名不告警', !has(warn));
      await typeInto('接口地址', 'https://api.example.com/v1');
      check('原生下 https 不告警', !has(warn));
      check('原生下说 Key 存在 app 的本地数据库里', has('app 的本地数据库里'));

      // 网页分支的同一句话是另一套说法，别把两平台的文案弄串
      setNative(false);
      await render(createElement(App));
      check('切回网页后那句话跟着变', has('浏览器本地数据库里'));
      check('网页下不再出现原生专属的告警文案', !has(warn));
    } finally {
      // 中途抛异常时把标志还回去：留着 true 会让后面每个步骤都跑在原生分支上，
      // 而那正是最难看懂的一类连带失败
      setNative(false);
    }
  });

  console.log('\n▸ 图表刻度');
  await step('图表刻度', async () => {
    // 直接渲染 BarChart 而不是点进「进步」页：这里要验的是刻度算法在**特定数据**
    // 下的表现，而 1250/1800 这种峰值靠点界面是造不出来的
    const { BarChart } = await import('../src/components/charts/BarChart');
    const bars = (values: number[]) =>
      values.map((value, i) => ({ key: `w${i}`, value, label: `w${i}` }));
    const svgText = () =>
      [...rootEl.querySelectorAll('svg text')].map((t) => t.textContent ?? '');

    // 峰值 1800 会让刻度落在 0 / 500 / 1000 / 1500 / 2000。轴标签原来用
    // Math.round(t / 1000)，1500 被写成「2k」，和 2000 那条线同名 ——
    // 同一根轴上两个 2k，而 1500 的高度旁边写着 2000
    await render(createElement(BarChart, { bars: bars([1800, 900, 640]), yUnit: 'kg' }));
    const ticks = svgText();
    check('y 轴刻度互不重名', new Set(ticks).size === ticks.length, `实际：${ticks.join(' / ')}`);
    check('1500 老实写成 1.5k', ticks.includes('1.5k'), `实际：${ticks.join(' / ')}`);

    // 一根柱子都没有值时（只练自重、或只记了热身），数值轴没有意义。原来会走到
    // niceScale(0, 1) 的兜底，轴刻变成 0 / 0.3 / 0.5 / 0.8 / 1，单位还是 kg
    await render(createElement(BarChart, { bars: bars([0, 0, 0]), yUnit: 'kg' }));
    const zero = svgText();
    check(
      '全零时不画数值轴',
      !zero.some((t) => t === '0.3' || t === '0.5' || t === '0.8'),
      `实际：${zero.join(' / ')}`,
    );
    check(
      '全零时给出解释',
      zero.includes('这段时间没有可统计的容量'),
      `实际：${zero.join(' / ')}`,
    );

    // 只有一个数据点（新用户第一次称重、只测过一次的化验项）时，首尾刻度是同一个
    // 日期。原来两个标签都照印，左下一个「8/1」、右下一个「8/1」
    const { LineChart } = await import('../src/components/charts/LineChart');
    await render(
      createElement(LineChart, {
        series: [
          {
            key: 'w',
            label: '体重',
            color: '#3987e5',
            points: [{ x: new Date('2026-08-01T00:00:00').getTime(), y: 71 }],
          },
        ],
        formatX: () => '8/1',
        formatTooltip: () => '8月1日',
      }),
    );
    const onePoint = svgText();
    check(
      '只有一个数据点时日期只印一次',
      onePoint.filter((t) => t === '8/1').length === 1,
      `实际：${onePoint.join(' / ')}`,
    );
  });

  console.log('\n▸ 人体图');
  await step('人体图', async () => {
    // 和「图表刻度」一样把组件直接挂到 root，不点进任何标签页：这里要验的是
    // 组件在**特定数据**下的表现，而「25 组/周」这种量靠点界面造不出来。
    // 直接挂还有一个好处 —— 这一节和「统计放在哪个标签页」的决定完全解耦。
    const { BodyFigure } = await import('../src/components/BodyFigure');
    const { muscleIntensity, muscleLoadWindow } = await import('../src/lib/calc');
    const {
      ANTERIOR_SHAPES,
      heatRamp,
      MUSCLE_TO_GROUP,
      neutralFill,
      NEUTRAL_MUSCLE_KEYS,
      POSTERIOR_SHAPES,
      heatColorOf,
    } = await import('../src/components/bodyData');

    // 窗口是一个 28 天（4 周整）的**绝对**区间。这里故意不挂当前时间：
    // 「每周组数」是除以窗口长度的商，窗口跟着今天动的话期望值就得跟着算，
    // 而「期望值也用被测代码算出来」的断言等于没测。
    const from = new Date(2026, 7, 1);
    const to = new Date(2026, 7, 29);
    let seq = 0;
    const mk = (exerciseId: string, day: number, weightKg = 60, isWarmup = false) => {
      seq += 1;
      const t = new Date(2026, 7, day, 19).getTime();
      return {
        id: `fig-set-${seq}`,
        workoutExerciseId: `fig-we-${seq}`,
        sessionId: 'fig-sess',
        exerciseId,
        setIndex: seq,
        weightKg,
        reps: 5,
        isWarmup,
        completedAt: t,
        createdAt: t,
        updatedAt: t,
        deletedAt: null,
      };
    };
    const many = (exerciseId: string, n: number, weightKg = 60) =>
      Array.from({ length: n }, (_, i) => mk(exerciseId, 2 + (i % 26), weightKg));

    // 兼练肌群给半组，和 calc 里的 SECONDARY_MUSCLE_WEIGHT 一致 ——
    // 卧推那 12 组要额外给肩和手臂各加 6 组
    const weights: Record<string, { muscle: string; weight: number }[]> = {
      'fig-bench': [
        { muscle: 'chest', weight: 1 },
        { muscle: 'shoulders', weight: 0.5 },
        { muscle: 'arms', weight: 0.5 },
      ],
      'fig-row': [{ muscle: 'back', weight: 1 }],
      'fig-squat': [{ muscle: 'legs', weight: 1 }],
      'fig-press': [{ muscle: 'shoulders', weight: 1 }],
      'fig-run': [{ muscle: 'cardio', weight: 1 }],
    };
    const byExercise = (id: string) => weights[id];

    const sets = [
      ...many('fig-bench', 12),
      ...many('fig-row', 40),
      ...many('fig-squat', 100),
      ...many('fig-press', 24),
      ...many('fig-run', 8),
      mk('fig-bench', 3, 40, true), // 热身组：一组都不该进统计
    ];
    const win = muscleLoadWindow(sets, from, to, byExercise);
    const intensity = muscleIntensity(win);
    const levelOf = (m: string): string => intensity.find((r) => r.muscle === m)?.level ?? '';

    // 先钉住这一节依赖的数字。图是照着这些档位画的，档位错了图必然错
    eq('窗口长度是 28 天', win.days, 28);
    eq('换算成 4 周', win.weeks, 4);
    eq('窗口内的原始组数（热身组不算）', win.setCount, 184);
    eq('卧推 12 组 ÷ 4 周 = 3 组/周 → 不足', levelOf('chest'), 'low');
    eq('背 40 组 ÷ 4 周 = 10 组/周 → 达标（下边界闭）', levelOf('back'), 'in');
    eq('腿 100 组 ÷ 4 周 = 25 组/周 → 偏多', levelOf('legs'), 'over');
    eq(
      '肩 = 24 组 + 卧推 12 组的一半 = 30 组 ÷ 4 周 = 7.5 组/周 → 接近达标',
      levelOf('shoulders'),
      'near',
    );
    eq('臀部组数算出来是 30', win.byMuscle.find((r) => r.muscle === 'shoulders')?.sets, 30);
    eq('没练过的臀是「未练到」', levelOf('glutes'), 'none');

    // 现场取 DOM：每次 render 之后旧节点就作废了，缓存成变量会读到上一次的图。
    // 只取**数据层**的多边形 —— 每张图下面还垫了一层同形状的底色层，
    // 它是用来补上游数据里肌肉之间那些缝的，不参与配色
    const polys = (): Element[] => [
      ...rootEl.querySelectorAll('svg.bodyfig__svg g.bodyfig__data polygon'),
    ];
    const muscleOf = (p: Element) => p.getAttribute('data-muscle') ?? '';
    const polysOf = (m: string) => polys().filter((p) => muscleOf(p) === m);
    /** 某一肌肉/肌群实际用到的填充色。多于一种就说明它被画花了 */
    const fillsOf = (m: string) => [
      ...new Set(polysOf(m).map((p) => p.getAttribute('fill') ?? '')),
    ];
    const fillOf = (m: string) => fillsOf(m).join(',');

    await render(createElement(BodyFigure, { intensity, setCount: win.setCount }));

    const svgs = [...rootEl.querySelectorAll('svg.bodyfig__svg')];
    eq('正面背面两张图都在', svgs.length, 2);
    eq('两张图的 aria-label 是正面和背面', svgs.map((s) => s.getAttribute('aria-label')).join('/'), '正面/背面');
    // 66 这个数是写死的，故意的：vendor 进来的几何数据哪天换了版本、条数变了，
    // 得有人看一眼，而不是让断言跟着数据一起变（一起变就等于没断言）
    eq('多边形一条不少', polys().length, 66);
    eq(
      '这个数就是几何数据里的总条数',
      [...ANTERIOR_SHAPES, ...POSTERIOR_SHAPES].reduce((n, s) => n + s.points.length, 0),
      66,
    );

    // 垫底层：形状和数据层一一对应，颜色全部一样。它存在的理由是上游数据在
    // 肌肉之间留了缝（胸骨、脊柱、大腿之间），不垫底那些缝里露的是页面背景色 ——
    // 图会看起来像被切成碎块的机甲
    const basePolys = [...rootEl.querySelectorAll('svg.bodyfig__svg g.bodyfig__base polygon')];
    eq('垫底层和数据层一样多', basePolys.length, polys().length);
    eq(
      '垫底层是一整块同色的身体底色',
      [...new Set(basePolys.map((p) => p.getAttribute('fill') ?? ''))].join(','),
      heatColorOf('none'),
    );
    eq('垫底层不带任何数据属性', basePolys.filter((p) => p.getAttribute('data-muscle') !== null).length, 0);

    const bare = polys().filter((p) => muscleOf(p) === '');
    check('每块多边形都带 data-muscle', bare.length === 0, `${bare.length} 块没有`);
    const unknown = [...new Set(polys().map(muscleOf))].filter((m) => !(m in MUSCLE_TO_GROUP));
    check('data-muscle 全是映射表认识的键', unknown.length === 0, unknown.join(','));

    // 同一块肌肉会有左右两瓣（胸 2 条、大腿 6 条）。颜色由肌群决定而不是由多边形
    // 决定，所以这两瓣不可能不一样 —— 这条断言守的就是那个机制
    const split = [...new Set(polys().map(muscleOf))].filter((m) => fillsOf(m).length > 1);
    check('同一块肌肉的多边形同色', split.length === 0, split.join(','));

    eq('肩前束和肩后束同色（同属肩）', fillOf('front-deltoids'), fillOf('back-deltoids'));
    eq('肩的颜色是「接近达标」那一档', fillOf('front-deltoids'), heatColorOf('near'));
    eq('背的颜色是「达标」那一档', fillOf('upper-back'), heatColorOf('in'));
    eq('腿的颜色是「偏多」那一档', fillOf('quadriceps'), heatColorOf('over'));
    eq('胸的颜色是「不足」那一档', fillOf('chest'), heatColorOf('low'));

    // 「没练到」最容易做错的样子是留白/透明 —— 那和「图没画出来」看起来一样
    eq('没练过的臀用「未练到」色，不是留白', fillOf('gluteal'), heatColorOf('none'));
    check('「未练到」也是个真的颜色值', heatColorOf('none').startsWith('#'), heatColorOf('none'));
    check(
      '「未练到」和「不足」分得出来（否则这一档白设了）',
      heatColorOf('none') !== heatColorOf('low'),
      `${heatColorOf('none')} vs ${heatColorOf('low')}`,
    );

    // 头颈不属于任何肌群，只用来把轮廓画全
    eq(
      '头颈用中性色，不参与统计',
      [...new Set(NEUTRAL_MUSCLE_KEYS.map(fillOf))].join('/'),
      neutralFill(),
    );

    // 档位同时挂在 data-level 上，测试和后续排查都不必靠颜色反推
    const levelAttrs = (m: string) => [...new Set(polysOf(m).map((p) => p.getAttribute('data-level') ?? ''))];
    eq('臀的档位是 none', levelAttrs('gluteal').join(','), 'none');
    eq('头的档位是 neutral', levelAttrs('head').join(','), 'neutral');

    eq('图例五档各一行', rootEl.querySelectorAll('.bodyfig__legend-item').length, heatRamp().length);
    const missingLegend = heatRamp().filter((s) => !has(s.label) || !has(s.hint));
    check(
      '图例把五档的名字和区间都写出来了',
      missingLegend.length === 0,
      missingLegend.map((s) => s.level).join(','),
    );

    // 有氧和其他**在人体图上没有位置**，必须在这行文字里出现。静默丢掉的话，
    // 只跑跑步机的人整本记录会从统计里消失 —— 那是遗漏导致的谎话
    const offLine = (): string => rootEl.querySelector('.bodyfig__off')?.textContent ?? '';
    check('有氧不上图，但必须出现在图下面', has('有氧'), text());
    check('这一行连着组数一起给', /有氧 2\.0 组\/周/.test(offLine()), offLine());
    check('这一行标明了它不上图', has('不画在人体图上'));
    // 反过来：0 组的不列。列一行「其他 0.0 组/周」等于什么都没说，
    // 而窗口空的时候它还会紧跟图里那句「这段时间没有训练记录」再讲一遍
    check('没练过的「其他」不占这一行', !/其他/.test(offLine()), offLine());

    // ② 组件自己不带表格、也没有「看表格」开关。表回到了统计页里、就在图下面，
    //    而且比这里原来那张多两列（容量、占比）—— 表是图的补充而不是替代，
    //    所以不该做成切换，也不该再有一份同内容的表。
    //    「色不是唯一线索」由图例 + 统计页那张表一起满足
    eq('组件自己不带表格', rootEl.querySelectorAll('.bodyfig__table').length, 0);
    eq('没有「看表格」开关', rootEl.querySelectorAll('.bodyfig__toggle').length, 0);
    eq(
      '图例始终在场（不跟表格二选一）',
      rootEl.querySelectorAll('.bodyfig__legend-item').length,
      heatRamp().length,
    );
    eq('两张图也始终在场', rootEl.querySelectorAll('svg.bodyfig__svg').length, 2);

    // ③ 这段窗口一次都没练。全灰是**对的**，但不能只有全灰 ——
    //    没有那句解释，用户看到一整张灰图只会以为功能坏了
    const empty = muscleIntensity(muscleLoadWindow([], from, to, byExercise));
    await render(createElement(BodyFigure, { intensity: empty, setCount: 0 }));
    const bodyPolys = polys().filter((p) => !NEUTRAL_MUSCLE_KEYS.includes(muscleOf(p)));
    eq('空窗口下身体上还剩 62 块', bodyPolys.length, 62);
    eq(
      '空窗口下每一块身体都是「未练到」色',
      [...new Set(bodyPolys.map((p) => p.getAttribute('fill') ?? ''))].join(','),
      heatColorOf('none'),
    );
    check('空窗口给了一句解释', has('这段时间没有训练记录'), text());
    check('空窗口下「不画在人体图上」那行整行消失', offLine() === '', offLine());

    // ④ 只练自重：`weightKg` 全是 0，容量恒为 0。配色只由**组数**决定，
    //    所以图照常着色 —— 「容量是 0」不该把人画成灰的，那是另一块内容的事
    const bw = muscleIntensity(muscleLoadWindow(many('fig-row', 40, 0), from, to, byExercise));
    await render(createElement(BodyFigure, { intensity: bw, setCount: 40 }));
    eq('自重窗口的容量是 0', muscleLoadWindow(many('fig-row', 40, 0), from, to, byExercise).totalVolume, 0);
    eq('容量为 0 也照样把背着色', fillOf('upper-back'), heatColorOf('in'));
  });

  // ── 组编辑面板不能被父组件的重渲染冲掉正在输入的数字 ──
  // 真机上的反馈：新建一组（默认复制上一组的数值）后改重量/次数，输入得越快
  // 越容易跳回修改前的旧值。根因是调用方每次渲染都现造一个 draft 对象，
  // 组件里的 effect 跟着 draft 一比就把草稿重置了；父页面每 20 秒的计时器、
  // liveQuery 的每次写入都会触发这种重渲染。这里让「父组件」真的每次重渲染
  // 都传一个内容相同、引用不同、且还是旧值的 draft，把这条路径钉死。
  console.log('\n▸ 组编辑：输入不被父组件重渲染冲掉');
  await step('组编辑：输入不被父组件重渲染冲掉', async () => {
    const { SetEditor } = await import('../src/components/SetEditor');
    const EditorHarness = () => {
      const [, setTick] = useState(0);
      return createElement(
        'div',
        null,
        createElement(
          'button',
          { onClick: () => setTick((t) => t + 1) },
          '触发重渲染',
        ),
        createElement(SetEditor, {
          metricType: 'weight_reps',
          equipment: 'barbell',
          title: '测试一组',
          // 刻意每次渲染都新建一个对象，值仍是打开面板时的旧值
          draft: { weightKg: '60', reps: '10', durationSec: '', rir: null, isWarmup: false },
          onSave: () => {},
          onClose: () => {},
        }),
      );
    };
    const inputValue = (label: string) =>
      (rootEl.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement | null)?.value;

    await render(createElement(EditorHarness));
    await typeInto('重量', '105');
    await typeInto('次数', '6');
    eq('改后的重量进了输入框', inputValue('重量'), '105');
    eq('改后的次数进了输入框', inputValue('次数'), '6');

    await clickExactButton('触发重渲染');
    eq('父组件重渲染后，重量仍是刚输入的值', inputValue('重量'), '105');
    eq('父组件重渲染后，次数仍是刚输入的值', inputValue('次数'), '6');
  });

  console.log('\n▸ 卸载');
  await act(async () => {
    root.unmount();
  });
  check('卸载后 DOM 已清空', (rootEl.textContent ?? '') === '');

  console.log('\n▸ 渲染期未捕获错误');
  const real = errors.filter((e) => !/Warning:|ResizeObserver loop|Could not parse CSS/i.test(e));
  check(
    real.length === 0 ? '控制台无渲染错误' : `控制台有 ${real.length} 条渲染错误`,
    real.length === 0,
    real.slice(0, 3).join(' | '),
  );

  console.log(`\n${'─'.repeat(46)}`);
  console.log(failed === 0 ? `✅ 全部通过：${passed} 项` : `❌ ${failed} 项失败，${passed} 项通过`);
  console.log('─'.repeat(46));
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('\n界面测试执行出错：', err);
  process.exit(1);
});
