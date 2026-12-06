import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';

export interface SubPageHeaderConfig {
  readonly title?: string;
  readonly hidden?: boolean;
  readonly backLabel?: string;
  readonly onBack?: () => void;
  readonly rightAction?: ReactNode;
}

interface SubPageHeaderContextValue {
  readonly setHeader: (config: SubPageHeaderConfig | null) => void;
}

const SubPageHeaderContext = createContext<SubPageHeaderContextValue>({
  setHeader: () => {},
});

export function useSubPageHeader(config: SubPageHeaderConfig | null): void {
  const { setHeader } = useContext(SubPageHeaderContext);

  useEffect(() => {
    setHeader(config);
    return () => {
      setHeader(null);
    };
  }, [
    setHeader,
    config?.title,
    config?.hidden,
    config?.backLabel,
    config?.onBack,
    config?.rightAction,
  ]);
}

interface SubPageShellProps {
  readonly titles: Readonly<Record<string, string>>;
  readonly fallbackPath: string;
  readonly hiddenHeaderRoutes?: readonly string[];
}

export function SubPageShell({
  titles,
  fallbackPath,
  hiddenHeaderRoutes = [],
}: SubPageShellProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [headerOverride, setHeaderOverride] =
    useState<SubPageHeaderConfig | null>(null);

  useEffect(() => {
    setHeaderOverride(null);
  }, [pathname]);

  const contextValue = useMemo<SubPageHeaderContextValue>(
    () => ({ setHeader: setHeaderOverride }),
    [],
  );

  const defaultTitle = titles[pathname] ?? '常识校本';
  const title = headerOverride?.title ?? defaultTitle;
  const isHidden =
    headerOverride?.hidden ?? hiddenHeaderRoutes.includes(pathname);
  const backLabel = headerOverride?.backLabel ?? '← 返回';

  function handleBack() {
    if (headerOverride?.onBack) {
      headerOverride.onBack();
      return;
    }
    if (window.history.length > 1) {
      void navigate(-1);
      return;
    }
    void navigate(fallbackPath);
  }

  return (
    <SubPageHeaderContext.Provider value={contextValue}>
      <div className="app-shell app-shell--sub">
        {!isHidden ? (
          <header className="sub-topbar">
            <button type="button" className="back-button" onClick={handleBack}>
              {backLabel}
            </button>
            <h1 className="sub-topbar__title">{title}</h1>
            {headerOverride?.rightAction ? (
              <div className="sub-topbar__right">
                {headerOverride.rightAction}
              </div>
            ) : null}
          </header>
        ) : null}
        <main
          className={
            isHidden ? 'page-main page-main--immersive' : 'page-main'
          }
        >
          <Outlet />
        </main>
      </div>
    </SubPageHeaderContext.Provider>
  );
}
