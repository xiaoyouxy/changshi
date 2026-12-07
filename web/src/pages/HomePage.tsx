import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { BookProgress, BookSummary, DeferProgressResponse } from '@changshi/shared/schemas';
import { BookEmblem, FlameIcon, SearchIcon } from '../components/Icons';
import { useAuth } from '../hooks/useAuth';
import { useBooks } from '../hooks/useBooks';
import { useStudyProgress } from '../hooks/useStudyProgress';
import { useOverlays } from '../layouts/TabShell';
import '../styles/tabs.css';

const DAILY_GOAL = 10;

function getBookBadge(book: BookSummary): {
  readonly label: string;
  readonly className: string;
} {
  if (book.access === 'free') {
    return { label: '免费', className: 'book-badge book-badge--free' };
  }
  if (book.unlocked) {
    return { label: '已解锁', className: 'book-badge book-badge--unlocked' };
  }
  const limit = book.trialLimit ?? 10;
  return {
    label: `试做 ${limit} 题`,
    className: 'book-badge book-badge--locked',
  };
}

const SKELETON_ROWS = [0, 1, 2, 3, 4] as const;

export function HomePage() {
  const auth = useAuth();
  const { books, isLoading: isBooksLoading } = useBooks();
  const {
    progress,
    shouldOfferDefer,
    guestReviewCount,
    buildQueue,
    deferBacklog,
  } = useStudyProgress();
  const { openSearch, openRevisionSamples, openAuth } = useOverlays();

  const [isDeferring, setIsDeferring] = useState(false);
  const [deferNotice, setDeferNotice] = useState<string | null>(null);

  const sortedBooks = useMemo(
    () => [...books].sort((a, b) => a.sort - b.sort),
    [books],
  );

  const bookProgressById = useMemo(() => {
    const map = new Map<string, BookProgress>();
    for (const entry of progress.bookProgress) {
      map.set(entry.bookId, entry);
    }
    return map;
  }, [progress.bookProgress]);

  const queuePreview = useMemo(
    () => buildQueue({ sessionSize: 10 }),
    [buildQueue],
  );

  const { totalQuestions, totalRevised } = useMemo(() => {
    let questions = 0;
    let revised = 0;
    for (const book of sortedBooks) {
      questions += book.questionCount;
      revised += book.revisedCount;
    }
    return { totalQuestions: questions, totalRevised: revised };
  }, [sortedBooks]);

  async function handleDeferBacklog() {
    if (isDeferring) {
      return;
    }
    setIsDeferring(true);
    setDeferNotice(null);
    try {
      const result: DeferProgressResponse = await deferBacklog();
      if (result.applied) {
        setDeferNotice(
          `已顺延 ${result.deferredCount} 题，今日优先复 ${result.remainingDueCount} 题`,
        );
      } else {
        setDeferNotice('当前积压已低于 30 题，可直接开始刷题');
      }
    } catch {
      setDeferNotice('顺延失败，请稍后重试');
    } finally {
      setIsDeferring(false);
    }
  }

  const normalSummary =
    queuePreview.questionIds.length > 0
      ? `待复 ${queuePreview.dueCount} 题 · 新题 ${queuePreview.newCount} 题`
      : `已掌握 ${progress.masteredCount} 题 · 连续 ${progress.streakDays} 天`;

  const todayCount =
    progress.dailyCounts[progress.dailyCounts.length - 1]?.total ?? 0;
  const todayDone = Math.min(DAILY_GOAL, Math.max(0, todayCount));
  const todayPct = Math.round((todayDone / DAILY_GOAL) * 100);

  return (
    <>
      <header className="topbar topbar--tab">
        <h1>常识校本</h1>
        <div className="topbar-actions">
          {progress.streakDays > 0 ? (
            <span
              className="topbar-streak"
              title={`已连续打卡 ${progress.streakDays} 天`}
            >
              <FlameIcon size={13} className="topbar-streak__icon" />
              <span>{progress.streakDays}天</span>
            </span>
          ) : null}
          <button
            type="button"
            className="topbar-pill"
            onClick={() => openSearch()}
            aria-label="打开全库考点速查"
          >
            <SearchIcon size={14} className="topbar-pill__icon" />
            <span>速查</span>
          </button>
          {auth.isAuthenticated && auth.user ? (
            <Link
              to="/me"
              className="topbar-pill topbar-pill--account"
              title={auth.user.maskedEmail}
            >
              <span className="topbar-pill__label">{auth.user.maskedEmail}</span>
            </Link>
          ) : (
            <button
              type="button"
              className="topbar-pill topbar-pill--account"
              onClick={() => openAuth({ mode: 'login', guestReviewCount })}
            >
              登录
            </button>
          )}
        </div>
      </header>

      <main className="page-main page-main--tab">
        <section
          className="home-hero"
          aria-label={shouldOfferDefer ? '到期积压减负' : '今日 10 题主卡'}
        >
          {shouldOfferDefer ? (
            <>
              <div className="home-hero__meta">
                <span className="home-hero__eyebrow">到期积压减负</span>
                <span className="home-hero__stats">
                  当前到期 {progress.dueCount} 题
                </span>
              </div>
              <h2 className="home-hero__title">
                积压 {progress.dueCount} 题，先减负再刷
              </h2>
              <p className="home-hero__sub">
                保留最紧急 20 题今日复习，其余按天顺延不劝退
              </p>
              <div className="home-hero__actions">
                <button
                  type="button"
                  className="home-hero__cta home-hero__cta--defer"
                  onClick={() => void handleDeferBacklog()}
                  disabled={isDeferring}
                >
                  {isDeferring ? '正在顺延…' : '先复 20 题，其余顺延'}
                </button>
                <Link to="/quiz" className="home-hero__ghost">
                  直接刷 10 题
                </Link>
              </div>
            </>
          ) : (
            <>
              <div className="home-hero__meta">
                <span className="home-hero__eyebrow">今日轻量一组</span>
                <span className="home-hero__stats">{normalSummary}</span>
              </div>
              <h2 className="home-hero__title">今日 10 题</h2>
              <p className="home-hero__sub">
                按 FSRS 遗忘曲线优先到期复习，通勤 3 分钟刷完一组
              </p>
              <div className="home-hero__progress">
                <div
                  className="home-hero__bar"
                  role="progressbar"
                  aria-label="今日学习进度"
                  aria-valuenow={todayDone}
                  aria-valuemin={0}
                  aria-valuemax={DAILY_GOAL}
                >
                  <div
                    className={`home-hero__bar-fill${todayDone === 0 ? ' home-hero__bar-fill--empty' : ''}`}
                    style={{ width: `${todayPct}%` }}
                  />
                </div>
                <span className="home-hero__progress-text">
                  {todayDone}/{DAILY_GOAL}
                </span>
              </div>
              <div className="home-hero__actions">
                <Link to="/quiz" className="home-hero__cta">
                  开始今日 10 题
                </Link>
              </div>
            </>
          )}
          {deferNotice ? (
            <p className="home-hero__notice" aria-live="polite">
              {deferNotice}
            </p>
          ) : null}
        </section>

        <button
          type="button"
          className="trust-bar"
          onClick={() => openRevisionSamples()}
        >
          <span className="trust-bar__left">
            <span className="trust-bar__dot" aria-hidden="true" />
            <span>
              {totalQuestions > 0
                ? `2027 考情法条已核对 · 修订 ${totalRevised} 题`
                : '2027 考情法条已核对 · 现行法条修订对照'}
            </span>
          </span>
          <span className="trust-bar__action">查看修订样本</span>
        </button>

        <section className="catalog-section" aria-label="学科题册目录">
          <div className="catalog-section__head">
            <h2>学科题册</h2>
            <span className="catalog-section__count">
              {sortedBooks.length > 0
                ? `共 ${sortedBooks.length} 册 · ${totalQuestions} 题`
                : '共 5 册'}
            </span>
          </div>

          <ul className="book-list">
            {isBooksLoading && sortedBooks.length === 0
              ? SKELETON_ROWS.map((idx) => (
                  <li
                    key={idx}
                    className="book-row book-row--skeleton"
                    aria-hidden="true"
                  />
                ))
              : sortedBooks.map((book) => {
                  const bp = bookProgressById.get(book.id);
                  const total = bp?.totalCount || book.questionCount;
                  const mastered = bp?.masteredCount ?? 0;
                  const pct =
                    total > 0
                      ? Math.min(100, Math.round((mastered / total) * 100))
                      : 0;
                  const badge = getBookBadge(book);

                  return (
                    <li
                      key={book.id}
                      className="book-row"
                      data-book-id={book.id}
                    >
                      <Link
                        to={`/quiz?bookId=${encodeURIComponent(book.id)}`}
                        className="book-row__main"
                      >
                        <BookEmblem
                          bookId={book.id}
                          sort={book.sort}
                          size={18}
                          className="book-row__emblem"
                        />
                        <div className="book-row__body">
                          <div className="book-row__top">
                            <span className="book-row__name">{book.name}</span>
                            <span className={badge.className}>{badge.label}</span>
                          </div>
                          <div className="book-row__meta">
                            <span>
                              已掌握 {mastered}/{total} 题
                            </span>
                            {book.revisedCount > 0 ? (
                              <span className="book-row__rev">
                                修订 {book.revisedCount}
                              </span>
                            ) : null}
                          </div>
                          <div className="book-row__bar" aria-hidden="true">
                            <div
                              className={`book-row__bar-fill${pct === 0 ? ' book-row__bar-fill--empty' : ''}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </Link>
                      <Link
                        to={`/skim?bookId=${encodeURIComponent(book.id)}`}
                        className="book-row__skim"
                        aria-label={`考前速览 ${book.name}`}
                      >
                        速览
                      </Link>
                    </li>
                  );
                })}
          </ul>
        </section>
      </main>
    </>
  );
}

export default HomePage;
