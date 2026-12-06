import { Link } from 'react-router';

export default function QuizPage() {
  return (
    <section className="shell-card">
      <h2>答题页（骨架）</h2>
      <p>沉浸式无底栏卷面占位，单选、判断判分与红绿修订依据将在后续接入。</p>
      <div className="link-list">
        <Link to="/summary" className="link-pill link-pill--primary">
          前往首组 10 题结算页
        </Link>
      </div>
    </section>
  );
}
