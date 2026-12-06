import { NavLink, Outlet } from 'react-router';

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
            {tab.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
