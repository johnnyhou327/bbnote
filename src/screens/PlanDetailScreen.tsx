import { useState } from 'react';
import { ConfirmSheet, Empty, Header } from '../components/ui';
import { deleteWorkoutPlan, startSessionFromPlan } from '../db/repo';
import type { ID, PlanRole, PlanStatus } from '../db/types';
import { useWorkoutPlan } from '../hooks/useData';
import { humanDay } from '../lib/date';
import { planSetTargetText, planTargetsOfItem } from '../lib/planTargets';
import { useNav } from '../nav';

const ROLE_LABEL: Record<PlanRole, string> = {
  warmup: '热身',
  session: '正式',
};

const STATUS_LABEL: Record<PlanStatus, string> = {
  template: '可复用模板',
  planned: '单次计划',
  done: '已完成',
};

/**
 * 计划明细的只读页。
 *
 * 单次计划一开练就变 done，计划库里如果不保留「已完成」，这张页面就是
 * 事后唯一能回答「当时要求每组做什么」的地方，所以逐行目标、行内质量要求
 * 和动作备注都要原样展示，不能只给个摘要。
 */
export function PlanDetailScreen({ planId }: { planId: ID }) {
  const nav = useNav();
  const plan = useWorkoutPlan(planId);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (!plan) {
    return (
      <>
        <Header title="计划明细" onBack={() => nav.back()} />
        <div className="screen">
          <Empty icon="search" title="找不到这份计划" body="它可能已经被删除了" />
        </div>
      </>
    );
  }

  const start = async () => {
    if (busy) return;
    setBusy(true);
    const result = await startSessionFromPlan(plan.id);
    setBusy(false);
    if (!result) return;
    nav.replace({ name: 'log', sessionId: result.session.id });
  };

  return (
    <>
      <Header
        title={plan.title}
        sub={`${ROLE_LABEL[plan.role]} · ${STATUS_LABEL[plan.status]} · ${plan.items.length} 个动作`}
        onBack={() => nav.back()}
      />

      <div className="screen">
        <div className="card">
          <div className="card__hint" style={{ lineHeight: 1.7 }}>
            {plan.scheduledFor ? `${humanDay(plan.scheduledFor)} · ` : ''}
            {plan.source === 'ai' ? 'AI 生成' : '手动创建'}
          </div>
          {plan.notes && (
            <div className="card__hint" style={{ marginTop: 6 }}>
              {plan.notes}
            </div>
          )}
          {plan.usedSessionId && (
            <div className="card__hint" style={{ marginTop: 8, color: 'var(--gold)' }}>
              那次训练用的是开始那一刻的计划快照；之后再来改这份计划，不会影响已经练完的记录。
            </div>
          )}
        </div>

        <div className="section-label" style={{ marginTop: 18 }}>
          动作与要求（{plan.items.length}）
        </div>

        {plan.items.length === 0 && (
          <div className="card">
            <div className="card__hint">这份计划里还没有动作。</div>
          </div>
        )}

        {plan.items.map((it, i) => {
          const targets = planTargetsOfItem(it);
          return (
            <div className="card" key={`${it.exerciseId}-${i}`} style={{ marginBottom: 12 }}>
              <div className="card__head">
                <div className="card__title" style={{ display: 'flex', gap: 7 }}>
                  <span style={{ color: 'var(--text-faint)' }}>{i + 1}</span>
                  {it.exerciseName}
                </div>
              </div>

              {targets ? (
                <div
                  style={{
                    marginTop: 8,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  {targets.map((t, r) => (
                    <div key={r} style={{ display: 'flex', gap: 8, fontSize: 14.5 }}>
                      <span
                        style={{
                          color: 'var(--text-faint)',
                          minWidth: 46,
                          flexShrink: 0,
                          fontSize: 12.5,
                          paddingTop: 2,
                        }}
                      >
                        第{r + 1}组
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div>{planSetTargetText(t) || '完成这一组'}</div>
                        {t.note && (
                          <div
                            style={{
                              fontSize: 12.5,
                              color: 'var(--gold)',
                              marginTop: 2,
                              lineHeight: 1.5,
                            }}
                          >
                            {t.note}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="card__hint" style={{ marginTop: 6 }}>
                  只加载动作，不设目标。
                </div>
              )}

              {it.note && (
                <div
                  className="card__hint"
                  style={{ marginTop: 8, color: 'var(--gold)', lineHeight: 1.5 }}
                >
                  注意：{it.note}
                </div>
              )}
            </div>
          );
        })}

        <div className="btn-row" style={{ marginTop: 18 }}>
          {plan.status === 'done' ? (
            <>
              {plan.usedSessionId && (
                <button
                  className="btn btn--primary btn--block"
                  onClick={() => nav.push({ name: 'session', sessionId: plan.usedSessionId as ID })}
                >
                  查看那次训练
                </button>
              )}
              <button
                className="btn btn--block"
                style={{ color: 'var(--red)', borderColor: 'var(--border)' }}
                onClick={() => setConfirmDelete(true)}
              >
                删除这份计划
              </button>
            </>
          ) : (
            <>
              <button
                className="btn btn--block"
                onClick={() => nav.push({ name: 'plan-edit', planId: plan.id })}
              >
                编辑
              </button>
              <button
                className="btn btn--primary btn--block"
                disabled={busy}
                onClick={() => void start()}
              >
                开始训练
              </button>
            </>
          )}
        </div>
      </div>

      {confirmDelete && (
        <ConfirmSheet
          title="删除计划"
          message="已用它开始过的训练不受影响，动作和目标都已经留在那次训练里。删除后可以在计划库的「最近删除」里恢复。"
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void deleteWorkoutPlan(plan.id).then(() => nav.back());
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}
