import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { startSessionFromPlan } from '../db/repo';
import { Header, Stat, StatRow } from '../components/ui';
import { AppIcon } from '../components/icons';
import {
  useActiveSession,
  useBodyMetrics,
  useSettings,
  useThisWeekSets,
  useWorkoutPlans,
} from '../hooks/useData';
import { useNow } from '../hooks/useNow';
import { useNav } from '../nav';
import { formatDuration, formatTime, todayStr } from '../lib/date';
import {
  bodyweightEstimateWarning,
  bodyweightLookup,
  totalVolume,
  workingSets,
} from '../lib/calc';
import { isNative } from '../lib/platform';

const BACKUP_INTERVAL_MS = 7 * 86_400_000;

export function WorkoutScreen() {
  const nav = useNav();
  const active = useActiveSession();
  const weekSets = useThisWeekSets();
  const settings = useSettings();
  const now = useNow(15_000);
  const plans = useWorkoutPlans() ?? [];
  const [startingPlan, setStartingPlan] = useState(false);

  // 今天及以前还没执行的单次计划。模板不算 —— 模板没有「今天该练」这回事
  const duePlan = active
    ? undefined
    : plans.find(
        (p) => p.status === 'planned' && p.scheduledFor != null && p.scheduledFor <= todayStr(),
      );

  const startDuePlan = async () => {
    if (!duePlan || startingPlan) return;
    setStartingPlan(true);
    const result = await startSessionFromPlan(duePlan.id);
    setStartingPlan(false);
    if (result) nav.replace({ name: 'log', sessionId: result.session.id });
  };

  // 有数据才值得提醒备份。空库弹「请备份」只会让人困惑
  const hasData = useLiveQuery(() => db.sets.count(), []) ?? 0;

  const sets = weekSets ?? [];
  const working = workingSets(sets);
  // 引体、双杠臂屈伸、倒立撑按每组训练当天的体重计入容量；其余自重动作仍只算组数
  const metrics = useBodyMetrics() ?? [];
  const volume = totalVolume(sets, bodyweightLookup(metrics));
  const bodyweightWarning = bodyweightEstimateWarning(sets, metrics);
  const distinctDays = new Set(working.map((s) => new Date(s.completedAt).toDateString())).size;

  const needBackup =
    hasData > 0 &&
    settings !== undefined &&
    (settings.lastBackupAt == null || now - settings.lastBackupAt > BACKUP_INTERVAL_MS);

  return (
    <>
      <Header
        title="训练"
        sub={active ? '有一次训练还没结束' : '选好动作再开始'}
        actions={
          <button
            className="btn btn--ghost"
            onClick={() => nav.push({ name: 'settings' })}
            aria-label="设置"
            style={{ minHeight: 36, padding: '0 10px', fontSize: 17 }}
          >
            <AppIcon name="settings" size={20} />
          </button>
        }
      />

      <div className="screen">
        {needBackup && (
          <div className="banner banner--warn">
            <AppIcon name="warning" size={22} />
            <div className="banner__body">
              <div className="banner__title">
                {settings?.lastBackupAt ? '该备份了' : '还没有备份过'}
              </div>
              {isNative()
                ? '数据只存在这台设备上，删除 app 就会一起没了。请到设置里导出备份。'
                : '数据只存在这台手机上。iOS 会在长期不打开后清除本地数据，请到设置里导出备份。'}
            </div>
            <button className="btn btn--ghost" onClick={() => nav.push({ name: 'settings' })}>
              去备份
            </button>
          </div>
        )}

        {active ? (
          <div className="card" style={{ borderColor: 'var(--accent)' }}>
            <div className="card__head">
              <div>
                <div className="card__title">{active.title || '进行中的训练'}</div>
                <div className="card__hint">
                  {formatTime(active.startedAt)} 开始 · 已进行{' '}
                  {formatDuration(now - active.startedAt)}
                </div>
              </div>
              <span className="badge badge--accent">进行中</span>
            </div>
            <button
              className="btn btn--primary btn--lg btn--block"
              onClick={() => nav.push({ name: 'log', sessionId: active.id })}
            >
              继续训练
            </button>
          </div>
        ) : (
          <>
            {duePlan && (
              <div className="card" style={{ borderColor: 'var(--gold)' }}>
                <div className="card__head">
                  <div style={{ minWidth: 0 }}>
                    <div className="card__title">{duePlan.title}</div>
                    <div className="card__hint">
                      今天的计划 · {duePlan.items.length} 个动作
                    </div>
                  </div>
                  <span className="badge">计划</span>
                </div>
                <button
                  className="btn btn--primary btn--lg btn--block"
                  disabled={startingPlan}
                  onClick={() => void startDuePlan()}
                >
                  按计划开始
                </button>
                <button
                  className="btn btn--ghost btn--block"
                  style={{ marginTop: 8 }}
                  onClick={() => nav.push({ name: 'plans' })}
                >
                  查看训练计划
                </button>
              </div>
            )}
            {/* 这里只进准备页，不写任何数据。真正的 startSession 发生在
                准备页点「开始训练」那一刻 —— 否则挑动作的时间会被算进训练时长 */}
            <button
              className="btn btn--primary btn--lg btn--block"
              style={{ marginTop: duePlan ? 10 : 0 }}
              onClick={() => nav.push({ name: 'setup' })}
            >
              ＋ 新建训练
            </button>
          </>
        )}

        <div className="section-label">本周</div>
        <div className="card card--plain">
          <StatRow>
            <Stat label="训练天数" value={distinctDays} unit="天" />
            <Stat label="总组数" value={working.length} unit="组" />
            <Stat
              label="总容量"
              value={volume > 0 ? Math.round(volume).toLocaleString('zh-CN') : '—'}
              unit={volume > 0 ? 'kg' : undefined}
            />
          </StatRow>
          {volume === 0 && working.length > 0 && (
            <div
              style={{
                marginTop: 12,
                paddingTop: 10,
                borderTop: '1px solid var(--border)',
                fontSize: 12.5,
                color: 'var(--text-faint)',
                lineHeight: 1.5,
              }}
            >
              俯卧撑、卷腹这类自重动作只计入组数，不计入容量 —— 身体承担了多少体重取决于姿势，
              乘全体重会得到假精确的数字。
            </div>
          )}
          {bodyweightWarning && (
            <div
              style={{
                marginTop: 12,
                paddingTop: 10,
                borderTop: '1px solid var(--border)',
                fontSize: 12.5,
                color: 'var(--text-faint)',
                lineHeight: 1.5,
              }}
            >
              {bodyweightWarning}
            </div>
          )}
        </div>

        <div className="section-label">快捷入口</div>
        <div className="card card--flush">
          <button
            className="row row--tap"
            style={{ width: '100%', textAlign: 'left' }}
            onClick={() => nav.push({ name: 'exercises' })}
          >
            <AppIcon name="list" size={22} />
            <div className="row__main">
              <div className="row__title">动作库</div>
              <div className="row__sub">添加、编辑、归档你的训练动作</div>
            </div>
            <span className="row__chevron">›</span>
          </button>
          <button
            className="row row--tap"
            style={{ width: '100%', textAlign: 'left' }}
            onClick={() => nav.push({ name: 'plans' })}
          >
            <AppIcon name="check" size={22} />
            <div className="row__main">
              <div className="row__title">训练计划</div>
              <div className="row__sub">热身/正式训练模板，以及今天的计划</div>
            </div>
            <span className="row__chevron">›</span>
          </button>
          <button
            className="row row--tap"
            style={{ width: '100%', textAlign: 'left' }}
            onClick={() => nav.switchTab('progress')}
          >
            <AppIcon name="trend" size={22} />
            <div className="row__main">
              <div className="row__title">进步</div>
              {/* 别写「训练容量趋势」—— 容量已经搬到「历史 / 统计」，这一页只剩
                  力量指标。入口的描述和落地页对不上的话，用户点进去只会觉得走错了 */}
              <div className="row__sub">三大项重量、相对力量、目标进度</div>
            </div>
            <span className="row__chevron">›</span>
          </button>
        </div>
      </div>
    </>
  );
}
