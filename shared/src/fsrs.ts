import {
  DefaultScheduler,
  Rating,
  State,
  type DefaultSchedulerCard,
  type Grade,
} from 'ts-fsrs';
import type { ReviewRating } from './schemas.js';

export const FSRS_DESIRED_RETENTION = 0.9;

export const FSRS_DEFAULT_OPTIONS = {
  desiredRetention: FSRS_DESIRED_RETENTION,
} as const;

export const TWO_GRADE_RATING_MAP = {
  1: Rating.Again,
  3: Rating.Good,
} as const satisfies Record<ReviewRating, Grade>;

export type FsrsScheduler = Awaited<ReturnType<typeof createFsrsScheduler>>;
export type FsrsCard = DefaultSchedulerCard & {
  deferredAt?: string | null;
  deferredUntil?: string | null;
};

export interface SerializedFsrsCard {
  stability: number;
  stabilityFast: number;
  difficulty: number;
  state: FsrsCard['state'];
  scheduleStatus: FsrsCard['scheduleStatus'];
  dueAt: string;
  lastReviewAt: string | null;
  cardId: string | number;
  reps: number;
  lapses: number;
  scheduledDays: number;
  learningStep: number;
  deferredAt?: string | null;
  deferredUntil?: string | null;
}

export interface FsrsReplayLog {
  readonly id: string;
  readonly rating: ReviewRating;
  readonly reviewedAt: string | Date;
}

export interface ReplayFsrsLogsOptions {
  readonly cardId?: string;
  readonly initialCard?: FsrsCard;
}

export function toFsrsGrade(rating: ReviewRating): Grade {
  return TWO_GRADE_RATING_MAP[rating];
}

export function createFsrsScheduler() {
  return DefaultScheduler(FSRS_DEFAULT_OPTIONS);
}

let cachedSchedulerPromise: Promise<FsrsScheduler> | null = null;

export function getFsrsScheduler(): Promise<FsrsScheduler> {
  if (!cachedSchedulerPromise) {
    cachedSchedulerPromise = createFsrsScheduler().catch((error: unknown) => {
      cachedSchedulerPromise = null;
      throw error;
    });
  }
  return cachedSchedulerPromise;
}

export function createInitialFsrsCard(
  now: Date = new Date(),
  cardId = 'default',
): FsrsCard {
  return {
    stability: 0,
    stabilityFast: 0,
    difficulty: 0,
    state: State.New,
    scheduleStatus: 'new',
    dueAt: new Date(now.getTime()),
    lastReviewAt: null,
    cardId,
    reps: 0,
    lapses: 0,
    scheduledDays: 0,
    learningStep: 0,
  };
}

