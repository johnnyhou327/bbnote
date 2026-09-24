import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { deleteSession, deleteSet, removeWorkoutExercise, updateSet } from '../db/repo';
import type { Exercise, ID, SetEntry } from '../db/types';
import { ConfirmSheet, Empty, Header, Stat, StatRow } from '../components/ui';
import { SetEditor, draftFromSet, parseDraft } from '../components/SetEditor';
import { useExercises, useSession, useSessions } from '../hooks/useData';
import { useNav } from '../nav';
import { formatDuration, humanDay, toDateStr } from '../lib/date';
import { setVolume, totalVolume, workingSets } from '../lib/calc';

/** 一次训练的摘要（组数、容量、时长），列表和详情页都要用 */
function useSessionSummaries() {
  const sessions = useSessions();
  const allSets = useLiveQuery(async () => (await db.sets.toArray()).filter((s) => !s.deletedAt), []);

  return useMemo(() => {
    if (!sessions || !allSets) return undefined;
    const byId = new Map<string, SetEntry[]>();
    for (const s of allSets) {
      const arr = byId.get(s.sessionId) ?? [];
      arr.push(s);
      byId.set(s.sessionId, arr);
    }
    return sessions.map((sess) => {
      const sets = byId.get(sess.id) ?? [];
      const working = workingSets(sets);
      const durationMs = (sess.endedAt ?? sess.startedAt) - sess.startedAt;
      return {
        session: sess,
        sets,
        setCount: working.length,
        volume: totalVolume(sets),
        durationMs,
      };
    });
  }, [sessions, allSets]);
}

