import { Link } from 'react-router';

export function PracticePage() {
  return (
    <>
      <header className="topbar">
        <h1>练习</h1>
      </header>
      <main className="page-main">
        <section className="shell-card">
          <h2>四种练习模式（骨架）</h2>
          <p>单选与判断刷题、考前遮罩速览、错题重练、翻卡自测入口占位。</p>
          <div className="link-list">
            <Link to="/quiz" className="link-pill link-pill--primary">
              单选与判断刷题
            </Link>
            <Link to="/skim" className="link-pill">
              考前遮罩速览
            </Link>
          </div>
        </section>
      </main>
    </>
  );
}
