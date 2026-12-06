import { Link } from 'react-router';

export default function SummaryPage() {
  return (
    <section className="shell-card">
      <h2>首组 10 题结算页（骨架）</h2>
      <p>成绩卡、FSRS 下次复习排期色条与游客注册引导占位。</p>
      <div className="link-list">
        <Link to="/" className="link-pill link-pill--primary">
          返回首页
        </Link>
      </div>
    </section>
  );
}
