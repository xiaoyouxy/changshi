import type {
  BookProgress,
  DailyCount,
  ReviewRating,
} from './schemas.js';

export const DEFAULT_TIME_ZONE = 'Asia/Shanghai';
export const DEFAULT_ROLLING_DAYS = 7;

const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const REVIEW_STATE_CODE = 2;

export interface StatsReviewEntry {
  readonly rating: ReviewRating;
  readonly reviewedAt: Date | string;
}

export interface StatsQuestionRef {
  readonly id: string;
  readonly bookId: string;
}

export interface StatsCardRef {
  readonly questionId: string;
  readonly dueAt: Date | string;
  readonly state: number;
  readonly reps: number;
}

export interface ComputeProgressSummaryInput {
  readonly questions: readonly StatsQuestionRef[];
  readonly cards: readonly StatsCardRef[];
  readonly reviews: readonly StatsReviewEntry[];
  readonly now: Date;
  readonly bookIds?: readonly string[];
  readonly days?: number;
  readonly timeZone?: string;
}

export interface ProgressSummary {
  readonly bookProgress: readonly BookProgress[];
  readonly dueCount: number;
  readonly masteredCount: number;
  readonly streakDays: number;
  readonly accuracy: number;
  readonly totalReviews: number;
  readonly dailyCounts: readonly DailyCount[];
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function toTimestamp(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

export function toDayKey(
  date: Date | string,
  timeZone: string = DEFAULT_TIME_ZONE,
): string {
  const ms = toTimestamp(date);
  if (timeZone === 'Asia/Shanghai') {
    const shifted = new Date(ms + SHANGHAI_OFFSET_MS);
    return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
  }
  if (timeZone === 'UTC') {
    const utc = new Date(ms);
    return `${utc.getUTCFullYear()}-${pad2(utc.getUTCMonth() + 1)}-${pad2(utc.getUTCDate())}`;
  }

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(new Date(ms));
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

export function shiftDayKey(dayKey: string, deltaDays: number): string {
  const [yearRaw, monthRaw, dayRaw] = dayKey.split('-');
  const shifted = new Date(
    Date.UTC(Number(yearRaw), Number(monthRaw) - 1, Number(dayRaw) + deltaDays),
  );
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

export function computeDailyCounts(
  reviews: readonly StatsReviewEntry[],
  now: Date,
  options?: { readonly days?: number; readonly timeZone?: string },
): DailyCount[] {
  const days = Math.max(1, options?.days ?? DEFAULT_ROLLING_DAYS);
  const timeZone = options?.timeZone ?? DEFAULT_TIME_ZONE;
  const todayKey = toDayKey(now, timeZone);

  const buckets = new Map<string, { total: number; correct: number }>();
  const orderedKeys: string[] = [];

  for (let offset = -(days - 1); offset <= 0; offset += 1) {
    const key = shiftDayKey(todayKey, offset);
    orderedKeys.push(key);
    buckets.set(key, { total: 0, correct: 0 });
  }

  for (const review of reviews) {
    const key = toDayKey(review.reviewedAt, timeZone);
    const bucket = buckets.get(key);
    if (!bucket) {
      continue;
    }
    bucket.total += 1;
    if (review.rating === 3) {
      bucket.correct += 1;
    }
  }

  return orderedKeys.map((dayKey) => {
    const bucket = buckets.get(dayKey)!;
    return {
      dayKey,
      total: bucket.total,
      correct: bucket.correct,
    };
  });
}

export function computeStreakDays(
  reviews: readonly StatsReviewEntry[],
  now: Date,
  options?: { readonly timeZone?: string },
): number {
  if (reviews.length === 0) {
    return 0;
  }

  const timeZone = options?.timeZone ?? DEFAULT_TIME_ZONE;
  const activeDays = new Set<string>();
  for (const review of reviews) {
    activeDays.add(toDayKey(review.reviewedAt, timeZone));
  }

  let cursor = toDayKey(now, timeZone);
  if (!activeDays.has(cursor)) {
    cursor = shiftDayKey(cursor, -1);
  }

  let streak = 0;
  while (activeDays.has(cursor)) {
    streak += 1;
    cursor = shiftDayKey(cursor, -1);
  }
  return streak;
}

export function computeAccuracy(reviews: readonly StatsReviewEntry[]): number {
  if (reviews.length === 0) {
    return 0;
  }
  let correct = 0;
  for (const review of reviews) {
    if (review.rating === 3) {
      correct += 1;
    }
  }
  return correct / reviews.length;
}

export function computeBookProgress(
  questions: readonly StatsQuestionRef[],
  cards: readonly StatsCardRef[],
  now: Date,
  bookIds?: readonly string[],
): BookProgress[] {
  const nowMs = now.getTime();
  const cardByQuestionId = new Map<string, StatsCardRef>();
  for (const card of cards) {
    cardByQuestionId.set(card.questionId, card);
  }

  const order: string[] = [];
  const statsByBook = new Map<
    string,
    {
      totalCount: number;
      learnedCount: number;
      masteredCount: number;
      dueCount: number;
    }
  >();

  const ensureBook = (bookId: string) => {
    let entry = statsByBook.get(bookId);
    if (!entry) {
      entry = {
        totalCount: 0,
        learnedCount: 0,
        masteredCount: 0,
        dueCount: 0,
      };
      statsByBook.set(bookId, entry);
      order.push(bookId);
    }
    return entry;
  };

  if (bookIds) {
    for (const bookId of bookIds) {
      ensureBook(bookId);
    }
  }

  for (const question of questions) {
    const entry = ensureBook(question.bookId);
    entry.totalCount += 1;

    const card = cardByQuestionId.get(question.id);
    if (!card || card.reps <= 0) {
      continue;
    }
    entry.learnedCount += 1;
    if (card.state === REVIEW_STATE_CODE) {
      entry.masteredCount += 1;
    }
    if (toTimestamp(card.dueAt) <= nowMs) {
      entry.dueCount += 1;
    }
  }

  return order.map((bookId) => {
    const entry = statsByBook.get(bookId)!;
    return {
      bookId,
      ...entry,
    };
  });
}

export function computeProgressSummary(
  input: ComputeProgressSummaryInput,
): ProgressSummary {
  const bookProgress = computeBookProgress(
    input.questions,
    input.cards,
    input.now,
    input.bookIds,
  );

  let dueCount = 0;
  let masteredCount = 0;
  for (const bp of bookProgress) {
    dueCount += bp.dueCount;
    masteredCount += bp.masteredCount;
  }

  return {
    bookProgress,
    dueCount,
    masteredCount,
    streakDays: computeStreakDays(input.reviews, input.now, {
      timeZone: input.timeZone,
    }),
    accuracy: computeAccuracy(input.reviews),
    totalReviews: input.reviews.length,
    dailyCounts: computeDailyCounts(input.reviews, input.now, {
      days: input.days,
      timeZone: input.timeZone,
    }),
  };
}