export function HistoryScreen() {
  const nav = useNav();
  const summaries = useSessionSummaries();

  const groups = useMemo(() => {
    if (!summaries) return [];
    const map = new Map<string, typeof summaries>();
    for (const s of summaries) {
      const key = toDateStr(new Date(s.session.startedAt)).slice(0, 7); // YYYY-MM
      const arr = map.get(key) ?? [];
      arr.push(s);
      map.set(key, arr);
    }
    return [...map.entries()];
  }, [summaries]);

  return (
    <>
      <Header title="历史" sub={summaries ? `共 ${summaries.length} 次训练` : undefined} />
      <div className="screen">
        {summaries && summaries.length === 0 && (
          <Empty
            icon="notebook"
            title="还没有训练记录"
            body="到「训练」标签页开始第一次训练，这里就会有你全部的记录"
          />
        )}

        {groups.map(([month, list]) => (
          <div key={month}>
            <div className="section-label">
              {Number(month.slice(0, 4))} 年 {Number(month.slice(5, 7))} 月
            </div>
            <div className="card card--flush">
              {list.map((s) => (
                <button
                  key={s.session.id}
                  className="row row--tap"
                  style={{ width: '100%', textAlign: 'left' }}
                  onClick={() => nav.push({ name: 'session', sessionId: s.session.id })}
                >
                  <div className="row__main">
                    <div className="row__title">{s.session.title || '训练'}</div>
                    <div className="row__sub">
                      {humanDay(s.session.startedAt)} · {s.setCount} 组
                      {s.volume > 0 && ` · ${Math.round(s.volume).toLocaleString('zh-CN')} kg`}
                      {s.durationMs > 0 && ` · ${formatDuration(s.durationMs)}`}
                    </div>
                  </div>
                  {/* 没结束的训练也在历史里。不给个标记的话，它看起来就是一条
                      「没有时长」的普通记录 */}
                  {s.session.status === 'in_progress' && <span className="badge">进行中</span>}
                  <span className="row__chevron">›</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

export function SessionDetailScreen({ sessionId }: { sessionId: ID }) {
  const nav = useNav();
  const session = useSession(sessionId);
  const exercises = useExercises(true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState<SetEntry | null>(null);

  const data = useLiveQuery(async () => {
    const wes = (await db.workoutExercises.where('sessionId').equals(sessionId).toArray())
      .filter((w) => !w.deletedAt)
      .sort((a, b) => a.order - b.order);
    const sets = (await db.sets.where('sessionId').equals(sessionId).toArray())
      .filter((s) => !s.deletedAt)
      .sort((a, b) => a.completedAt - b.completedAt);
    return { wes, sets };
  }, [sessionId]);

  const exerciseById = useMemo(() => {
    const m = new Map<string, Exercise>();
    for (const e of exercises ?? []) m.set(e.id, e);
    return m;
  }, [exercises]);

  if (!session) {
    return (
      <>
        <Header title="训练详情" onBack={() => nav.back()} />
        <div className="screen">
          <Empty icon="search" title="找不到这次训练" body="它可能已经被删除了" />
        </div>
      </>
    );
  }

  const sets = data?.sets ?? [];
  const working = workingSets(sets);
  const durationMs = (session.endedAt ?? session.startedAt) - session.startedAt;

  return (
    <>
      <Header
        title={session.title || '训练'}
        // 还没结束的训练算不出时长。endedAt 为空时 durationMs 是 0，写「0 分钟」
        // 会让人以为自己练了 0 分钟，而不是「正在练」
        sub={
          session.status === 'in_progress'
            ? `${humanDay(session.startedAt)} · 进行中`
            : `${humanDay(session.startedAt)} · ${formatDuration(durationMs)}`
        }
        onBack={() => nav.back()}
      />

      <div className="screen">
        <div className="card">
          <StatRow>
            <Stat label="有效组数" value={working.length} unit="组" />
            <Stat
              label="总容量"
              value={
                working.reduce((n, s) => n + setVolume(s), 0) > 0
                  ? Math.round(working.reduce((n, s) => n + setVolume(s), 0)).toLocaleString('zh-CN')
                  : '—'
              }
              unit="kg"
            />
            <Stat
              label="时长"
              value={session.status === 'in_progress' ? '进行中' : Math.round(durationMs / 60_000)}
              unit={session.status === 'in_progress' ? undefined : '分'}
            />
          </StatRow>
        </div>

        {(data?.wes ?? []).map((we) => {
          const weSets = sets.filter((s) => s.workoutExerciseId === we.id);
          const maxWeight = Math.max(0, ...weSets.filter((s) => !s.isWarmup).map((s) => s.weightKg));
          return (
            <div className="card" key={we.id} style={{ marginTop: 12 }}>
              <div className="card__head">
                <div className="card__title">{we.exerciseNameSnapshot}</div>
                {maxWeight > 0 && <span className="badge">最重 {maxWeight}kg</span>}
              </div>
              {weSets.map((s, i) => (
                <button
                  key={s.id}
                  className="row row--tap"
                  style={{ width: '100%', textAlign: 'left', paddingLeft: 0, paddingRight: 0 }}
                  onClick={() => setEditing(s)}
                >
                  <span style={{ width: 22, fontSize: 13.5, color: 'var(--text-faint)' }}>{i + 1}</span>
                  <div className="row__main">
                    <div className="num" style={{ fontSize: 16, fontWeight: 600 }}>
                      {s.weightKg > 0 ? `${s.weightKg}kg × ${s.reps}` : `${s.reps} 次`}
                      {s.durationSec ? ` · ${s.durationSec}秒` : ''}
                    </div>
                  </div>
                  {s.isWarmup && <span className="badge">热身</span>}
                  {s.rir !== null && s.rir !== undefined && <span className="badge">RIR {s.rir}</span>}
                  <span className="row__chevron">›</span>
                </button>
              ))}
              {/* 这是这张卡上唯一会删数据的按钮，得让人看出来它可点、且是危险动作。
                  之前用 --text-faint 的灰字，看着跟禁用状态没区别 */}
              <button
                className="btn btn--danger btn--block"
                style={{
                  marginTop: 8,
                  borderTop: '1px solid var(--border)',
                  borderRadius: 0,
                  fontSize: 14.5,
                  minHeight: 40,
                }}
                onClick={() => void removeWorkoutExercise(we.id)}
              >
                移除这个动作及其全部组
              </button>
            </div>
          );
        })}

        {session.notes && (
          <div className="card" style={{ marginTop: 12 }}>
            <div className="card__hint" style={{ marginBottom: 6 }}>
              备注
            </div>
            <div style={{ fontSize: 15.5, lineHeight: 1.6 }}>{session.notes}</div>
          </div>
        )}

        <button
          className="btn btn--danger btn--block"
          style={{ marginTop: 24 }}
          onClick={() => setConfirmDelete(true)}
        >
          删除这次训练
        </button>
      </div>

      {editing && (
        <SetEditor
          metricType={exerciseById.get(editing.exerciseId)?.metricType ?? 'weight_reps'}
          equipment={exerciseById.get(editing.exerciseId)?.equipment ?? 'barbell'}
          draft={draftFromSet(editing)}
          title="修改这一组"
          onSave={(d) => void updateSet(editing.id, parseDraft(d))}
          onDelete={() => void deleteSet(editing.id)}
          onClose={() => setEditing(null)}
        />
      )}

      {confirmDelete && (
        <ConfirmSheet
          title="删除这次训练"
          message="这次训练及其全部组都会被删除。删除是永久性的，无法撤销。"
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void deleteSession(sessionId);
            nav.goHome();
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}
