import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useBooks } from '../hooks/useBooks';
import { useOverlays } from '../layouts/TabShell';
import '../styles/tabs.css';

const QUICK_TOPICS = ['公司法', '刑法', '民法典', '珠峰'] as const;

interface PracticeModeCard {
  readonly id: string;
  readonly tag: string;
  readonly tagTone?: 'default' | 'warn' | 'rev';
  readonly title: string;
  readonly description: string;
  readonly path: '/quiz' | '/skim';
  readonly mode?: 'mistakes' | 'recall';
  readonly primary?: boolean;
}

const PRACTICE_MODES: readonly PracticeModeCard[] = [
  {
    id: 'quiz',
    tag: '高频主推',
    title: '单选与判断刷题',
    description: '自动判分 · 贴合考场题型',
    path: '/quiz',
    primary: true,
  },
  {
    id: 'skim',
    tag: '考前冲刺',
    tagTone: 'rev',
    title: '考前遮罩速览',
    description: '遮罩快刷 · 筛查已修订题',
    path: '/skim',
  },
  {
    id: 'mistakes',
    tag: '查漏补缺',
    tagTone: 'warn',
    title: '错题重练',
    description: '专攻答错与近期遗忘薄弱项',
    path: '/quiz',
    mode: 'mistakes',
  },
  {
    id: 'recall',
    tag: '主动回忆',
    title: '翻卡自测',
    description: '先想后翻 · 记牢问答要点',
    path: '/quiz',
    mode: 'recall',
  },
];

function buildModeHref(
  modeCard: PracticeModeCard,
  selectedBookId: string | null,
): string {
  const params = new URLSearchParams();
  if (modeCard.mode) {
    params.set('mode', modeCard.mode);
  }
  if (selectedBookId) {
    params.set('bookId', selectedBookId);
  }
  const query = params.toString();
  return query ? `${modeCard.path}?${query}` : modeCard.path;
}

export function PracticePage() {
  const { books } = useBooks();
  const { openSearch } = useOverlays();
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);

  const sortedBooks = useMemo(
    () => [...books].sort((a, b) => a.sort - b.sort),
    [books],
  );

  const selectedBook = useMemo(
    () => sortedBooks.find((book) => book.id === selectedBookId) ?? null,
    [sortedBooks, selectedBookId],
  );

  const unlockedCount = useMemo(
    () =>
      sortedBooks.reduce(
        (sum, book) => sum + (book.unlocked ? book.questionCount : 0),
        0,
      ),
    [sortedBooks],
  );

  const scopeSummary = selectedBook
    ? selectedBook.unlocked
      ? `${selectedBook.name} · ${selectedBook.questionCount} 题`
      : `${selectedBook.name} · 试做前 ${selectedBook.trialLimit ?? 10} 题`
    : unlockedCount > 0
      ? `全部已解锁 · ${unlockedCount} 题`
      : '全部已解锁';

  return (
    <>
      <header className="topbar topbar--tab">
        <h1>练习</h1>
        <div className="topbar-actions">
          <button
            type="button"
            className="topbar-pill"
            onClick={() => openSearch()}
            aria-label="打开全库考点速查"
          >
            <svg
              className="topbar-pill__icon"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <circle cx="9" cy="9" r="6" />
              <path d="M13.5 13.5L17.5 17.5" strokeLinecap="round" />
            </svg>
            <span>速查</span>
          </button>
        </div>
      </header>

      <main className="page-main page-main--tab">
        <section className="scope-card" aria-label="练习题册范围">
          <div className="scope-card__head">
            <span className="scope-card__title">练习范围</span>
            <span className="scope-card__meta">{scopeSummary}</span>
          </div>
          <div className="scope-pills" role="group" aria-label="选择题册范围">
            <button
              type="button"
              className={`scope-pill${selectedBookId === null ? ' scope-pill--active' : ''}`}
              aria-pressed={selectedBookId === null}
              onClick={() => setSelectedBookId(null)}
            >
              全部已解锁
            </button>
            {sortedBooks.map((book) => {
              const active = selectedBookId === book.id;
              return (
                <button
                  key={book.id}
                  type="button"
                  className={`scope-pill${active ? ' scope-pill--active' : ''}`}
                  aria-pressed={active}
                  onClick={() => setSelectedBookId(book.id)}
                >
                  {book.name}
                </button>
              );
            })}
          </div>
        </section>

        <section className="mode-grid" aria-label="四种练习模式">
          {PRACTICE_MODES.map((modeCard) => {
            const tagClass =
              modeCard.tagTone === 'warn'
                ? 'mode-card__tag mode-card__tag--warn'
                : modeCard.tagTone === 'rev'
                  ? 'mode-card__tag mode-card__tag--rev'
                  : 'mode-card__tag';
            return (
              <Link
                key={modeCard.id}
                to={buildModeHref(modeCard, selectedBookId)}
                className={`mode-card${modeCard.primary ? ' mode-card--primary' : ''}`}
              >
                <span className={tagClass}>{modeCard.tag}</span>
                <h2 className="mode-card__title">{modeCard.title}</h2>
                <p className="mode-card__desc">{modeCard.description}</p>
              </Link>
            );
          })}
        </section>

        <section className="topic-search-card" aria-label="全库考点速查">
          <div className="topic-search-card__head">
            <h2>全库考点速查</h2>
            <p>检索本地缓存题库，秒查易混法条与红绿修订对照</p>
          </div>
          <button
            type="button"
            className="topic-search-trigger"
            onClick={() => openSearch()}
          >
            <svg
              className="topbar-pill__icon"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <circle cx="9" cy="9" r="6" />
              <path d="M13.5 13.5L17.5 17.5" strokeLinecap="round" />
            </svg>
            <span>搜关键词：公司法、刑法、民法典…</span>
          </button>
          <div className="topic-pills" role="group" aria-label="热门考点一键直查">
            {QUICK_TOPICS.map((topic) => (
              <button
                key={topic}
                type="button"
                className="topic-pill"
                onClick={() => openSearch({ initialQuery: topic })}
              >
                {topic}
              </button>
            ))}
          </div>
        </section>
      </main>
    </>
  );
}

export default PracticePage;
