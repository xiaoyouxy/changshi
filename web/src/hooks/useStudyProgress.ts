import { useCallback, useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BACKLOG_DEFER_THRESHOLD,
  buildStudyQueue,
  planBacklogDefer,
  type QueueCardSnapshot,
  type QueueQuestionItem,
  type StudyMode,
  type StudyQueueResult,
} from '@changshi/shared/queue';
import type {
  BookProgress,
  BookSummary,
  CardStateDto,
  DeferProgressResponse,
  ProgressResponse,
  Question,
  ReviewRating,
  ReviewSource,
} from '@changshi/shared/schemas';
import {
  computeDailyCounts,
  computeProgressSummary,
  toDayKey,
} from '@changshi/shared/stats';
import type {
  GuestDeferOverridesMap,
  GuestReviewRecord,
  PendingReviewRecord,
} from '../db/dexie';
import {
  deferProgress,
  fetchProgress,
  submitReview,
} from '../lib/api';
import {
  flushPendingReviews,
  type FlushPendingReviewsResult,
  isPermanentReviewError,
} from '../lib/sync';
import { useAuth } from './useAuth';
import { useAllCachedQuestions, useBooks } from './useBooks';
import { usePreferences } from './usePreferences';

export const SERVER_PROGRESS_QUERY_KEY = ['progress', 'server'] as const;
export const GUEST_REVIEWS_QUERY_KEY = ['guest-reviews'] as const;
export const GUEST_DEFER_QUERY_KEY = ['guest-defer-overrides'] as const;
export const PENDING_REVIEWS_QUERY_KEY = ['pending-reviews'] as const;

export interface RecordReviewInput {
  readonly questionId: string;
  readonly rating: ReviewRating;
  readonly source?: ReviewSource;
  readonly id?: string;
  readonly reviewedAt?: string;
}

export interface RecordReviewResult {
  readonly reviewId: string;
  readonly cardState: CardStateDto;
  readonly queuedOffline: boolean;
}

export interface BuildQueueInput {
  readonly bookId?: string;
  readonly mode?: StudyMode;
  readonly sessionSize?: number;
  readonly now?: Date;
}

