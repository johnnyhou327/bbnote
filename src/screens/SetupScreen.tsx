import { useMemo, useState } from 'react';
import { ExercisePicker } from '../components/ExercisePicker';
import { Empty, Header } from '../components/ui';
import { startSessionWithExercises } from '../db/repo';
import { EQUIPMENT_LABEL, type ID } from '../db/types';
import { useExercises, useLastSessionTemplate } from '../hooks/useData';
import { humanDay } from '../lib/date';
import { useNav } from '../nav';

/**
 * 训练准备页：挑好这次要练的动作，点「开始训练」才真正开始。
 *
 * 之前是在首页按下按钮的瞬间就建 session、开计时，于是「挑今天练什么」的时间
 * 被算进了训练时长里。准备阶段全部只存在 React state 里，不落库 ——
 * 代价是准备到一半被杀就丢了这十几秒，换来的是 startedAt 有干净的语义：
 * 它就是真正开始练的那一刻。
 */
export function SetupScreen() {
  const nav = useNav();
  // 连归档的也要查得到：上次训练里的动作可能已经归档，
  // 复制过来之后仍然得显示得出名字
  const exercises = useExercises(true);
  const template = useLastSessionTemplate();

  const [pickedIds, setPickedIds] = useState<ID[]>([]);
  const [title, setTitle] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const byId = useMemo(() => new Map((exercises ?? []).map((e) => [e.id, e])), [exercises]);

  // 渲染和提交前都过一遍存活列表：挑完之后动作可能被删除或归档，
  // 不滤掉就会渲染出一行空白，提交时也会被 repo 丢掉
  const picked = pickedIds
    .map((id) => byId.get(id))
    .filter((e): e is NonNullable<typeof e> => e !== undefined);
  const aliveIds = picked.map((e) => e.id);

  const toggle = (id: ID) => {
    setPickedIds((ids) => {
      // 顺手把已经解析不出来的 id 清掉，免得选中计数和实际清单对不上
      const alive = ids.filter((x) => byId.has(x));
      return alive.includes(id) ? alive.filter((x) => x !== id) : [...alive, id];
    });
  };

  const applyTemplate = () => {
    if (!template) return;
    setPickedIds(template.exerciseIds);
    // 用户自己已经敲了名字就别覆盖 —— 复制动作不该顺手改掉他写的东西
    setTitle((v) => v || template.session.title || '');
  };

  const start = async () => {
    if (busy || aliveIds.length === 0) return;
    setBusy(true);
    const result = await startSessionWithExercises(aliveIds, title.trim() || undefined);
    if (!result) {
      // 一个动作都没解析出来（挑完之后又被删了）。留在准备页让用户重挑，
      // 而不是跳进一个空白的记录页
      setPickedIds([]);
      setBusy(false);
      return;
    }
    // replace 而不是 push：训练已经开始，返回键不该回到这张已经过期的清单
    nav.replace({ name: 'log', sessionId: result.session.id });
  };

  // 上次训练没写标题时用「日期 · 几个动作」代替。原本这里会掉出「未命名训练」
  // 这种内部占位词，摆在按钮上像是哪里出了错
  const templateLabel = template
    ? `复制上次：${
        template.session.title ||
        `${humanDay(template.session.startedAt)} · ${template.exerciseIds.length} 个动作`
      }`
    : null;

  return (
    <>
      <Header
        title="准备训练"
        sub={aliveIds.length > 0 ? `已选 ${aliveIds.length} 个动作` : '还没有选动作'}
        onBack={() => nav.back()}
        actions={
          <button
            className="btn btn--primary"
            style={{ minHeight: 36 }}
            disabled={aliveIds.length === 0 || busy}
            onClick={() => void start()}
          >
            开始训练
          </button>
        }
      />

      <div className="screen">
        {picked.length === 0 ? (
          <Empty
            icon="barbell"
            title="今天练什么？"
            body="选好动作再开始。计时从点「开始训练」那一刻起算，挑动作的时间不算进去。"
            action={
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <button
                  className="btn btn--primary btn--lg btn--block"
                  onClick={() => setPickerOpen(true)}
                >
                  ＋ 选择动作
                </button>
                {templateLabel && (
                  <button className="btn btn--block" onClick={applyTemplate}>
                    {templateLabel}
                  </button>
                )}
              </div>
            }
          />
        ) : (
          <>
            <div className="section-label">训练名称（可留空）</div>
            <input
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：腿日 A"
              autoComplete="off"
              style={{ marginBottom: 18 }}
            />

            <div className="section-label">本次动作（{picked.length}）</div>
            <div className="card card--flush">
              {picked.map((e, i) => (
                <button
                  key={e.id}
                  className="row row--tap"
                  style={{ width: '100%', textAlign: 'left' }}
                  aria-label={`移除 ${e.name}`}
                  onClick={() => setPickedIds((ids) => ids.filter((x) => x !== e.id))}
                >
                  <span style={{ fontSize: 14.5, color: 'var(--text-faint)', width: 16 }}>{i + 1}</span>
                  <div className="row__main">
                    <div className="row__title">{e.name}</div>
                    <div className="row__sub">{EQUIPMENT_LABEL[e.equipment]}</div>
                  </div>
                  <span className="row__chevron">✕</span>
                </button>
              ))}
            </div>

            <button
              className="btn btn--dashed btn--block"
              style={{ marginTop: 10 }}
              onClick={() => setPickerOpen(true)}
            >
              ＋ 选择动作
            </button>

            {templateLabel && (
              <button className="btn btn--block" style={{ marginTop: 10 }} onClick={applyTemplate}>
                {templateLabel}
              </button>
            )}

            <button
              className="btn btn--block"
              style={{ marginTop: 20 }}
              onClick={() => nav.back()}
            >
              取消
            </button>
          </>
        )}
      </div>

      {pickerOpen && (
        <ExercisePicker
          // 多选模式下已选列表自己就是「已添加」的表示，不能塞进 excludeIds ——
          // 那样选中一个就从列表里消失，用户再也没法取消选择
          excludeIds={[]}
          selectedIds={aliveIds}
          onToggle={toggle}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </>
  );
}