function reviveDate(value: unknown, fieldName: string): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error(`Invalid Date for FSRS field "${fieldName}"`);
    }
    return new Date(value.getTime());
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid timestamp for FSRS field "${fieldName}"`);
    }
    return parsed;
  }
  throw new Error(`Missing Date value for FSRS field "${fieldName}"`);
}

function reviveNullableDate(value: unknown, fieldName: string): Date | null {
  if (value === null || value === undefined) {
    return null;
  }
  return reviveDate(value, fieldName);
}

function readFiniteNumber(
  record: Record<string, unknown>,
  key: string,
  fallback?: number,
): number {
  const value = record[key];
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (fallback !== undefined) {
    return fallback;
  }
  throw new Error(`Invalid numeric value for FSRS field "${key}"`);
}

function parseFsrsState(value: unknown): FsrsCard['state'] {
  if (value === undefined || value === null) {
    return State.New;
  }
  if (
    value === State.New ||
    value === State.Learning ||
    value === State.Review ||
    value === State.Relearning
  ) {
    return value;
  }
  throw new Error(`Invalid FSRS state value "${String(value)}"`);
}

function parseScheduleStatus(
  rawStatus: unknown,
  state: FsrsCard['state'],
): FsrsCard['scheduleStatus'] {
  if (
    rawStatus === 'new' ||
    rawStatus === 'learning' ||
    rawStatus === 'review'
  ) {
    return rawStatus;
  }
  if (state === State.Review) {
    return 'review';
  }
  if (state === State.New) {
    return 'new';
  }
  return 'learning';
}

export function serializeFsrsCard(card: FsrsCard): SerializedFsrsCard {
  const serialized: SerializedFsrsCard = {
    stability: card.stability,
    stabilityFast: card.stabilityFast,
    difficulty: card.difficulty,
    state: card.state,
    scheduleStatus: card.scheduleStatus,
    dueAt: card.dueAt.toISOString(),
    lastReviewAt: card.lastReviewAt ? card.lastReviewAt.toISOString() : null,
    cardId: card.cardId,
    reps: card.reps,
    lapses: card.lapses,
    scheduledDays: card.scheduledDays,
    learningStep: card.learningStep,
  };
  if (card.deferredAt !== undefined) {
    serialized.deferredAt = card.deferredAt;
  }
  if (card.deferredUntil !== undefined) {
    serialized.deferredUntil = card.deferredUntil;
  }
  return serialized;
}

export function deserializeFsrsCard(
  raw: SerializedFsrsCard | Record<string, unknown>,
): FsrsCard {
  const record = raw as Record<string, unknown>;
  const dueAt = reviveDate(record.dueAt ?? record.due, 'dueAt');
  const lastReviewAt = reviveNullableDate(
    record.lastReviewAt ?? record.lastReview ?? record.last_review,
    'lastReviewAt',
  );
  const state = parseFsrsState(record.state);
  const cardId =
    (typeof record.cardId === 'string' && record.cardId.length > 0) ||
    (typeof record.cardId === 'number' && Number.isFinite(record.cardId))
      ? record.cardId
      : 'default';

  const card: FsrsCard = {
    stability: readFiniteNumber(record, 'stability', 0),
    stabilityFast: readFiniteNumber(record, 'stabilityFast', 0),
    difficulty: readFiniteNumber(record, 'difficulty', 0),
    state,
    scheduleStatus: parseScheduleStatus(record.scheduleStatus, state),
    dueAt,
    lastReviewAt,
    cardId,
    reps: readFiniteNumber(record, 'reps', 0),
    lapses: readFiniteNumber(record, 'lapses', 0),
    scheduledDays: readFiniteNumber(record, 'scheduledDays', 0),
    learningStep: readFiniteNumber(record, 'learningStep', 0),
  };
  if ('deferredAt' in record && record.deferredAt !== undefined) {
    const parsedDeferredAt = reviveNullableDate(record.deferredAt, 'deferredAt');
    card.deferredAt = parsedDeferredAt ? parsedDeferredAt.toISOString() : null;
  }
  if ('deferredUntil' in record && record.deferredUntil !== undefined) {
    const parsedDeferredUntil = reviveNullableDate(
      record.deferredUntil,
      'deferredUntil',
    );
    card.deferredUntil = parsedDeferredUntil
      ? parsedDeferredUntil.toISOString()
      : null;
  }
  return card;
}

export function isCardMastered(
  card: Pick<FsrsCard, 'state' | 'reps'>,
): boolean {
  return card.state === State.Review && card.reps > 0;
}

export function isCardDue(
  card: Pick<FsrsCard, 'dueAt'>,
  now: Date = new Date(),
): boolean {
  return card.dueAt.getTime() <= now.getTime();
}

export function replayFsrsLogs(
  logs: readonly FsrsReplayLog[],
  scheduler: FsrsScheduler,
  options?: ReplayFsrsLogsOptions,
): FsrsCard | null {
  if (logs.length === 0) {
    return options?.initialCard ? { ...options.initialCard } : null;
  }

  const seenIds = new Set<string>();
  const uniqueLogs: FsrsReplayLog[] = [];
  for (const log of logs) {
    if (seenIds.has(log.id)) {
      continue;
    }
    seenIds.add(log.id);
    uniqueLogs.push(log);
  }

  const normalized = uniqueLogs.map((log) => {
    const reviewedAtDate = reviveDate(log.reviewedAt, 'reviewedAt');
    return {
      id: log.id,
      rating: log.rating,
      reviewedAtDate,
      reviewedAtMs: reviewedAtDate.getTime(),
    };
  });

  normalized.sort((a, b) => {
    if (a.reviewedAtMs !== b.reviewedAtMs) {
      return a.reviewedAtMs - b.reviewedAtMs;
    }
    if (a.id < b.id) {
      return -1;
    }
    if (a.id > b.id) {
      return 1;
    }
    return 0;
  });

  const first = normalized[0]!;
  let card: FsrsCard = options?.initialCard
    ? {
        ...options.initialCard,
        dueAt: new Date(options.initialCard.dueAt.getTime()),
        lastReviewAt: options.initialCard.lastReviewAt
          ? new Date(options.initialCard.lastReviewAt.getTime())
          : null,
      }
    : createInitialFsrsCard(
        first.reviewedAtDate,
        options?.cardId ?? 'default',
      );

  for (const entry of normalized) {
    const result = scheduler.review({
      card,
      now: entry.reviewedAtDate,
      grade: toFsrsGrade(entry.rating),
    });
    card = result.card;
  }

  return card;
}
