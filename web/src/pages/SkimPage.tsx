import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useSearchParams } from 'react-router';
import type { CardStateDto, Question } from '@changshi/shared/schemas';
import { CheckCircleIcon } from '../components/Icons';
import { RevisionDiffBlock } from '../components/RevisionDiffBlock';
import {
  useAllCachedQuestions,
  useBookQuestions,
  useBooks,
} from '../hooks/useBooks';
import { usePreferences } from '../hooks/usePreferences';
import { useStudyProgress } from '../hooks/useStudyProgress';
import { useSubPageHeader } from '../layouts/SubPageShell';
import {
  formatQuestionAnswerText,
  getQuestionOptions,
} from '../lib/search';
import '../styles/skim-unlock.css';

type SkimFilter = 'all' | 'revised' | 'unknown';
type CardStatusTone = 'revised' | 'mastered' | 'unlearned';

const QUESTION_TYPE_LABELS: Readonly<Record<Question['type'], string>> = {
  single: '单选',
  judge: '判断',
  recall: '翻卡',
  multi: '多选',
};

const EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>();
const ABOVE_FOLD_EAGER_COUNT = 6;

interface PreparedQuestion {
  readonly question: Question;
  readonly bookName: string;
  readonly answerText: string;
  readonly options: readonly string[] | null;
  readonly hasRevision: boolean;
}

function isUnknownCard(
  questionId: string,
  card: CardStateDto | undefined,
  markedUnknownIds: ReadonlySet<string>,
): boolean {
  if (markedUnknownIds.has(questionId)) {
    return true;
  }
  if (!card) {
    return false;
  }
  if (card.lapses > 0) {
    return true;
  }
  return card.reps > 0 && !card.mastered;
}

interface SkimCardProps {
  readonly item: PreparedQuestion;
  readonly index: number;
  readonly showBookName: boolean;
  readonly statusTone: CardStatusTone;
  readonly isUnknown: boolean;
  readonly isMastered: boolean;
  readonly revealed: boolean;
  readonly focused: boolean;
  readonly deferred: boolean;
  readonly markedInSession: boolean;
  readonly marking: boolean;
  readonly errorText: string | null;
  readonly onToggleReveal: (questionId: string) => void;
  readonly onMarkUnknown: (questionId: string) => void;
  readonly registerCardRef?: (questionId: string, node: HTMLLIElement | null) => void;
}

const SkimCard = memo(function SkimCard({
  item,
  index,
  showBookName,
  statusTone,
  isUnknown,
  isMastered,
  revealed,
  focused,
  deferred,
  markedInSession,
  marking,
  errorText,
  onToggleReveal,
  onMarkUnknown,
  registerCardRef,
}: SkimCardProps) {
  const { question, bookName, answerText, options, hasRevision } = item;
  const className = [
    'skim-card',
    `skim-card--${statusTone}`,
    focused ? 'skim-card--focused' : '',
    deferred ? 'skim-card--deferred' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <li
      ref={
        registerCardRef
          ? (node) => registerCardRef(question.id, node)
          : undefined
      }
      className={className}
      data-question-id={question.id}
      data-status={statusTone}
    >
      <div className="skim-card__meta">
        <div className="skim-card__meta-left">
          <span className="skim-card__index">#{index + 1}</span>
          {showBookName ? (
            <span className="skim-card__book">{bookName}</span>
          ) : null}
        </div>
        <div className="skim-card__tags">
          {hasRevision ? (
            <span className="skim-tag skim-tag--revised">已修订</span>
          ) : null}
          {isMastered ? (
            <span className="skim-tag skim-tag--mastered">已掌握</span>
          ) : null}
          {isUnknown ? (
            <span className="skim-tag skim-tag--unknown">待复习</span>
          ) : null}
          <span className="skim-tag skim-tag--type">
            {QUESTION_TYPE_LABELS[question.type]}
          </span>
        </div>
      </div>

      <h2 className="skim-card__stem">{question.stem}</h2>

      {!revealed ? (
        <button
          type="button"
          className="skim-mask-btn"
          aria-expanded="false"
          onClick={() => onToggleReveal(question.id)}
        >
          点击看答案
        </button>
      ) : (
        <div className="skim-answer-panel">
          <div className="skim-answer-box">
            <div className="skim-answer-box__content">
              <span className="skim-answer-box__label">
                <CheckCircleIcon size={15} className="skim-answer-box__icon" />
                <span>参考答案</span>
              </span>
              <span className="skim-answer-box__text">{answerText}</span>
            </div>
            <button
              type="button"
              className="skim-collapse-btn"
              aria-expanded="true"
              onClick={() => onToggleReveal(question.id)}
            >
              收起
            </button>
          </div>

          {question.explanation ? (
            <p className="skim-explanation">{question.explanation}</p>
          ) : null}

          {hasRevision
            ? question.revisions.map((rev) => (
                <RevisionDiffBlock
                  key={rev.id}
                  revision={rev}
                  options={options}
                  compact
                />
              ))
            : null}

          {errorText ? (
            <p className="form-feedback form-feedback--error" role="alert">
              {errorText}
            </p>
          ) : null}

          <div className="skim-card__footer">
            {question.sourceRef ? (
              <span className="skim-source-ref">{question.sourceRef}</span>
            ) : null}
            <button
              type="button"
              className={
                markedInSession
                  ? 'skim-unknown-btn skim-unknown-btn--marked'
                  : 'skim-unknown-btn'
              }
              aria-pressed={markedInSession}
              disabled={marking}
              onClick={() => onMarkUnknown(question.id)}
            >
              {marking
                ? '加入中…'
                : markedInSession
                  ? '已加入复习队列'
                  : '标为不会，加入复习'}
            </button>
          </div>
        </div>
      )}
    </li>
  );
});

