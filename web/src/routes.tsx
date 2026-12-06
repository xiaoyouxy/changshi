import {
  Suspense,
  lazy,
  useEffect,
  type ComponentType,
  type ReactNode,
} from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { SubPageShell } from './layouts/SubPageShell';
import {
  OverlayProvider,
  TabShell,
  type PrimaryTab,
} from './layouts/TabShell';
import {
  applyPreferencesToDom,
  DEFAULT_PREFERENCES,
  readStoredPreferenceHints,
} from './lib/preferences';
import { HomePage } from './pages/HomePage';

export const ROUTES = {
  home: '/',
  practice: '/practice',
  me: '/me',
  quiz: '/quiz',
  summary: '/summary',
  skim: '/skim',
  unlock: '/unlock',
} as const;

export const PRIMARY_TABS: readonly PrimaryTab[] = [
  { to: ROUTES.home, label: '首页', end: true },
  { to: ROUTES.practice, label: '练习' },
  { to: ROUTES.me, label: '我的' },
];

export const SUB_PAGE_TITLES: Readonly<Record<string, string>> = {
  [ROUTES.quiz]: '答题',
  [ROUTES.summary]: '首组结算',
  [ROUTES.skim]: '考前遮罩速览',
  [ROUTES.unlock]: '29 元买断解锁',
};

const PracticePage = lazy(async () => {
  const mod = (await import('./pages/PracticePage')) as {
    default?: ComponentType;
    PracticePage?: ComponentType;
  };
  return { default: mod.default ?? mod.PracticePage! };
});

const MePage = lazy(async () => {
  const mod = (await import('./pages/MePage')) as {
    default?: ComponentType;
    MePage?: ComponentType;
  };
  return { default: mod.default ?? mod.MePage! };
});

const QuizPage = lazy(() => import('./pages/QuizPage'));
const SummaryPage = lazy(() => import('./pages/SummaryPage'));
const SkimPage = lazy(() => import('./pages/SkimPage'));
const UnlockPage = lazy(() => import('./pages/UnlockPage'));

function withSuspense(node: ReactNode) {
  return (
    <Suspense fallback={<p className="route-fallback">页面加载中…</p>}>
      {node}
    </Suspense>
  );
}

function PreferencesDomBootstrap() {
  useEffect(() => {
    const hints = readStoredPreferenceHints();
    applyPreferencesToDom({
      fontSize: hints.fontSize ?? DEFAULT_PREFERENCES.fontSize,
      colorScheme: hints.colorScheme ?? DEFAULT_PREFERENCES.colorScheme,
    });
    let cancelled = false;
    void import('./db/repository').then(async (repo) => {
      const prefs = await repo.getPreferences();
      if (!cancelled) {
        applyPreferencesToDom(prefs);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}

export function AppRoutes() {
  return (
    <OverlayProvider>
      <PreferencesDomBootstrap />
      <Routes>
        <Route element={<TabShell tabs={PRIMARY_TABS} />}>
          <Route path={ROUTES.home} element={<HomePage />} />
          <Route
            path={ROUTES.practice}
            element={withSuspense(<PracticePage />)}
          />
          <Route path={ROUTES.me} element={withSuspense(<MePage />)} />
        </Route>
        <Route
          element={
            <SubPageShell titles={SUB_PAGE_TITLES} fallbackPath={ROUTES.home} />
          }
        >
          <Route path={ROUTES.quiz} element={withSuspense(<QuizPage />)} />
          <Route
            path={ROUTES.summary}
            element={withSuspense(<SummaryPage />)}
          />
          <Route path={ROUTES.skim} element={withSuspense(<SkimPage />)} />
          <Route path={ROUTES.unlock} element={withSuspense(<UnlockPage />)} />
        </Route>
        <Route path="*" element={<Navigate to={ROUTES.home} replace />} />
      </Routes>
    </OverlayProvider>
  );
}
