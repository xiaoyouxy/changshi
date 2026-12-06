import { Link } from 'react-router';

export default function SkimPage() {
  return (
    <section className="shell-card">
      <h2>考前遮罩速览页（骨架）</h2>
      <p>点击揭晓答案、一键展开与已修订筛选入口占位。</p>
      <div className="link-list">
        <Link to="/quiz" className="link-pill link-pill--primary">
          切回单选刷题
        </Link>
      </div>
    </section>
  );
}
