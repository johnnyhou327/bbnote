import { useEffect } from 'react';
import { markGoalAchievements, purgeExpiredAIThreads } from './db/repo';
import { AchievementBanner } from './components/AchievementBanner';
import { TabBar } from './components/TabBar';
import { assertNever } from './lib/assert';
import { NavProvider, useNav } from './nav';
import { AchievementsScreen } from './screens/AchievementsScreen';
import { AIChatScreen, AIThreadsScreen, AIThreadTrashScreen } from './screens/AIScreen';
import { AIProvidersScreen } from './screens/AIProvidersScreen';
import { AvatarScreen } from './screens/AvatarScreen';
import { BodyScreen } from './screens/BodyScreen';
import { ExerciseDetailScreen, ExercisesScreen } from './screens/ExercisesScreen';
import { GoalDetailScreen } from './screens/GoalDetailScreen';
import { GoalsScreen } from './screens/GoalsScreen';
import { HistoryScreen, SessionDetailScreen } from './screens/HistoryScreen';
import { LogScreen } from './screens/LogScreen';
import { MeasureDetailScreen, MeasureTypesScreen } from './screens/MeasuresScreen';
import { MemoriesScreen } from './screens/MemoriesScreen';
import { PlanDetailScreen } from './screens/PlanDetailScreen';
import { PlanEditorScreen, PlansScreen } from './screens/PlansScreen';
import { ProgressScreen } from './screens/ProgressScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { SetupScreen } from './screens/SetupScreen';
import { ThemeScreen } from './screens/ThemeScreen';
import { WorkoutScreen } from './screens/WorkoutScreen';
import type { Tab } from './nav';

function TabScreen({ tab }: { tab: Tab }) {
  switch (tab) {
    case 'workout':
      return <WorkoutScreen />;
    case 'history':
      return <HistoryScreen />;
    case 'progress':
      return <ProgressScreen />;
    case 'body':
      return <BodyScreen />;
    case 'goals':
      return <GoalsScreen />;
    case 'ai':
      return <AIThreadsScreen />;
    default:
      return assertNever(tab);
  }
}

function CurrentScreen() {
  const { route } = useNav();

  switch (route.name) {
    case 'setup':
      return <SetupScreen />;
    case 'log':
      return <LogScreen sessionId={route.sessionId} />;
    case 'session':
      return <SessionDetailScreen sessionId={route.sessionId} />;
    case 'plans':
      return <PlansScreen />;
    case 'plan-edit':
      return <PlanEditorScreen planId={route.planId} template={route.template} />;
    case 'plan-detail':
      return <PlanDetailScreen planId={route.planId} />;
    case 'settings':
      return <SettingsScreen />;
    case 'avatar':
      return <AvatarScreen />;
    case 'theme':
      return <ThemeScreen />;
    case 'exercises':
      return <ExercisesScreen />;
    case 'exercise-detail':
      return <ExerciseDetailScreen exerciseId={route.exerciseId} />;
    case 'measure-types':
      return <MeasureTypesScreen />;
    case 'measure-detail':
      return <MeasureDetailScreen typeId={route.typeId} />;
    case 'goal-detail':
      return <GoalDetailScreen goalId={route.goalId} />;
    case 'achievements':
      return <AchievementsScreen />;
    case 'ai-chat':
      return <AIChatScreen threadId={route.threadId} />;
    case 'ai-providers':
      return <AIProvidersScreen />;
    case 'ai-trash':
      return <AIThreadTrashScreen />;
    case 'memories':
      return <MemoriesScreen />;
    case 'tabs':
      return <TabScreen tab={route.tab} />;
    default:
      return assertNever(route);
  }
}

function Shell() {
  const { route, switchTab } = useNav();
  // 训练记录页全屏独占：正在记录时误触底部标签切走，回来可能丢掉手上的节奏
  const showTabs = route.name === 'tabs';

  // 启动时静默补一次达标日。不弹横幅 —— 横幅只属于「刚刚发生」的达成，
  // 补记的是以前就满足条件、只是当时还没跑过标记的目标
  useEffect(() => {
    void markGoalAchievements();
    // 回收站里的 AI 会话满 7 天自动清空（启动时顺手清一次）
    void purgeExpiredAIThreads();
  }, []);

  return (
    <div className="app">
      <div className="screen-root">
        <CurrentScreen />
      </div>
      {/* 横幅挂在所有页面之上：达成可能发生在记体重、记一组、AI 补录之后，
          这些页面各不相同，横幅不能只装在其中一个里 */}
      <AchievementBanner />
      {showTabs && route.name === 'tabs' && (
        <TabBar current={route.tab} onChange={switchTab} />
      )}
    </div>
  );
}

export default function App() {
  return (
    <NavProvider>
      <Shell />
    </NavProvider>
  );
}
