import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { fetchHealth } from '../lib/api';

export function HomePage() {
  const health = useQuery({
    queryKey: ['health'],
    queryFn: fetchHealth,
  });

  const statusClass = health.isSuccess
    ? 'status-pill status-pill--ok'
    : health.isError
      ? 'status-pill status-pill--bad'
      : 'status-pill status-pill--warn';

  const statusText = health.isSuccess
    ? `/api/health · ${health.data.status}`
    : health.isError
      ? '/api/health · 离线'
      : '/api/health · 检测中';

  return (
    <>
      <header className="topbar">
        <h1>常识校本</h1>
        <span className={statusClass} aria-live="polite">
          {statusText}
        </span>
      </header>
      <main className="page-main">
        <section className="shell-card">
          <h2>今日 10 题与题册目录（骨架）</h2>
          <p>工程骨架已就绪，首屏主卡、法条修订信任条与学科题册将在后续任务接入。</p>
          <div className="link-list">
            <Link to="/quiz" className="link-pill link-pill--primary">
              进入答题页
            </Link>
            <Link to="/unlock" className="link-pill">
              查看 29 元解锁页
            </Link>
          </div>
        </section>
      </main>
    </>
  );
}
