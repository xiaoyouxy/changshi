import type { BookAccess, Question, ReviewRating } from './schemas.js';

export const DEFAULT_SESSION_SIZE = 10;
export const DEFAULT_DAILY_NEW_LIMIT = 20;
export const PAID_TRIAL_LIMIT = 10;
export const BACKLOG_DEFER_THRESHOLD = 30;
export const BACKLOG_KEEP_TODAY_COUNT = 20;
export const BACKLOG_DEFER_DAILY_CAP = 10;

const MS_PER_DAY = 86_400_000;
const REVIEW_STATE_CODE = 2;

export type StudyMode = 'quiz' | 'mistakes' | 'skim' | 'recall';

export interface QueueQuestionItem {
  readonly id: string;
  readonly bookId: string;
  readonly type: Question['type'];
  readonly access?: BookAccess;
  readonly unlocked?: boolean;
}

export interface QueueCardSnapshot {
  readonly questionId: string;
  readonly dueAt: Date | string;
  readonly state: number;
  readonly reps: number;
  readonly lapses: number;
  readonly lastRating?: ReviewRating;
}

export interface BuildStudyQueueOptions {
  readonly questions: readonly QueueQuestionItem[];
  readonly cardsByQuestionId:
    | ReadonlyMap<string, QueueCardSnapshot>
    | Readonly<Record<string, QueueCardSnapshot>>;
  readonly now: Date;
  readonly sessionSize?: number;
  readonly dailyNewLimit?: number;
  readonly newDoneToday?: number;
  readonly bookId?: string;
  readonly mode?: StudyMode;
  readonly trialLimit?: number;
}

export interface StudyQueueResult {
  readonly questionIds: readonly string[];
  readonly dueCount: number;
  readonly newCount: number;
  readonly fallbackCount: number;
  readonly totalDueBacklog: number;
  readonly shouldOfferDefer: boolean;
}

export interface DeferCandidateCard {
  readonly questionId: string;
  readonly dueAt: Date | string;
}

export interface DeferredCardUpdate {
  readonly questionId: string;
  readonly previousDueAt: Date;
  readonly newDueAt: Date;
  readonly dayOffset: number;
}

export interface BacklogDeferPlan {
  readonly applied: boolean;
  readonly totalDueBefore: number;
  readonly keptDueQuestionIds: readonly string[];
  readonly updates: readonly DeferredCardUpdate[];
}

export interface PlanBacklogDeferOptions {
  readonly threshold?: number;
  readonly keepCount?: number;
  readonly dailyCap?: number;
}

function getCard(
  cards:
    | ReadonlyMap<string, QueueCardSnapshot>
    | Readonly<Record<string, QueueCardSnapshot>>,
  questionId: string,
): QueueCardSnapshot | undefined {
  if (cards instanceof Map) {
    return cards.get(questionId);
  }
  return (cards as Readonly<Record<string, QueueCardSnapshot>>)[questionId];
}

