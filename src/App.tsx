import { TabBar } from './components/TabBar';
import { assertNever } from './lib/assert';
import { NavProvider, useNav } from './nav';
import { AIChatScreen, AIThreadsScreen } from './screens/AIScreen';
import { AIProvidersScreen } from './screens/AIProvidersScreen';
import { AvatarScreen } from './screens/AvatarScreen';
import { BodyScreen } from './screens/BodyScreen';
import { ExerciseDetailScreen, ExercisesScreen } from './screens/ExercisesScreen';
import { GoalDetailScreen } from './screens/GoalDetailScreen';
import { GoalsScreen } from './screens/GoalsScreen';
import { HistoryScreen, SessionDetailScreen } from './screens/HistoryScreen';
import { LogScreen } from './screens/LogScreen';
import { MeasureDetailScreen, MeasureTypesScreen } from './screens/MeasuresScreen';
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
    case 'ai-chat':
      return <AIChatScreen threadId={route.threadId} />;
    case 'ai-providers':
      return <AIProvidersScreen />;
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

  return (
    <div className="app">
      <div className="screen-root">
        <CurrentScreen />
      </div>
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
