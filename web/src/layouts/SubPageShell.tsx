import { Outlet, useLocation, useNavigate } from 'react-router';

interface SubPageShellProps {
  titles: Readonly<Record<string, string>>;
  fallbackPath: string;
}

export function SubPageShell({ titles, fallbackPath }: SubPageShellProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const title = titles[pathname] ?? '常识校本';

  function handleBack() {
    if (window.history.length > 1) {
      void navigate(-1);
      return;
    }
    void navigate(fallbackPath);
  }

  return (
    <div className="app-shell app-shell--sub">
      <header className="sub-topbar">
        <button type="button" className="back-button" onClick={handleBack}>
          ← 返回
        </button>
        <h1>{title}</h1>
      </header>
      <main className="page-main">
        <Outlet />
      </main>
    </div>
  );
}
