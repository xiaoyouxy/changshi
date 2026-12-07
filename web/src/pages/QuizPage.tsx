import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import { m, useReducedMotion } from 'motion/react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { DEFAULT_SESSION_SIZE } from '@changshi/shared/queue';
import type {
  BookSummary,
  Question,
  QuestionRevision,
  ReviewRating,
} from '@changshi/shared/schemas';
import {
  CheckCircleIcon,
  CloseIcon,
  FlameIcon,
  XCircleIcon,
} from '../components/Icons';
import { RevisionDiffBlock } from '../components/RevisionDiffBlock';
import { useAllCachedQuestions, useBookQuestions, useBooks } from '../hooks/useBooks';
import { usePreferences } from '../hooks/usePreferences';
import { useStudyProgress } from '../hooks/useStudyProgress';
import { useSubPageHeader } from '../layouts/SubPageShell';
import { formatQuestionAnswerText, getQuestionOptions } from '../lib/search';
import '../styles/quiz.css';

const SESSION_SUMMARY_STORAGE_KEY = 'changshi:quiz-summary:v1';
const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

type QuizModeParam = 'quiz' | 'mistakes' | 'recall';

interface QuizAnswerRecord {
  readonly questionId: string;
  readonly isCorrect: boolean;
  readonly rating: ReviewRating;
  readonly selectedIndex?: number;
  readonly selectedBool?: boolean;
  readonly answeredAtMs: number;
  readonly dueAt: string | null;
}

interface QuizSessionSummaryPayload {
  readonly totalCount: number;
  readonly correctCount: number;
  readonly maxStreak: number;
  readonly elapsedMs: number;
  readonly bookId: string | null;
  readonly bookName: string | null;
  readonly mode: QuizModeParam;
  readonly completedAt: string;
  readonly reviewSchedule: {
    readonly todayCount: number;
    readonly shortTermCount: number;
    readonly longTermCount: number;
  };
  readonly nextDueLabels: readonly string[];
}

function parseQuizMode(raw: string | null): QuizModeParam {
  if (raw === 'mistakes' || raw === 'recall') {
    return raw;
  }
  return 'quiz';
}

type OptionFeedbackState =
  | 'idle'
  | 'selected-correct'
  | 'revealed-correct'
  | 'selected-wrong'
  | 'dim';

const OPTION_STATE_CLASS: Readonly<Record<OptionFeedbackState, string>> = {
  idle: '',
  'selected-correct': 'quiz-option--correct quiz-option--pop',
  'revealed-correct': 'quiz-option--correct',
  'selected-wrong': 'quiz-option--wrong quiz-option--shake',
  dim: 'quiz-option--dim',
};

function resolveOptionFeedbackState(
  answered: boolean,
  isSelected: boolean,
  isCorrect: boolean,
): OptionFeedbackState {
  if (!answered) {
    return 'idle';
  }
  if (isCorrect) {
    return isSelected ? 'selected-correct' : 'revealed-correct';
  }
  return isSelected ? 'selected-wrong' : 'dim';
}

function getQuestionTypeLabel(type: Question['type']): string {
  switch (type) {
    case 'single':
      return '单选题';
    case 'judge':
      return '判断题';
    case 'recall':
      return '翻卡自测';
    case 'multi':
      return '多选题';
  }
}

function formatNextReviewLabel(
  dueAtIso: string | null,
  nowMs: number,
  rating: ReviewRating,
): string {
  if (!dueAtIso) {
    return rating === 1 ? '今日重练' : '已排入复习';
  }
  const dueMs = new Date(dueAtIso).getTime();
  if (!Number.isFinite(dueMs)) {
    return rating === 1 ? '今日重练' : '已排入复习';
  }
  const diffMs = dueMs - nowMs;
  if (diffMs <= 2 * MS_PER_MINUTE) {
    return '稍后重练';
  }
  if (diffMs < MS_PER_HOUR) {
    return `${Math.max(1, Math.round(diffMs / MS_PER_MINUTE))} 分钟后重练`;
  }
  if (diffMs < MS_PER_DAY) {
    return `${Math.max(1, Math.round(diffMs / MS_PER_HOUR))} 小时后复习`;
  }
  const days = Math.max(1, Math.round(diffMs / MS_PER_DAY));
  if (days === 1) {
    return '明日复习';
  }
  return `${days} 天后复习`;
}

function formatRevisionDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function pickLatestRevision(
  revisions: readonly QuestionRevision[],
): QuestionRevision | null {
  if (revisions.length === 0) {
    return null;
  }
  for (let i = revisions.length - 1; i >= 0; i -= 1) {
    const rev = revisions[i]!;
    if (rev.kind !== 'verified') {
      return rev;
    }
  }
  return revisions[revisions.length - 1] ?? null;
}

interface FullRevisionDialogProps {
  readonly open: boolean;
  readonly stem: string;
  readonly options: readonly string[] | null;
  readonly revisions: readonly QuestionRevision[];
  readonly onClose: () => void;
}

function FullRevisionDialog({
  open,
  stem,
  options,
  revisions,
  onClose,
}: FullRevisionDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  function handleDialogClose() {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
    }
    if (openRef.current) {
      onClose();
    }
  }

  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    const dialog = dialogRef.current;
    if (!dialog || event.target !== dialog) {
      return;
    }
    const rect = dialog.getBoundingClientRect();
    const hasBox = rect.width > 0 && rect.height > 0;
    const isSyntheticZero = event.clientX === 0 && event.clientY === 0;
    const insideBox =
      hasBox &&
      !isSyntheticZero &&
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (!insideBox) {
      dialog.close();
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog app-dialog--sheet"
      aria-labelledby={titleId}
      onClose={handleDialogClose}
      onClick={handleBackdropClick}
      {...({ closedby: 'any' } as Record<string, unknown>)}
    >
      <div className="dialog-surface">
        {open ? (
          <>
            <header className="dialog-header">
              <div>
                <h2 id={titleId} className="dialog-title">
                  完整修订与出处
                </h2>
                <p className="dialog-subtitle">共 {revisions.length} 条核校记录</p>
              </div>
              <button
                type="button"
                className="dialog-close"
                onClick={() => dialogRef.current?.close()}
                aria-label="关闭完整修订抽屉"
              >
                关闭
              </button>
            </header>
            <div className="dialog-body">
              <p className="quiz-revision-dialog-stem">{stem}</p>
              <ol className="quiz-revision-dialog-list">
                {revisions.map((rev) => (
                  <li key={rev.id} className="quiz-revision-dialog-item">
                    <span className="quiz-revision-dialog-date">
                      核校日期：{formatRevisionDate(rev.createdAt)}
                    </span>
                    <RevisionDiffBlock revision={rev} options={options} />
                  </li>
                ))}
              </ol>
            </div>
          </>
        ) : null}
      </div>
    </dialog>
  );
}

