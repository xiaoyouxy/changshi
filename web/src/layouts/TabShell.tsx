import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import type { AuthUser } from '@changshi/shared/schemas';
import type { AuthModalMode } from '../components/AuthModal';
import { TabIcon } from '../components/Icons';
import type { SearchResultItem } from '../lib/search';

const LazySearchOverlay = lazy(() => import('../components/SearchOverlay'));
const LazyRevisionSamplesDrawer = lazy(
  () => import('../components/RevisionSamplesDrawer'),
);
const LazyAuthModal = lazy(() => import('../components/AuthModal'));

export interface OpenSearchOptions {
  readonly initialQuery?: string;
  readonly onSelectQuestion?: (item: SearchResultItem) => void;
}

export interface OpenAuthOptions {
  readonly mode?: AuthModalMode;
  readonly guestReviewCount?: number;
  readonly onSuccess?: (user: AuthUser) => void;
}

export interface OverlayContextValue {
  readonly openSearch: (options?: OpenSearchOptions) => void;
  readonly closeSearch: () => void;
  readonly openRevisionSamples: () => void;
  readonly closeRevisionSamples: () => void;
  readonly openAuth: (options?: OpenAuthOptions) => void;
  readonly closeAuth: () => void;
  readonly closeAll: () => void;
}

const NOOP = () => {};

const DEFAULT_OVERLAY_CONTEXT: OverlayContextValue = {
  openSearch: NOOP,
  closeSearch: NOOP,
  openRevisionSamples: NOOP,
  closeRevisionSamples: NOOP,
  openAuth: NOOP,
  closeAuth: NOOP,
  closeAll: NOOP,
};

const OverlayContext = createContext<OverlayContextValue>(
  DEFAULT_OVERLAY_CONTEXT,
);

export function useOverlays(): OverlayContextValue {
  return useContext(OverlayContext);
}

interface OverlayState {
  searchOpen: boolean;
  searchMounted: boolean;
  searchInitialQuery: string;
  searchOnSelect?: (item: SearchResultItem) => void;
  samplesOpen: boolean;
  samplesMounted: boolean;
  authOpen: boolean;
  authMounted: boolean;
  authMode: AuthModalMode;
  authGuestReviewCount?: number;
  authOnSuccess?: (user: AuthUser) => void;
}

export function OverlayProvider({ children }: { readonly children: ReactNode }) {
  const navigate = useNavigate();
  const [state, setState] = useState<OverlayState>({
    searchOpen: false,
    searchMounted: false,
    searchInitialQuery: '',
    samplesOpen: false,
    samplesMounted: false,
    authOpen: false,
    authMounted: false,
    authMode: 'login',
  });

  const openSearch = useCallback((options?: OpenSearchOptions) => {
    setState((prev) => ({
      ...prev,
      searchOpen: true,
      searchMounted: true,
      searchInitialQuery: options?.initialQuery ?? '',
      searchOnSelect: options?.onSelectQuestion,
    }));
  }, []);

  const closeSearch = useCallback(() => {
    setState((prev) =>
      prev.searchOpen ? { ...prev, searchOpen: false } : prev,
    );
  }, []);

  const openRevisionSamples = useCallback(() => {
    setState((prev) => ({
      ...prev,
      samplesOpen: true,
      samplesMounted: true,
    }));
  }, []);

  const closeRevisionSamples = useCallback(() => {
    setState((prev) =>
      prev.samplesOpen ? { ...prev, samplesOpen: false } : prev,
    );
  }, []);

  const openAuth = useCallback((options?: OpenAuthOptions) => {
    setState((prev) => ({
      ...prev,
      authOpen: true,
      authMounted: true,
      authMode: options?.mode ?? 'login',
      authGuestReviewCount: options?.guestReviewCount,
      authOnSuccess: options?.onSuccess,
    }));
  }, []);

  const closeAuth = useCallback(() => {
    setState((prev) => (prev.authOpen ? { ...prev, authOpen: false } : prev));
  }, []);

  const closeAll = useCallback(() => {
    setState((prev) => ({
      ...prev,
      searchOpen: false,
      samplesOpen: false,
      authOpen: false,
    }));
  }, []);

  const handleDefaultSearchSelect = useCallback(
    (item: SearchResultItem) => {
      if (state.searchOnSelect) {
        state.searchOnSelect(item);
        return;
      }
      const params = new URLSearchParams({
        bookId: item.question.bookId,
        q: item.question.id,
      });
      void navigate(`/skim?${params.toString()}`);
    },
    [navigate, state.searchOnSelect],
  );

  const value = useMemo<OverlayContextValue>(
    () => ({
      openSearch,
      closeSearch,
      openRevisionSamples,
      closeRevisionSamples,
      openAuth,
      closeAuth,
      closeAll,
    }),
    [
      openSearch,
      closeSearch,
      openRevisionSamples,
      closeRevisionSamples,
      openAuth,
      closeAuth,
      closeAll,
    ],
  );

  return (
    <OverlayContext.Provider value={value}>
      {children}
      <Suspense fallback={null}>
        {state.searchMounted ? (
          <LazySearchOverlay
            open={state.searchOpen}
            initialQuery={state.searchInitialQuery}
            onClose={closeSearch}
            onSelectQuestion={handleDefaultSearchSelect}
          />
        ) : null}
        {state.samplesMounted ? (
          <LazyRevisionSamplesDrawer
            open={state.samplesOpen}
            onClose={closeRevisionSamples}
          />
        ) : null}
        {state.authMounted ? (
          <LazyAuthModal
            open={state.authOpen}
            initialMode={state.authMode}
            guestReviewCount={state.authGuestReviewCount}
            onClose={closeAuth}
            onSuccess={state.authOnSuccess}
          />
        ) : null}
      </Suspense>
    </OverlayContext.Provider>
  );
}

export interface PrimaryTab {
  readonly to: string;
  readonly label: string;
  readonly end?: boolean;
}

interface TabShellProps {
  tabs: readonly PrimaryTab[];
}

export function TabShell({ tabs }: TabShellProps) {
  return (
    <div className="app-shell">
      <Outlet />
      <nav className="tabbar" aria-label="主导航">
        {tabs.map((tab) => (
          <NavLink key={tab.to} to={tab.to} end={tab.end} className="tabbar-link">
            <TabIcon to={tab.to} className="tabbar-link__icon" />
            <span className="tabbar-link__label">{tab.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