function toTimestamp(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

function compareByDueAsc(
  a: { readonly id: string; readonly dueAtMs: number },
  b: { readonly id: string; readonly dueAtMs: number },
): number {
  if (a.dueAtMs !== b.dueAtMs) {
    return a.dueAtMs - b.dueAtMs;
  }
  if (a.id < b.id) {
    return -1;
  }
  if (a.id > b.id) {
    return 1;
  }
  return 0;
}

function filterEligibleQuestions(
  questions: readonly QueueQuestionItem[],
  bookId: string | undefined,
  trialLimit: number,
): QueueQuestionItem[] {
  const lockedPaidCountByBook = new Map<string, number>();
  const eligible: QueueQuestionItem[] = [];

  for (const question of questions) {
    if (bookId !== undefined && question.bookId !== bookId) {
      continue;
    }

    const isLockedPaid =
      question.access === 'paid' && question.unlocked === false;

    if (isLockedPaid) {
      if (bookId === undefined) {
        continue;
      }
      const count = lockedPaidCountByBook.get(question.bookId) ?? 0;
      if (count >= trialLimit) {
        continue;
      }
      lockedPaidCountByBook.set(question.bookId, count + 1);
    }

    eligible.push(question);
  }

  return eligible;
}

export function buildStudyQueue(
  options: BuildStudyQueueOptions,
): StudyQueueResult {
  const {
    questions,
    cardsByQuestionId,
    now,
    bookId,
    mode = 'quiz',
    dailyNewLimit = DEFAULT_DAILY_NEW_LIMIT,
    newDoneToday = 0,
    trialLimit = PAID_TRIAL_LIMIT,
  } = options;

  const nowMs = now.getTime();
  const eligible = filterEligibleQuestions(questions, bookId, trialLimit);

  if (mode === 'skim') {
    const limit =
      options.sessionSize !== undefined
        ? Math.max(0, options.sessionSize)
        : eligible.length;
    let totalDueBacklog = 0;
    for (const q of eligible) {
      const card = getCard(cardsByQuestionId, q.id);
      if (card && card.reps > 0 && toTimestamp(card.dueAt) <= nowMs) {
        totalDueBacklog += 1;
      }
    }
    return {
      questionIds: eligible.slice(0, limit).map((q) => q.id),
      dueCount: 0,
      newCount: 0,
      fallbackCount: 0,
      totalDueBacklog,
      shouldOfferDefer: totalDueBacklog > BACKLOG_DEFER_THRESHOLD,
    };
  }

  const sessionSize = Math.max(0, options.sessionSize ?? DEFAULT_SESSION_SIZE);

  if (mode === 'mistakes') {
    const mistakes: Array<{
      readonly id: string;
      readonly dueAtMs: number;
      readonly urgent: number;
    }> = [];
    let totalDueBacklog = 0;

    for (const q of eligible) {
      const card = getCard(cardsByQuestionId, q.id);
      if (!card || card.reps === 0) {
        continue;
      }
      const dueAtMs = toTimestamp(card.dueAt);
      if (dueAtMs <= nowMs) {
        totalDueBacklog += 1;
      }
      const isWeak =
        card.lastRating === 1 ||
        card.state !== REVIEW_STATE_CODE ||
        card.lapses > 0;
      if (isWeak) {
        const urgent =
          card.lastRating === 1 || card.state !== REVIEW_STATE_CODE ? 0 : 1;
        mistakes.push({ id: q.id, dueAtMs, urgent });
      }
    }

    mistakes.sort((a, b) => {
      if (a.urgent !== b.urgent) {
        return a.urgent - b.urgent;
      }
      return compareByDueAsc(a, b);
    });

    const selected = mistakes.slice(0, sessionSize);
    const dueCount = selected.filter((item) => item.dueAtMs <= nowMs).length;

    return {
      questionIds: selected.map((item) => item.id),
      dueCount,
      newCount: 0,
      fallbackCount: selected.length - dueCount,
      totalDueBacklog,
      shouldOfferDefer: totalDueBacklog > BACKLOG_DEFER_THRESHOLD,
    };
  }

  const scoped =
    mode === 'recall'
      ? (() => {
          const recallFirst = eligible.filter(
            (q) => q.type === 'recall' || q.type === 'multi',
          );
          return recallFirst.length > 0 ? recallFirst : eligible;
        })()
      : eligible;

  const due: Array<{ readonly id: string; readonly dueAtMs: number }> = [];
  const unseen: string[] = [];
  const future: Array<{ readonly id: string; readonly dueAtMs: number }> = [];

  for (const q of scoped) {
    const card = getCard(cardsByQuestionId, q.id);
    if (!card || card.reps === 0) {
      unseen.push(q.id);
      continue;
    }
    const dueAtMs = toTimestamp(card.dueAt);
    if (dueAtMs <= nowMs) {
      due.push({ id: q.id, dueAtMs });
    } else {
      future.push({ id: q.id, dueAtMs });
    }
  }

  due.sort(compareByDueAsc);
  future.sort(compareByDueAsc);

  const totalDueBacklog = due.length;
  const remainingNewBudget = Math.max(0, dailyNewLimit - newDoneToday);
  const selectedIds: string[] = [];

  const dueTake = Math.min(due.length, sessionSize);
  for (let i = 0; i < dueTake; i += 1) {
    selectedIds.push(due[i]!.id);
  }

  const slotsAfterDue = sessionSize - selectedIds.length;
  const newTake = Math.min(unseen.length, remainingNewBudget, slotsAfterDue);
  for (let i = 0; i < newTake; i += 1) {
    selectedIds.push(unseen[i]!);
  }

  const slotsAfterNew = sessionSize - selectedIds.length;
  const fallbackTake = Math.min(future.length, slotsAfterNew);
  for (let i = 0; i < fallbackTake; i += 1) {
    selectedIds.push(future[i]!.id);
  }

  return {
    questionIds: selectedIds,
    dueCount: dueTake,
    newCount: newTake,
    fallbackCount: fallbackTake,
    totalDueBacklog,
    shouldOfferDefer: totalDueBacklog > BACKLOG_DEFER_THRESHOLD,
  };
}

export function planBacklogDefer(
  cards: readonly DeferCandidateCard[],
  now: Date,
  options?: PlanBacklogDeferOptions,
): BacklogDeferPlan {
  const threshold = options?.threshold ?? BACKLOG_DEFER_THRESHOLD;
  const keepCount = options?.keepCount ?? BACKLOG_KEEP_TODAY_COUNT;
  const dailyCap = Math.max(1, options?.dailyCap ?? BACKLOG_DEFER_DAILY_CAP);
  const nowMs = now.getTime();

  const dueCards = cards
    .map((card) => {
      const dueDate =
        card.dueAt instanceof Date
          ? new Date(card.dueAt.getTime())
          : new Date(card.dueAt);
      return {
        id: card.questionId,
        dueDate,
        dueAtMs: dueDate.getTime(),
      };
    })
    .filter((card) => card.dueAtMs <= nowMs)
    .sort(compareByDueAsc);

  if (dueCards.length <= threshold) {
    return {
      applied: false,
      totalDueBefore: dueCards.length,
      keptDueQuestionIds: dueCards.map((card) => card.id),
      updates: [],
    };
  }

  const kept = dueCards.slice(0, keepCount);
  const toDefer = dueCards.slice(keepCount);
  const spreadDays = Math.max(1, Math.ceil(toDefer.length / dailyCap));

  const updates: DeferredCardUpdate[] = toDefer.map((card, index) => {
    const dayOffset = Math.floor((index * spreadDays) / toDefer.length) + 1;
    const newDueAt = new Date(nowMs + dayOffset * MS_PER_DAY);
    return {
      questionId: card.id,
      previousDueAt: card.dueDate,
      newDueAt,
      dayOffset,
    };
  });

  return {
    applied: true,
    totalDueBefore: dueCards.length,
    keptDueQuestionIds: kept.map((card) => card.id),
    updates,
  };
}