export function QuizPage() {
  const [headerSyncTick, setHeaderSyncTick] = useState(0);
  useEffect(() => {
    setHeaderSyncTick(1);
  }, []);
  useSubPageHeader({ hidden: true, backLabel: String(headerSyncTick) });

  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const prefersReducedMotion = useReducedMotion();

  const bookId = searchParams.get('bookId') || undefined;
  const mode = parseQuizMode(searchParams.get('mode'));
  const sessionKey = `${bookId ?? 'all'}:${mode}`;

  const {
    books,
    isLoading: booksLoading,
    isSyncing,
    isError: booksError,
    refreshBooks,
  } = useBooks();
  const { questions: cachedQuestions, isLoading: cachedQuestionsLoading } =
    useAllCachedQuestions();
  const scopedBookQuery = useBookQuestions(bookId);
  const { preferences, toggleFontSize } = usePreferences();
  const {
    isLoading: progressLoading,
    buildQueue,
    recordReview,
  } = useStudyProgress();

  const [sessionQuestionIds, setSessionQuestionIds] = useState<string[]>([]);
  const [initializedKey, setInitializedKey] = useState<string | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answersById, setAnswersById] = useState<
    Record<string, QuizAnswerRecord>
  >({});
  const [revealedRecall, setRevealedRecall] = useState(false);
  const [streak, setStreak] = useState(0);
  const [maxStreak, setMaxStreak] = useState(0);
  const [revisionDialogOpen, setRevisionDialogOpen] = useState(false);
  const [isFinishing, setIsFinishing] = useState(false);

  const startedAtRef = useRef<number>(Date.now());
  const pendingSavesRef = useRef<Promise<unknown>[]>([]);
  const dueAtByIdRef = useRef<Map<string, string>>(new Map());
  const answeredIdsRef = useRef<Set<string>>(new Set());
  const advancedFromIndexRef = useRef<number>(-1);

  useEffect(() => {
    void import('@changshi/shared/fsrs').then((mod) => mod.getFsrsScheduler());
  }, []);

  useEffect(() => {
    setSessionQuestionIds([]);
    setInitializedKey(null);
    setCurrentIndex(0);
    setAnswersById({});
    setRevealedRecall(false);
    setStreak(0);
    setMaxStreak(0);
    setRevisionDialogOpen(false);
    setIsFinishing(false);
    startedAtRef.current = Date.now();
    pendingSavesRef.current = [];
    dueAtByIdRef.current = new Map();
    answeredIdsRef.current = new Set();
    advancedFromIndexRef.current = -1;
  }, [sessionKey]);

  const booksById = useMemo(() => {
    const map = new Map<string, BookSummary>();
    for (const book of books) {
      map.set(book.id, book);
    }
    if (scopedBookQuery.book) {
      map.set(scopedBookQuery.book.id, scopedBookQuery.book);
    }
    return map;
  }, [books, scopedBookQuery.book]);

  const questionsById = useMemo(() => {
    const map = new Map<string, Question>();
    for (const q of cachedQuestions) {
      map.set(q.id, q);
    }
    if (bookId) {
      for (const q of scopedBookQuery.questions) {
        map.set(q.id, q);
      }
    }
    return map;
  }, [cachedQuestions, bookId, scopedBookQuery.questions]);

  const hasAvailableQuestions = bookId
    ? scopedBookQuery.questions.length > 0 ||
      cachedQuestions.some((q) => q.bookId === bookId)
    : cachedQuestions.length > 0;

  const isWaitingForData =
    booksLoading ||
    cachedQuestionsLoading ||
    progressLoading ||
    isSyncing ||
    (Boolean(bookId) && scopedBookQuery.isLoading) ||
    (!bookId && !hasAvailableQuestions && books.length > 0 && !booksError);

  useEffect(() => {
    if (initializedKey === sessionKey) {
      return;
    }
    if (isWaitingForData) {
      return;
    }
    const built = buildQueue({
      bookId,
      mode,
      sessionSize: DEFAULT_SESSION_SIZE,
    });
    if (built.questionIds.length > 0) {
      setSessionQuestionIds([...built.questionIds]);
      setInitializedKey(sessionKey);
      startedAtRef.current = Date.now();
      return;
    }
    if (bookId && scopedBookQuery.questions.length > 0 && mode !== 'mistakes') {
      const fallbackPool =
        mode === 'recall'
          ? (() => {
              const recallItems = scopedBookQuery.questions.filter(
                (q) => q.type === 'recall' || q.type === 'multi',
              );
              return recallItems.length > 0
                ? recallItems
                : scopedBookQuery.questions;
            })()
          : scopedBookQuery.questions;
      setSessionQuestionIds(
        fallbackPool.slice(0, DEFAULT_SESSION_SIZE).map((q) => q.id),
      );
      setInitializedKey(sessionKey);
      startedAtRef.current = Date.now();
      return;
    }
    if (
      hasAvailableQuestions ||
      (!booksLoading && books.length === 0) ||
      (Boolean(bookId) && !scopedBookQuery.isLoading && !scopedBookQuery.isError)
    ) {
      setSessionQuestionIds([]);
      setInitializedKey(sessionKey);
    }
  }, [
    initializedKey,
    sessionKey,
    isWaitingForData,
    buildQueue,
    bookId,
    mode,
    scopedBookQuery.questions,
    scopedBookQuery.isLoading,
    scopedBookQuery.isError,
    hasAvailableQuestions,
    booksLoading,
    books.length,
  ]);

  const sessionQuestions = useMemo(() => {
    const resolved: Question[] = [];
    for (const id of sessionQuestionIds) {
      const q = questionsById.get(id);
      if (q) {
        resolved.push(q);
      }
    }
    return resolved;
  }, [sessionQuestionIds, questionsById]);

  const activeBook = bookId ? booksById.get(bookId) ?? null : null;
  const isPaidTrialBook = Boolean(
    activeBook && activeBook.access === 'paid' && !activeBook.unlocked,
  );

  const currentQuestion = sessionQuestions[currentIndex] ?? null;
  const currentAnswer = currentQuestion
    ? answersById[currentQuestion.id] ?? null
    : null;
  const currentBookName = currentQuestion
    ? booksById.get(currentQuestion.bookId)?.name ?? ''
    : '';
  const currentOptions = currentQuestion
    ? getQuestionOptions(currentQuestion)
    : null;
  const latestRevision = currentQuestion
    ? pickLatestRevision(currentQuestion.revisions)
    : null;
  const showWrongRevisionDiff = Boolean(
    currentAnswer && !currentAnswer.isCorrect && latestRevision,
  );

  const { refetch: refetchScopedBook } = scopedBookQuery;

  const handleRetry = useCallback(() => {
    setInitializedKey(null);
    answeredIdsRef.current = new Set();
    advancedFromIndexRef.current = -1;
    void refreshBooks();
    if (bookId) {
      void refetchScopedBook();
    }
  }, [bookId, refetchScopedBook, refreshBooks]);

  const handleExit = useCallback(() => {
    if (location.key !== 'default' && window.history.length > 1) {
      void navigate(-1);
      return;
    }
    void navigate('/');
  }, [location.key, navigate]);

  const commitAnswer = useCallback(
    (
      question: Question,
      isCorrect: boolean,
      selection: {
        readonly selectedIndex?: number;
        readonly selectedBool?: boolean;
      },
    ) => {
      if (answeredIdsRef.current.has(question.id) || answersById[question.id]) {
        return;
      }
      answeredIdsRef.current.add(question.id);

      const rating: ReviewRating = isCorrect ? 3 : 1;
      const answeredAtMs = Date.now();
      const nextStreak = isCorrect ? streak + 1 : 0;

      setAnswersById((prev) => ({
        ...prev,
        [question.id]: {
          questionId: question.id,
          isCorrect,
          rating,
          selectedIndex: selection.selectedIndex,
          selectedBool: selection.selectedBool,
          answeredAtMs,
          dueAt: null,
        },
      }));
      setStreak(nextStreak);
      setMaxStreak((prev) => Math.max(prev, nextStreak));

      const savePromise = recordReview({
        questionId: question.id,
        rating,
        source: 'solo',
      })
        .then((result) => {
          dueAtByIdRef.current.set(question.id, result.cardState.dueAt);
          setAnswersById((prev) => {
            const existing = prev[question.id];
            if (!existing) {
              return prev;
            }
            return {
              ...prev,
              [question.id]: {
                ...existing,
                dueAt: result.cardState.dueAt,
              },
            };
          });
        })
        .catch(() => {});

      pendingSavesRef.current.push(savePromise);
    },
    [answersById, recordReview, streak],
  );

  const handleAdvance = useCallback(async () => {
    if (
      !currentQuestion ||
      !currentAnswer ||
      isFinishing ||
      advancedFromIndexRef.current >= currentIndex
    ) {
      return;
    }

    advancedFromIndexRef.current = currentIndex;

    const isLastQuestion = currentIndex >= sessionQuestions.length - 1;
    if (!isLastQuestion) {
      setCurrentIndex(currentIndex + 1);
      setRevealedRecall(false);
      setRevisionDialogOpen(false);
      return;
    }

    setIsFinishing(true);
    await Promise.allSettled(pendingSavesRef.current);

    if (isPaidTrialBook && activeBook) {
      void navigate(
        `/unlock?from=trial&bookId=${encodeURIComponent(activeBook.id)}`,
      );
      return;
    }

    const completedAtMs = Date.now();
    const elapsedMs = Math.max(1000, completedAtMs - startedAtRef.current);
    let correctCount = 0;
    let todayCount = 0;
    let shortTermCount = 0;
    let longTermCount = 0;
    const nextDueLabels: string[] = [];

    for (const q of sessionQuestions) {
      const record = answersById[q.id];
      if (!record) {
        continue;
      }
      if (record.isCorrect) {
        correctCount += 1;
      }
      const dueAt = dueAtByIdRef.current.get(q.id) ?? record.dueAt;
      nextDueLabels.push(
        formatNextReviewLabel(dueAt, completedAtMs, record.rating),
      );
      if (!dueAt) {
        if (record.rating === 1) {
          todayCount += 1;
        } else {
          shortTermCount += 1;
        }
        continue;
      }
      const diffDays =
        (new Date(dueAt).getTime() - completedAtMs) / MS_PER_DAY;
      if (diffDays < 1) {
        todayCount += 1;
      } else if (diffDays < 4) {
        shortTermCount += 1;
      } else {
        longTermCount += 1;
      }
    }

    const summary: QuizSessionSummaryPayload = {
      totalCount: sessionQuestions.length,
      correctCount,
      maxStreak,
      elapsedMs,
      bookId: bookId ?? null,
      bookName: activeBook?.name ?? null,
      mode,
      completedAt: new Date(completedAtMs).toISOString(),
      reviewSchedule: {
        todayCount,
        shortTermCount,
        longTermCount,
      },
      nextDueLabels,
    };

    try {
      sessionStorage.setItem(
        SESSION_SUMMARY_STORAGE_KEY,
        JSON.stringify(summary),
      );
    } catch {
      void 0;
    }

    void navigate('/summary', { state: summary });
  }, [
    activeBook,
    answersById,
    bookId,
    currentAnswer,
    currentIndex,
    currentQuestion,
    isFinishing,
    isPaidTrialBook,
    maxStreak,
    mode,
    navigate,
    sessionQuestions,
  ]);

  if (initializedKey !== sessionKey && isWaitingForData) {
    return (
      <div className="quiz-page">
        <header className="quiz-topbar">
          <button
            type="button"
            className="quiz-topbar__btn"
            onClick={handleExit}
            aria-label="退出答题"
          >
            <CloseIcon size={17} />
          </button>
          <div className="quiz-topbar__right">
            <span className="quiz-topbar__counter">--/--</span>
          </div>
        </header>
        <section className="shell-card quiz-state-card">
          <h2>正在准备今日题目…</h2>
          <p>正在同步题册与遗忘曲线队列，马上开始。</p>
        </section>
      </div>
    );
  }

  if (
    (booksError || (Boolean(bookId) && scopedBookQuery.isError)) &&
    sessionQuestions.length === 0
  ) {
    return (
      <div className="quiz-page">
        <header className="quiz-topbar">
          <button
            type="button"
            className="quiz-topbar__btn"
            onClick={handleExit}
            aria-label="退出答题"
          >
            <CloseIcon size={17} />
          </button>
        </header>
        <section className="shell-card quiz-state-card">
          <h2>
            {bookId && !booksError
              ? '未找到该题册或题目加载失败'
              : '题目加载失败'}
          </h2>
          <p>
            {bookId && !booksError
              ? '该题册不存在、尚未离线缓存，或当前网络不可用，请重试或返回首页切换题册。'
              : '未能连接到题库服务，请检查网络后重试。'}
          </p>
          <div className="link-list">
            <button
              type="button"
              className="link-pill link-pill--primary"
              onClick={handleRetry}
            >
              重新加载
            </button>
            <button
              type="button"
              className="link-pill"
              onClick={() => void navigate('/')}
            >
              回首页
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (!currentQuestion) {
    return (
      <div className="quiz-page">
        <header className="quiz-topbar">
          <button
            type="button"
            className="quiz-topbar__btn"
            onClick={handleExit}
            aria-label="退出答题"
          >
            <CloseIcon size={17} />
          </button>
        </header>
        <section className="shell-card quiz-state-card">
          <h2>
            {mode === 'mistakes' ? '当前暂无错题需要重练' : '当前范围暂无可练题目'}
          </h2>
          <p>
            {mode === 'mistakes'
              ? '你在当前范围内还没有答错或待巩固的题目，可以先刷一组常规新题。'
              : '今日新题或当前题册队列已完成，可以返回首页切换其他题册。'}
          </p>
          <div className="link-list">
            {mode === 'mistakes' ? (
              <button
                type="button"
                className="link-pill link-pill--primary"
                onClick={() => void navigate('/quiz')}
              >
                直接刷 10 题
              </button>
            ) : bookId ? (
              <button
                type="button"
                className="link-pill link-pill--primary"
                onClick={handleRetry}
              >
                重新加载
              </button>
            ) : null}
            <button
              type="button"
              className="link-pill"
              onClick={() => void navigate('/')}
            >
              回首页
            </button>
          </div>
        </section>
      </div>
    );
  }

  const isLastQuestion = currentIndex >= sessionQuestions.length - 1;
  const nextDueText = currentAnswer
    ? formatNextReviewLabel(
        currentAnswer.dueAt,
        currentAnswer.answeredAtMs,
        currentAnswer.rating,
      )
    : '';

  return (
    <div className="quiz-page">
      <header className="quiz-topbar">
        <button
          type="button"
          className="quiz-topbar__btn"
          onClick={handleExit}
          aria-label="退出答题"
        >
          <CloseIcon size={17} />
        </button>
        <div className="quiz-topbar__right">
          <button
            type="button"
            className={
              preferences.fontSize === 'large'
                ? 'quiz-topbar__btn quiz-topbar__btn--active'
                : 'quiz-topbar__btn'
            }
            onClick={() => void toggleFontSize()}
            aria-label="切换字号"
            aria-pressed={preferences.fontSize === 'large'}
          >
            Aa
          </button>
          <span className="quiz-topbar__counter" aria-label="答题进度">
            {currentIndex + 1}/{sessionQuestions.length}
          </span>
        </div>
      </header>

      <div className="quiz-progress-row">
        <div
          className="quiz-segments"
          role="progressbar"
          aria-label="本组答题进度"
          aria-valuemin={1}
          aria-valuemax={sessionQuestions.length}
          aria-valuenow={currentIndex + 1}
        >
          {sessionQuestions.map((q, idx) => {
            const ans = answersById[q.id];
            const stateClass = ans
              ? ans.isCorrect
                ? 'quiz-segment quiz-segment--correct'
                : 'quiz-segment quiz-segment--wrong'
              : idx === currentIndex
                ? 'quiz-segment quiz-segment--current'
                : 'quiz-segment';
            return (
              <div key={q.id} className={stateClass}>
                {ans || idx === currentIndex ? (
                  <m.div
                    className="quiz-segment__fill"
                    initial={prefersReducedMotion ? false : { scaleX: 0 }}
                    animate={prefersReducedMotion ? undefined : { scaleX: 1 }}
                    transition={
                      prefersReducedMotion
                        ? undefined
                        : { duration: 0.22, ease: 'easeOut' }
                    }
                  />
                ) : null}
              </div>
            );
          })}
        </div>
        {streak >= 2 ? (
          <m.span
            key={streak}
            className="quiz-streak-badge"
            aria-live="polite"
            initial={
              prefersReducedMotion ? false : { scale: 0.72, opacity: 0 }
            }
            animate={
              prefersReducedMotion ? undefined : { scale: 1, opacity: 1 }
            }
            transition={
              prefersReducedMotion
                ? undefined
                : { type: 'spring', stiffness: 460, damping: 24 }
            }
          >
            <FlameIcon size={13} className="quiz-streak-badge__icon" />
            <span>连对 {streak}</span>
          </m.span>
        ) : null}
      </div>

      <div
        className={
          currentAnswer ? 'quiz-body quiz-body--answered' : 'quiz-body'
        }
      >
        <m.div
          key={currentQuestion.id}
          className="quiz-question-stage"
          initial={prefersReducedMotion ? false : { opacity: 0, x: 14 }}
          animate={prefersReducedMotion ? undefined : { opacity: 1, x: 0 }}
          transition={
            prefersReducedMotion ? undefined : { duration: 0.18, ease: 'easeOut' }
          }
        >
          <section className="quiz-stem-area" aria-label="题目内容">
            <div className="quiz-meta-row">
              <span className="quiz-type-tag">
                {getQuestionTypeLabel(currentQuestion.type)}
              </span>
              {currentBookName ? (
                <span className="quiz-book-tag">{currentBookName}</span>
              ) : null}
            </div>
            <h2 className="quiz-stem">{currentQuestion.stem}</h2>
          </section>

          {currentQuestion.type === 'single' ? (
            <div className="quiz-options" role="group" aria-label="单选题选项">
              {currentQuestion.options.map((option, idx) => {
                const letter = OPTION_LETTERS[idx] ?? String(idx + 1);
                const isSelected = currentAnswer?.selectedIndex === idx;
                const isCorrectOption = idx === currentQuestion.answer;
                const feedbackState = resolveOptionFeedbackState(
                  Boolean(currentAnswer),
                  isSelected,
                  isCorrectOption,
                );
                const modifier = OPTION_STATE_CLASS[feedbackState];
                const optionClass = modifier
                  ? `quiz-option ${modifier}`
                  : 'quiz-option';
                return (
                  <button
                    key={`${currentQuestion.id}-${idx}`}
                    type="button"
                    className={optionClass}
                    disabled={Boolean(currentAnswer)}
                    onClick={() =>
                      commitAnswer(
                        currentQuestion,
                        idx === currentQuestion.answer,
                        { selectedIndex: idx },
                      )
                    }
                  >
                    <span className="quiz-option__letter">{letter}</span>
                    <span className="quiz-option__text">{option}</span>
                    {currentAnswer && isCorrectOption ? (
                      <span className="quiz-option__mark" aria-hidden="true">
                        <CheckCircleIcon size={18} />
                      </span>
                    ) : currentAnswer && isSelected ? (
                      <span className="quiz-option__mark" aria-hidden="true">
                        <XCircleIcon size={18} />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : currentQuestion.type === 'judge' ? (
            <div className="quiz-judge-grid" role="group" aria-label="判断题选项">
              {(
                [
                  { label: '对', value: true },
                  { label: '错', value: false },
                ] as const
              ).map((choice) => {
                const isSelected = currentAnswer?.selectedBool === choice.value;
                const isCorrectChoice = choice.value === currentQuestion.answer;
                const feedbackState = resolveOptionFeedbackState(
                  Boolean(currentAnswer),
                  isSelected,
                  isCorrectChoice,
                );
                const modifier = OPTION_STATE_CLASS[feedbackState];
                const judgeClass = modifier
                  ? `quiz-option quiz-judge-btn ${modifier}`
                  : 'quiz-option quiz-judge-btn';
                return (
                  <button
                    key={choice.label}
                    type="button"
                    className={judgeClass}
                    disabled={Boolean(currentAnswer)}
                    onClick={() =>
                      commitAnswer(
                        currentQuestion,
                        choice.value === currentQuestion.answer,
                        { selectedBool: choice.value },
                      )
                    }
                  >
                    <span>{choice.label}</span>
                    {currentAnswer && isCorrectChoice ? (
                      <span className="quiz-option__mark" aria-hidden="true">
                        <CheckCircleIcon size={18} />
                      </span>
                    ) : currentAnswer && isSelected ? (
                      <span className="quiz-option__mark" aria-hidden="true">
                        <XCircleIcon size={18} />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="quiz-recall-area">
              {currentQuestion.type === 'multi' ? (
                <ul className="quiz-multi-list" aria-label="多选题候选选项">
                  {currentQuestion.options.map((opt, idx) => (
                    <li key={opt} className="quiz-multi-item">
                      <span className="quiz-option__letter">
                        {OPTION_LETTERS[idx] ?? String(idx + 1)}
                      </span>
                      <span>{opt}</span>
                    </li>
                  ))}
                </ul>
              ) : null}

              {!revealedRecall && !currentAnswer ? (
                <button
                  type="button"
                  className="quiz-reveal-btn"
                  onClick={() => setRevealedRecall(true)}
                >
                  查看参考答案
                </button>
              ) : (
                <>
                  <div className="quiz-recall-answer">
                    <span className="quiz-recall-answer__label">参考答案</span>
                    <p className="quiz-recall-answer__text">
                      {formatQuestionAnswerText(currentQuestion)}
                    </p>
                  </div>
                  {!currentAnswer ? (
                    <div
                      className="quiz-self-rate-grid"
                      role="group"
                      aria-label="翻卡自评"
                    >
                      <button
                        type="button"
                        className="quiz-self-rate-btn quiz-self-rate-btn--again"
                        onClick={() => commitAnswer(currentQuestion, false, {})}
                      >
                        没记住
                      </button>
                      <button
                        type="button"
                        className="quiz-self-rate-btn quiz-self-rate-btn--good"
                        onClick={() => commitAnswer(currentQuestion, true, {})}
                      >
                        记住了
                      </button>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          )}
        </m.div>
      </div>

      {currentAnswer ? (
        <m.div
          key={`drawer-${currentQuestion.id}`}
          className={
            currentAnswer.isCorrect
              ? 'quiz-drawer quiz-drawer--correct'
              : 'quiz-drawer quiz-drawer--wrong'
          }
          initial={prefersReducedMotion ? false : { opacity: 0, y: 24 }}
          animate={prefersReducedMotion ? undefined : { opacity: 1, y: 0 }}
          transition={
            prefersReducedMotion ? undefined : { duration: 0.2, ease: 'easeOut' }
          }
        >
          <section
            className={
              showWrongRevisionDiff
                ? 'quiz-feedback quiz-feedback--with-diff'
                : 'quiz-feedback'
            }
            aria-label="判分与解析"
          >
            <div className="quiz-feedback__top">
              <span
                className={
                  currentAnswer.isCorrect
                    ? 'quiz-verdict quiz-verdict--correct'
                    : 'quiz-verdict quiz-verdict--wrong'
                }
              >
                {currentAnswer.isCorrect ? (
                  <CheckCircleIcon size={18} className="quiz-verdict__icon" />
                ) : (
                  <XCircleIcon size={18} className="quiz-verdict__icon" />
                )}
                <span>{currentAnswer.isCorrect ? '答对了' : '答错了'}</span>
              </span>
              <span className="quiz-next-due">下次复习：{nextDueText}</span>
            </div>

            {currentQuestion.explanation ? (
              <p className="quiz-explanation">{currentQuestion.explanation}</p>
            ) : null}

            {showWrongRevisionDiff && latestRevision ? (
              <>
                <RevisionDiffBlock
                  revision={latestRevision}
                  options={currentOptions}
                  compact
                />
                <button
                  type="button"
                  className="quiz-revision-detail-btn"
                  onClick={() => setRevisionDialogOpen(true)}
                >
                  查看完整修订与出处
                </button>
              </>
            ) : null}
          </section>

          <footer className="quiz-footer">
            <button
              type="button"
              className={
                currentAnswer.isCorrect
                  ? 'quiz-next-btn'
                  : 'quiz-next-btn quiz-next-btn--wrong'
              }
              disabled={isFinishing}
              onClick={() => void handleAdvance()}
            >
              {isFinishing ? '结算中…' : isLastQuestion ? '完成本组' : '下一题'}
            </button>
          </footer>
        </m.div>
      ) : null}

      <FullRevisionDialog
        open={revisionDialogOpen}
        stem={currentQuestion.stem}
        options={currentOptions}
        revisions={currentQuestion.revisions}
        onClose={() => setRevisionDialogOpen(false)}
      />
    </div>
  );
}

export default QuizPage;