export function SkimPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const bookIdParam = searchParams.get('bookId')?.trim() || undefined;
  const focusedQuestionId = searchParams.get('q')?.trim() || undefined;

  const { books, isLoading: isBooksLoading, isSyncing } = useBooks();
  const bookQuestions = useBookQuestions(bookIdParam);
  const allCachedQuestions = useAllCachedQuestions();
  const { preferences, toggleFontSize } = usePreferences();
  const { cardStatesByQuestionId, recordReview } = useStudyProgress();

  const [filter, setFilter] = useState<SkimFilter>('all');
  const [allExpanded, setAllExpanded] = useState(false);
  const [toggledIds, setToggledIds] = useState<ReadonlySet<string>>(() =>
    focusedQuestionId ? new Set([focusedQuestionId]) : EMPTY_STRING_SET,
  );
  const [markedUnknownIds, setMarkedUnknownIds] = useState<ReadonlySet<string>>(
    () => EMPTY_STRING_SET,
  );
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [markErrors, setMarkErrors] = useState<Readonly<Record<string, string>>>(
    {},
  );

  const focusedCardElRef = useRef<HTMLLIElement | null>(null);
  const scrolledFocusIdRef = useRef<string | null>(null);
  const markedOrPendingIdsRef = useRef<Set<string>>(new Set());

  const handleToggleFontSize = useCallback(() => {
    void toggleFontSize();
  }, [toggleFontSize]);

  const rightAction = useMemo(
    () => (
      <button
        type="button"
        className="skim-font-toggle"
        aria-label={
          preferences.fontSize === 'large'
            ? '切换为标准字号'
            : '切换为大字号'
        }
        aria-pressed={preferences.fontSize === 'large'}
        onClick={handleToggleFontSize}
      >
        Aa
      </button>
    ),
    [handleToggleFontSize, preferences.fontSize],
  );

  useSubPageHeader({
    title: '考前遮罩速览',
    backLabel: '← 返回',
    rightAction,
  });

  useEffect(() => {
    if (!focusedQuestionId) {
      return;
    }
    setToggledIds((prev) => {
      if (allExpanded) {
        if (!prev.has(focusedQuestionId)) {
          return prev;
        }
        const next = new Set(prev);
        next.delete(focusedQuestionId);
        return next;
      }
      if (prev.has(focusedQuestionId)) {
        return prev;
      }
      const next = new Set(prev);
      next.add(focusedQuestionId);
      return next;
    });
  }, [allExpanded, focusedQuestionId]);

  const bookNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const book of books) {
      map.set(book.id, book.name);
    }
    return map;
  }, [books]);

  const scopedQuestions = useMemo(() => {
    if (bookIdParam) {
      if (bookQuestions.questions.length > 0) {
        return bookQuestions.questions;
      }
      return allCachedQuestions.questions.filter(
        (question) => question.bookId === bookIdParam,
      );
    }
    return allCachedQuestions.questions;
  }, [allCachedQuestions.questions, bookIdParam, bookQuestions.questions]);

  const preparedQuestions = useMemo<PreparedQuestion[]>(
    () =>
      scopedQuestions.map((question) => ({
        question,
        bookName: bookNameById.get(question.bookId) ?? question.bookId,
        answerText: formatQuestionAnswerText(question),
        options: getQuestionOptions(question),
        hasRevision: (question.revisions?.length ?? 0) > 0,
      })),
    [bookNameById, scopedQuestions],
  );

  const filterCounts = useMemo(() => {
    let revised = 0;
    let unknown = 0;
    for (const item of preparedQuestions) {
      if (item.hasRevision) {
        revised += 1;
      }
      const card = cardStatesByQuestionId.get(item.question.id);
      if (isUnknownCard(item.question.id, card, markedUnknownIds)) {
        unknown += 1;
      }
    }
    return {
      all: preparedQuestions.length,
      revised,
      unknown,
    };
  }, [cardStatesByQuestionId, markedUnknownIds, preparedQuestions]);

  const visibleItems = useMemo(() => {
    if (filter === 'all') {
      return preparedQuestions;
    }
    if (filter === 'revised') {
      return preparedQuestions.filter((item) => item.hasRevision);
    }
    return preparedQuestions.filter((item) =>
      isUnknownCard(
        item.question.id,
        cardStatesByQuestionId.get(item.question.id),
        markedUnknownIds,
      ),
    );
  }, [cardStatesByQuestionId, filter, markedUnknownIds, preparedQuestions]);

  const registerFocusedCardRef = useCallback(
    (questionId: string, node: HTMLLIElement | null) => {
      if (questionId === focusedQuestionId) {
        focusedCardElRef.current = node;
      }
    },
    [focusedQuestionId],
  );

  useEffect(() => {
    if (
      !focusedQuestionId ||
      scrolledFocusIdRef.current === focusedQuestionId ||
      !focusedCardElRef.current
    ) {
      return;
    }
    scrolledFocusIdRef.current = focusedQuestionId;
    if (typeof focusedCardElRef.current.scrollIntoView === 'function') {
      focusedCardElRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }, [focusedQuestionId, visibleItems.length]);

  const handleToggleExpandAll = useCallback(() => {
    setAllExpanded((prev) => !prev);
    setToggledIds(EMPTY_STRING_SET);
  }, []);

  const handleToggleReveal = useCallback((questionId: string) => {
    setToggledIds((prev) => {
      const next = new Set(prev);
      if (next.has(questionId)) {
        next.delete(questionId);
      } else {
        next.add(questionId);
      }
      return next;
    });
  }, []);

  const handleMarkUnknown = useCallback(
    async (questionId: string) => {
      if (markedOrPendingIdsRef.current.has(questionId)) {
        return;
      }
      markedOrPendingIdsRef.current.add(questionId);
      setMarkingId(questionId);
      setMarkErrors((prev) => {
        if (!prev[questionId]) {
          return prev;
        }
        const next = { ...prev };
        delete next[questionId];
        return next;
      });
      try {
        await recordReview({ questionId, rating: 1 });
        setMarkedUnknownIds((prev) => {
          if (prev.has(questionId)) {
            return prev;
          }
          const next = new Set(prev);
          next.add(questionId);
          return next;
        });
      } catch (error) {
        markedOrPendingIdsRef.current.delete(questionId);
        const message =
          error instanceof Error && error.message
            ? error.message
            : '加入复习队列失败，请稍后重试';
        setMarkErrors((prev) => ({ ...prev, [questionId]: message }));
      } finally {
        setMarkingId((current) => (current === questionId ? null : current));
      }
    },
    [recordReview],
  );

  const handleClearBookScope = useCallback(() => {
    const next = new URLSearchParams(searchParams);
    next.delete('bookId');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const quizPath = bookIdParam
    ? `/quiz?bookId=${encodeURIComponent(bookIdParam)}`
    : '/quiz';
  const currentBookName = bookIdParam
    ? bookNameById.get(bookIdParam) ?? bookQuestions.book?.name ?? bookIdParam
    : null;
  const isInitialLoading =
    preparedQuestions.length === 0 &&
    (isBooksLoading ||
      isSyncing ||
      allCachedQuestions.isLoading ||
      (Boolean(bookIdParam) && bookQuestions.isLoading));

  return (
    <div className="skim-page">
      <div className="skim-toolbar" role="region" aria-label="速览筛选栏">
        <div className="skim-toolbar__row">
          <div className="skim-toolbar__actions">
            <button
              type="button"
              className="skim-toggle-all"
              aria-pressed={allExpanded}
              onClick={handleToggleExpandAll}
            >
              {allExpanded ? '一键收起' : '一键展开'}
            </button>
            <span className="skim-count">
              显示 {visibleItems.length} / {preparedQuestions.length} 题
            </span>
          </div>
          <Link to={quizPath} className="skim-quiz-link">
            切回单选刷题
          </Link>
        </div>

        <div className="skim-chips" role="group" aria-label="题目筛选">
          <button
            type="button"
            className="skim-chip"
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            <span>全部</span>
            <span className="skim-chip__count">{filterCounts.all}</span>
          </button>
          <button
            type="button"
            className="skim-chip skim-chip--revised"
            aria-pressed={filter === 'revised'}
            onClick={() => setFilter('revised')}
          >
            <span>只看已修订</span>
            <span className="skim-chip__count">{filterCounts.revised}</span>
          </button>
          <button
            type="button"
            className="skim-chip"
            aria-pressed={filter === 'unknown'}
            onClick={() => setFilter('unknown')}
          >
            <span>只看不会</span>
            <span className="skim-chip__count">{filterCounts.unknown}</span>
          </button>
        </div>
      </div>

      {currentBookName ? (
        <div className="skim-scope-bar">
          <span className="skim-scope-bar__name">
            当前题册：{currentBookName}
          </span>
          <button
            type="button"
            className="skim-scope-bar__clear"
            onClick={handleClearBookScope}
          >
            查看全部已缓存
          </button>
        </div>
      ) : null}

      {isInitialLoading ? (
        <div className="skim-state-card" role="status">
          <p>正在同步本地题库，请稍候…</p>
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="skim-state-card">
          <p>
            {filter === 'revised'
              ? '当前范围内暂无含修订记录的题目。'
              : filter === 'unknown'
                ? '暂无标为不会或待复习的题目。'
                : '本地暂未缓存题目，请先同步题库或从首页进入。'}
          </p>
          {filter !== 'all' ? (
            <button
              type="button"
              className="link-pill"
              onClick={() => setFilter('all')}
            >
              查看全部题目
            </button>
          ) : (
            <Link to="/" className="link-pill link-pill--primary">
              返回首页
            </Link>
          )}
        </div>
      ) : (
        <ol className="skim-list">
          {visibleItems.map((item, index) => {
            const questionId = item.question.id;
            const card = cardStatesByQuestionId.get(questionId);
            const isMastered = Boolean(card?.mastered);
            const isUnknown = isUnknownCard(questionId, card, markedUnknownIds);
            const statusTone: CardStatusTone = item.hasRevision
              ? 'revised'
              : isMastered
                ? 'mastered'
                : 'unlearned';
            const revealed = allExpanded
              ? !toggledIds.has(questionId)
              : toggledIds.has(questionId);
            const focused = focusedQuestionId === questionId;

            return (
              <SkimCard
                key={questionId}
                item={item}
                index={index}
                showBookName={!bookIdParam}
                statusTone={statusTone}
                isUnknown={isUnknown}
                isMastered={isMastered}
                revealed={revealed}
                focused={focused}
                deferred={!focused && index >= ABOVE_FOLD_EAGER_COUNT}
                markedInSession={markedUnknownIds.has(questionId)}
                marking={markingId === questionId}
                errorText={markErrors[questionId] ?? null}
                onToggleReveal={handleToggleReveal}
                onMarkUnknown={handleMarkUnknown}
                registerCardRef={focused ? registerFocusedCardRef : undefined}
              />
            );
          })}
        </ol>
      )}
    </div>
  );
}

export default SkimPage;
