import { Link } from 'react-router';

export function MePage() {
  return (
    <>
      <header className="topbar">
        <h1>我的</h1>
      </header>
      <main className="page-main">
        <section className="shell-card">
          <h2>账号、买断权益与设置（骨架）</h2>
          <p>游客与登录状态、29 元买断权益、每日新题上限与阅读偏好占位。</p>
          <div className="link-list">
            <Link to="/unlock" className="link-pill link-pill--primary">
              前往 29 元买断解锁页
            </Link>
          </div>
        </section>
      </main>
    </>
  );
}