function createReviewUuid(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function createEmptyProgress(now: Date = new Date()): ProgressResponse {
  return {
    cardStates: [],
    bookProgress: [],
    dueCount: 0,
    masteredCount: 0,
    streakDays: 0,
    accuracy: 0,
    totalReviews: 0,
    dailyCounts: computeDailyCounts([], now),
  };
}

function readFsrsStateNumber(
  fsrsState: Record<string, unknown>,
  fallback: number,
): number {
  const raw = fsrsState.state;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

export interface ComputeGuestProgressInput {
  readonly questions: readonly Question[];
  readonly books: readonly BookSummary[];
  readonly guestReviews: readonly GuestReviewRecord[];
  readonly deferOverrides?: GuestDeferOverridesMap;
  readonly now?: Date;
}

export async function computeGuestProgressSummary(
  input: ComputeGuestProgressInput,
): Promise<{
  readonly progress: ProgressResponse;
  readonly lastRatingByQuestionId: ReadonlyMap<string, ReviewRating>;
}> {
  const now = input.now ?? new Date();
  const fsrs = await import('@changshi/shared/fsrs');
  const scheduler = await fsrs.getFsrsScheduler();

  const bookIdByQuestionId = new Map<string, string>();
  for (const question of input.questions) {
    bookIdByQuestionId.set(question.id, question.bookId);
  }

  const logsByQuestionId = new Map<string, GuestReviewRecord[]>();
  for (const review of input.guestReviews) {
    const list = logsByQuestionId.get(review.questionId);
    if (list) {
      list.push(review);
    } else {
      logsByQuestionId.set(review.questionId, [review]);
    }
  }

  const cardStates: CardStateDto[] = [];
  const statsCards: Array<{
    questionId: string;
    dueAt: Date;
    state: number;
    reps: number;
  }> = [];
  const lastRatingByQuestionId = new Map<string, ReviewRating>();

  for (const [questionId, logs] of logsByQuestionId.entries()) {
    const sorted = [...logs].sort((a, b) => {
      if (a.reviewedAt !== b.reviewedAt) {
        return a.reviewedAt < b.reviewedAt ? -1 : 1;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const latest = sorted[sorted.length - 1]!;
    lastRatingByQuestionId.set(questionId, latest.rating);

    const replayed = fsrs.replayFsrsLogs(sorted, scheduler, { cardId: questionId });
    if (!replayed) {
      continue;
    }

    let finalCard = replayed;
    const override = input.deferOverrides?.[questionId];
    if (override) {
      const deferredAtMs = new Date(override.deferredAt).getTime();
      const latestReviewMs = new Date(latest.reviewedAt).getTime();
      const overrideDue = new Date(override.dueAt);
      if (
        Number.isFinite(deferredAtMs) &&
        Number.isFinite(overrideDue.getTime()) &&
        deferredAtMs >= latestReviewMs &&
        overrideDue.getTime() > replayed.dueAt.getTime()
      ) {
        finalCard = {
          ...replayed,
          dueAt: overrideDue,
          deferredAt: override.deferredAt,
          deferredUntil: override.dueAt,
        };
      }
    }

    const serialized = fsrs.serializeFsrsCard(finalCard);
    cardStates.push({
      questionId,
      bookId: bookIdByQuestionId.get(questionId),
      fsrsState: { ...serialized },
      dueAt: finalCard.dueAt.toISOString(),
      updatedAt: latest.reviewedAt,
      mastered: fsrs.isCardMastered(finalCard),
      reps: finalCard.reps,
      lapses: finalCard.lapses,
    });
    statsCards.push({
      questionId,
      dueAt: finalCard.dueAt,
      state: finalCard.state,
      reps: finalCard.reps,
    });
  }

  const questionRefs = input.questions.map((q) => ({
    id: q.id,
    bookId: q.bookId,
  }));
  const bookIds = input.books.map((b) => b.id);

  const summary = computeProgressSummary({
    questions: questionRefs,
    cards: statsCards,
    reviews: input.guestReviews,
    now,
    bookIds,
  });

  const bookCountById = new Map<string, number>();
  for (const book of input.books) {
    bookCountById.set(book.id, book.questionCount);
  }
  const normalizedBookProgress: BookProgress[] = summary.bookProgress.map(
    (entry) => ({
      ...entry,
      totalCount: Math.max(
        entry.totalCount,
        bookCountById.get(entry.bookId) ?? 0,
      ),
    }),
  );

  return {
    progress: {
      cardStates,
      bookProgress: normalizedBookProgress,
      dueCount: summary.dueCount,
      masteredCount: summary.masteredCount,
      streakDays: summary.streakDays,
      accuracy: summary.accuracy,
      totalReviews: summary.totalReviews,
      dailyCounts: [...summary.dailyCounts],
    },
    lastRatingByQuestionId,
  };
}

export async function computeNextCardState(options: {
  readonly existingCardState?: CardStateDto;
  readonly questionId: string;
  readonly bookId?: string;
  readonly rating: ReviewRating;
  readonly reviewedAt: Date;
}): Promise<CardStateDto> {
  const fsrs = await import('@changshi/shared/fsrs');
  const scheduler = await fsrs.getFsrsScheduler();
  const baseCard = options.existingCardState
    ? fsrs.deserializeFsrsCard(options.existingCardState.fsrsState)
    : fsrs.createInitialFsrsCard(options.reviewedAt, options.questionId);
  const { card } = scheduler.review({
    card: baseCard,
    now: options.reviewedAt,
    grade: fsrs.toFsrsGrade(options.rating),
  });
  const serialized = fsrs.serializeFsrsCard(card);
  return {
    questionId: options.questionId,
    bookId: options.bookId ?? options.existingCardState?.bookId,
    fsrsState: { ...serialized },
    dueAt: card.dueAt.toISOString(),
    updatedAt: options.reviewedAt.toISOString(),
    mastered: fsrs.isCardMastered(card),
    reps: card.reps,
    lapses: card.lapses,
  };
}

export function applyOptimisticReviewToProgress(options: {
  readonly progress: ProgressResponse;
  readonly nextCardState: CardStateDto;
  readonly rating: ReviewRating;
  readonly reviewedAt: Date;
  readonly now?: Date;
}): ProgressResponse {
  const now = options.now ?? options.reviewedAt;
  const nowMs = now.getTime();
  const prevCard = options.progress.cardStates.find(
    (item) => item.questionId === options.nextCardState.questionId,
  );

  const nextCardStates = prevCard
    ? options.progress.cardStates.map((item) =>
        item.questionId === options.nextCardState.questionId
          ? options.nextCardState
          : item,
      )
    : [...options.progress.cardStates, options.nextCardState];

  const wasDue = prevCard
    ? prevCard.reps > 0 && new Date(prevCard.dueAt).getTime() <= nowMs
    : false;
  const isNowDue =
    options.nextCardState.reps > 0 &&
    new Date(options.nextCardState.dueAt).getTime() <= nowMs;
  const dueDelta = (isNowDue ? 1 : 0) - (wasDue ? 1 : 0);

  const wasMastered = Boolean(prevCard?.mastered);
  const isNowMastered = options.nextCardState.mastered;
  const masteredDelta = (isNowMastered ? 1 : 0) - (wasMastered ? 1 : 0);

  const wasLearned = Boolean(prevCard && prevCard.reps > 0);
  const learnedDelta = wasLearned ? 0 : 1;

  const targetBookId = options.nextCardState.bookId;
  const nextBookProgress = options.progress.bookProgress.map((bp) => {
    if (!targetBookId || bp.bookId !== targetBookId) {
      return bp;
    }
    return {
      ...bp,
      learnedCount: Math.max(0, bp.learnedCount + learnedDelta),
      masteredCount: Math.max(0, bp.masteredCount + masteredDelta),
      dueCount: Math.max(0, bp.dueCount + dueDelta),
    };
  });

  const dayKey = toDayKey(options.reviewedAt);
  let todayHadActivityBefore = false;
  const nextDailyCounts = options.progress.dailyCounts.map((day) => {
    if (day.dayKey !== dayKey) {
      return day;
    }
    todayHadActivityBefore = day.total > 0;
    return {
      ...day,
      total: day.total + 1,
      correct: day.correct + (options.rating === 3 ? 1 : 0),
    };
  });

  const prevCorrectEstimate = Math.round(
    options.progress.accuracy * options.progress.totalReviews,
  );
  const nextTotalReviews = options.progress.totalReviews + 1;
  const nextCorrect = prevCorrectEstimate + (options.rating === 3 ? 1 : 0);
  const nextAccuracy =
    nextTotalReviews > 0 ? Math.min(1, nextCorrect / nextTotalReviews) : 0;

  const nextStreakDays = todayHadActivityBefore
    ? options.progress.streakDays
    : Math.max(1, options.progress.streakDays + (options.progress.streakDays > 0 ? 1 : 0));

  return {
    cardStates: nextCardStates,
    bookProgress: nextBookProgress,
    dueCount: Math.max(0, options.progress.dueCount + dueDelta),
    masteredCount: Math.max(0, options.progress.masteredCount + masteredDelta),
    streakDays: nextStreakDays,
    accuracy: nextAccuracy,
    totalReviews: nextTotalReviews,
    dailyCounts: nextDailyCounts,
  };
}

export function useStudyProgress() {
  const queryClient = useQueryClient();
  const auth = useAuth();
  const { books } = useBooks();
  const { questions: cachedQuestions } = useAllCachedQuestions();
  const { preferences } = usePreferences();

  const isAuthenticated = auth.isAuthenticated;

  const serverProgressQuery = useQuery<ProgressResponse>({
    queryKey: SERVER_PROGRESS_QUERY_KEY,
    enabled: isAuthenticated,
    queryFn: () => fetchProgress(),
    staleTime: 15_000,
  });

  const guestReviewsQuery = useQuery<GuestReviewRecord[]>({
    queryKey: GUEST_REVIEWS_QUERY_KEY,
    networkMode: 'always',
    queryFn: async () => {
      const repo = await import('../db/repository');
      return repo.listGuestReviews();
    },
    staleTime: 5_000,
  });

  const guestDeferQuery = useQuery<GuestDeferOverridesMap>({
    queryKey: GUEST_DEFER_QUERY_KEY,
    enabled: !isAuthenticated,
    networkMode: 'always',
    queryFn: async () => {
      const repo = await import('../db/repository');
      return repo.getGuestDeferOverrides();
    },
    staleTime: 5_000,
  });

  const pendingReviewsQuery = useQuery<PendingReviewRecord[]>({
    queryKey: PENDING_REVIEWS_QUERY_KEY,
    enabled: isAuthenticated,
    networkMode: 'always',
    queryFn: async () => {
      const repo = await import('../db/repository');
      return repo.listPendingReviews();
    },
    staleTime: 5_000,
  });

  const guestReviews = guestReviewsQuery.data ?? [];
  const guestDeferOverrides = guestDeferQuery.data ?? {};
  const pendingReviews = pendingReviewsQuery.data ?? [];

  const guestDeferSignature = useMemo(
    () =>
      Object.entries(guestDeferOverrides)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(
          ([questionId, entry]) =>
            `${questionId}:${entry.deferredAt}:${entry.dueAt}`,
        )
        .join('|'),
    [guestDeferOverrides],
  );

  const guestComputedQuery = useQuery({
    queryKey: [
      'progress',
      'guest-computed',
      guestReviews.length,
      guestReviews[guestReviews.length - 1]?.id ?? '',
      cachedQuestions.length,
      books.length,
      guestDeferSignature,
    ],
    enabled: !isAuthenticated,
    networkMode: 'always',
    queryFn: () =>
      computeGuestProgressSummary({
        questions: cachedQuestions,
        books,
        guestReviews,
        deferOverrides: guestDeferOverrides,
      }),
    staleTime: 5_000,
  });

  const flushPending = useCallback(async (): Promise<FlushPendingReviewsResult> => {
    const result = await flushPendingReviews();
    await queryClient.invalidateQueries({ queryKey: PENDING_REVIEWS_QUERY_KEY });
    if (result.flushedCount > 0) {
      await queryClient.invalidateQueries({
        queryKey: SERVER_PROGRESS_QUERY_KEY,
      });
    }
    return result;
  }, [queryClient]);

  useEffect(() => {
    if (!isAuthenticated || typeof window === 'undefined') {
      return;
    }
    const handleOnline = () => {
      void flushPending();
    };
    window.addEventListener('online', handleOnline);
    if (pendingReviews.length > 0 && navigator.onLine !== false) {
      void flushPending();
    }
    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, [isAuthenticated, pendingReviews.length, flushPending]);

  const progress: ProgressResponse = useMemo(() => {
    if (isAuthenticated) {
      return serverProgressQuery.data ?? createEmptyProgress();
    }
    return guestComputedQuery.data?.progress ?? createEmptyProgress();
  }, [isAuthenticated, serverProgressQuery.data, guestComputedQuery.data]);

  const cardStatesByQuestionId = useMemo(() => {
    const map = new Map<string, CardStateDto>();
    for (const card of progress.cardStates) {
      map.set(card.questionId, card);
    }
    return map;
  }, [progress.cardStates]);

  const newDoneToday = useMemo(() => {
    const todayKey = toDayKey(new Date());
    if (!isAuthenticated) {
      const firstSeenByQuestion = new Map<string, string>();
      for (const review of guestReviews) {
        if (!firstSeenByQuestion.has(review.questionId)) {
          firstSeenByQuestion.set(review.questionId, review.reviewedAt);
        }
      }
      let count = 0;
      for (const reviewedAt of firstSeenByQuestion.values()) {
        if (toDayKey(reviewedAt) === todayKey) {
          count += 1;
        }
      }
      return count;
    }
    let count = 0;
    for (const card of progress.cardStates) {
      if (card.reps === 1 && toDayKey(card.updatedAt) === todayKey) {
        count += 1;
      }
    }
    return count;
  }, [isAuthenticated, guestReviews, progress.cardStates]);

  const buildQueue = useCallback(
    (options: BuildQueueInput = {}): StudyQueueResult => {
      const bookById = new Map<string, BookSummary>();
      for (const book of books) {
        bookById.set(book.id, book);
      }

      const queueQuestions: QueueQuestionItem[] = cachedQuestions.map((q) => {
        const book = bookById.get(q.bookId);
        return {
          id: q.id,
          bookId: q.bookId,
          type: q.type,
          access: book?.access,
          unlocked: book?.unlocked,
        };
      });

      const lastRatings = guestComputedQuery.data?.lastRatingByQuestionId;
      const cardsMap = new Map<string, QueueCardSnapshot>();
      for (const card of progress.cardStates) {
        cardsMap.set(card.questionId, {
          questionId: card.questionId,
          dueAt: card.dueAt,
          state: readFsrsStateNumber(card.fsrsState, card.mastered ? 2 : 1),
          reps: card.reps,
          lapses: card.lapses,
          lastRating: lastRatings?.get(card.questionId),
        });
      }

      return buildStudyQueue({
        questions: queueQuestions,
        cardsByQuestionId: cardsMap,
        now: options.now ?? new Date(),
        sessionSize: options.sessionSize,
        dailyNewLimit: preferences.dailyNewLimit,
        newDoneToday,
        bookId: options.bookId,
        mode: options.mode,
      });
    },
    [
      books,
      cachedQuestions,
      guestComputedQuery.data?.lastRatingByQuestionId,
      progress.cardStates,
      preferences.dailyNewLimit,
      newDoneToday,
    ],
  );

  const recordReview = useCallback(
    async (input: RecordReviewInput): Promise<RecordReviewResult> => {
      const reviewId = input.id ?? createReviewUuid();
      const reviewedAtIso = input.reviewedAt ?? new Date().toISOString();
      const reviewedAtDate = new Date(reviewedAtIso);
      const source: ReviewSource = input.source ?? 'solo';

      const question = cachedQuestions.find((q) => q.id === input.questionId);
      const existingCard = cardStatesByQuestionId.get(input.questionId);
      const nextCardState = await computeNextCardState({
        existingCardState: existingCard,
        questionId: input.questionId,
        bookId: question?.bookId,
        rating: input.rating,
        reviewedAt: reviewedAtDate,
      });

      if (!isAuthenticated) {
        const repo = await import('../db/repository');
        const record: GuestReviewRecord = {
          id: reviewId,
          questionId: input.questionId,
          rating: input.rating,
          source,
          reviewedAt: reviewedAtIso,
        };
        await repo.addGuestReview(record);
        await queryClient.invalidateQueries({
          queryKey: GUEST_REVIEWS_QUERY_KEY,
        });
        return {
          reviewId,
          cardState: nextCardState,
          queuedOffline: false,
        };
      }

      const currentServerProgress =
        queryClient.getQueryData<ProgressResponse>(SERVER_PROGRESS_QUERY_KEY) ??
        createEmptyProgress(reviewedAtDate);
      const optimisticProgress = applyOptimisticReviewToProgress({
        progress: currentServerProgress,
        nextCardState,
        rating: input.rating,
        reviewedAt: reviewedAtDate,
      });
      queryClient.setQueryData(SERVER_PROGRESS_QUERY_KEY, optimisticProgress);

      try {
        const response = await submitReview({
          id: reviewId,
          questionId: input.questionId,
          rating: input.rating,
          reviewedAt: reviewedAtIso,
          source,
        });
        queryClient.setQueryData<ProgressResponse>(
          SERVER_PROGRESS_QUERY_KEY,
          (prev) => {
            if (!prev) {
              return optimisticProgress;
            }
            const exists = prev.cardStates.some(
              (c) => c.questionId === response.cardState.questionId,
            );
            return {
              ...prev,
              cardStates: exists
                ? prev.cardStates.map((c) =>
                    c.questionId === response.cardState.questionId
                      ? response.cardState
                      : c,
                  )
                : [...prev.cardStates, response.cardState],
            };
          },
        );
        if (pendingReviews.length > 0) {
          void flushPending();
        }
        return {
          reviewId,
          cardState: response.cardState,
          queuedOffline: false,
        };
      } catch (error) {
        if (isPermanentReviewError(error)) {
          await queryClient.invalidateQueries({
            queryKey: SERVER_PROGRESS_QUERY_KEY,
          });
          throw error;
        }
        const repo = await import('../db/repository');
        await repo.enqueuePendingReview({
          id: reviewId,
          questionId: input.questionId,
          rating: input.rating,
          source,
          reviewedAt: reviewedAtIso,
          lastError: error instanceof Error ? error.message : '网络同步失败',
        });
        await queryClient.invalidateQueries({
          queryKey: PENDING_REVIEWS_QUERY_KEY,
        });
        return {
          reviewId,
          cardState: nextCardState,
          queuedOffline: true,
        };
      }
    },
    [
      cachedQuestions,
      cardStatesByQuestionId,
      flushPending,
      isAuthenticated,
      pendingReviews.length,
      queryClient,
    ],
  );

  const deferBacklog = useCallback(async (): Promise<DeferProgressResponse> => {
    if (isAuthenticated) {
      const result = await deferProgress();
      await queryClient.invalidateQueries({
        queryKey: SERVER_PROGRESS_QUERY_KEY,
      });
      return result;
    }

    const now = new Date();
    const candidates = progress.cardStates
      .filter((card) => card.reps > 0)
      .map((card) => ({
        questionId: card.questionId,
        dueAt: card.dueAt,
      }));
    const plan = planBacklogDefer(candidates, now);
    if (!plan.applied || plan.updates.length === 0) {
      return {
        deferredCount: 0,
        remainingDueCount: plan.keptDueQuestionIds.length,
        totalDueBefore: plan.totalDueBefore,
        applied: false,
      };
    }

    const repo = await import('../db/repository');
    const existingOverrides = await repo.getGuestDeferOverrides();
    const nextOverrides: GuestDeferOverridesMap = { ...existingOverrides };
    const nowIso = now.toISOString();
    for (const update of plan.updates) {
      nextOverrides[update.questionId] = {
        dueAt: update.newDueAt.toISOString(),
        deferredAt: nowIso,
      };
    }
    await repo.saveGuestDeferOverrides(nextOverrides);
    queryClient.setQueryData(GUEST_DEFER_QUERY_KEY, nextOverrides);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: GUEST_DEFER_QUERY_KEY }),
      queryClient.invalidateQueries({
        queryKey: ['progress', 'guest-computed'],
      }),
    ]);

    return {
      deferredCount: plan.updates.length,
      remainingDueCount: plan.keptDueQuestionIds.length,
      totalDueBefore: plan.totalDueBefore,
      applied: true,
    };
  }, [isAuthenticated, progress.cardStates, queryClient]);

  const clearGuestProgress = useCallback(async () => {
    const repo = await import('../db/repository');
    await repo.clearGuestData();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: GUEST_REVIEWS_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: GUEST_DEFER_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: ['progress', 'guest-computed'] }),
    ]);
  }, [queryClient]);

  const refreshProgress = useCallback(async () => {
    if (isAuthenticated) {
      await queryClient.invalidateQueries({
        queryKey: SERVER_PROGRESS_QUERY_KEY,
      });
      return;
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: GUEST_REVIEWS_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: GUEST_DEFER_QUERY_KEY }),
    ]);
  }, [isAuthenticated, queryClient]);

  return {
    mode: isAuthenticated ? ('authenticated' as const) : ('guest' as const),
    isLoading: isAuthenticated
      ? serverProgressQuery.isLoading
      : guestReviewsQuery.isLoading || guestComputedQuery.isLoading,
    progress,
    cardStatesByQuestionId,
    shouldOfferDefer: progress.dueCount > BACKLOG_DEFER_THRESHOLD,
    guestReviewCount: guestReviews.length,
    pendingReviewCount: pendingReviews.length,
    newDoneToday,
    buildQueue,
    recordReview,
    deferBacklog,
    clearGuestProgress,
    flushPending,
    refreshProgress,
  };
}
