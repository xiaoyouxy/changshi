import {
  deserializeFsrsCard,
  type FsrsCard,
  getFsrsScheduler,
  isCardMastered,
  replayFsrsLogs,
  serializeFsrsCard,
} from '@changshi/shared/fsrs';
import { PAID_TRIAL_LIMIT } from '@changshi/shared/queue';
import type { CardStateDto, ProgressResponse } from '@changshi/shared/schemas';
import { computeProgressSummary, type StatsCardRef } from '@changshi/shared/stats';
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import { book, cardState, question, reviewLog } from '../db/schema.js';
import type { Database } from '../middleware/session.js';

export type DbTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type DbExecutor = Database | DbTransaction;

export type QuestionAccessCheck =
  | { readonly allowed: true; readonly bookId: string }
  | { readonly allowed: false; readonly reason: 'NOT_FOUND' | 'FORBIDDEN' };

export function toCardStateDto(params: {
  readonly questionId: string;
  readonly bookId?: string;
  readonly card: FsrsCard;
  readonly updatedAt: Date;
}): CardStateDto {
  const serialized = serializeFsrsCard(params.card);
  const fsrsState: Record<string, unknown> = { ...serialized };
  return {
    questionId: params.questionId,
    ...(params.bookId !== undefined ? { bookId: params.bookId } : {}),
    fsrsState,
    dueAt: serialized.dueAt,
    updatedAt: params.updatedAt.toISOString(),
    mastered: isCardMastered(params.card),
    reps: params.card.reps,
    lapses: params.card.lapses,
  };
}

export function cardFromStateRow(row: {
  readonly fsrsState: Record<string, unknown>;
  readonly dueAt: Date;
}): FsrsCard {
  const deserialized = deserializeFsrsCard(row.fsrsState);
  return {
    ...deserialized,
    dueAt: new Date(row.dueAt.getTime()),
  };
}

export async function acquireQuestionLocks(
  tx: DbTransaction,
  userId: string,
  questionIds: readonly string[],
): Promise<void> {
  const sortedIds = [...new Set(questionIds)].sort();
  if (sortedIds.length === 0) {
    return;
  }
  if (sortedIds.length === 1) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${userId}), hashtext(${sortedIds[0]!}))`,
    );
    return;
  }
  const idParams = sql.join(
    sortedIds.map((id) => sql`${id}`),
    sql`, `,
  );
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${userId}), hashtext(s.qid))
        from (
          select u.qid
          from unnest(array[${idParams}]::text[]) as u(qid)
          order by u.qid asc
        ) as s`,
  );
}

export async function checkQuestionAccess(
  executor: DbExecutor,
  questionId: string,
  entitled: boolean,
): Promise<QuestionAccessCheck> {
  const rows = await executor
    .select({
      bookId: question.bookId,
      access: book.access,
    })
    .from(question)
    .innerJoin(book, eq(question.bookId, book.id))
    .where(eq(question.id, questionId))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return { allowed: false, reason: 'NOT_FOUND' };
  }

  if (row.access === 'free' || entitled) {
    return { allowed: true, bookId: row.bookId };
  }

  const trialRows = await executor
    .select({ id: question.id })
    .from(question)
    .where(eq(question.bookId, row.bookId))
    .orderBy(asc(question.id))
    .limit(PAID_TRIAL_LIMIT);

  if (trialRows.some((item) => item.id === questionId)) {
    return { allowed: true, bookId: row.bookId };
  }

  return { allowed: false, reason: 'FORBIDDEN' };
}

export async function filterAccessibleQuestionIds(
  executor: DbExecutor,
  questionIds: readonly string[],
  entitled: boolean,
): Promise<Map<string, string>> {
  const uniqueIds = [...new Set(questionIds)];
  const accessible = new Map<string, string>();
  if (uniqueIds.length === 0) {
    return accessible;
  }

  const rows = await executor
    .select({
      id: question.id,
      bookId: question.bookId,
      access: book.access,
    })
    .from(question)
    .innerJoin(book, eq(question.bookId, book.id))
    .where(inArray(question.id, uniqueIds));

  const lockedPaidCandidates = new Map<string, string>();
  const lockedPaidBookIds = new Set<string>();

  for (const row of rows) {
    if (row.access === 'free' || entitled) {
      accessible.set(row.id, row.bookId);
    } else {
      lockedPaidCandidates.set(row.id, row.bookId);
      lockedPaidBookIds.add(row.bookId);
    }
  }

  if (lockedPaidBookIds.size === 0) {
    return accessible;
  }

  const ranked = executor
    .select({
      id: question.id,
      bookId: question.bookId,
      rn: sql<number>`row_number() over (partition by ${question.bookId} order by ${question.id} asc)::int`.as(
        'rn',
      ),
    })
    .from(question)
    .where(inArray(question.bookId, [...lockedPaidBookIds]))
    .as('ranked_trial_questions');

  const allowedTrialRows = await executor
    .select({
      id: ranked.id,
      bookId: ranked.bookId,
    })
    .from(ranked)
    .where(lte(ranked.rn, PAID_TRIAL_LIMIT));

  for (const row of allowedTrialRows) {
    if (lockedPaidCandidates.has(row.id)) {
      accessible.set(row.id, row.bookId);
    }
  }

  return accessible;
}

function applyDeferFloor(
  replayed: FsrsCard,
  logs: readonly { readonly reviewedAt: Date }[],
  existingFsrsState: Record<string, unknown> | undefined,
): FsrsCard {
  if (!existingFsrsState) {
    return replayed;
  }
  const rawDeferredAt = existingFsrsState.deferredAt;
  const rawDeferredUntil = existingFsrsState.deferredUntil;
  if (
    typeof rawDeferredAt !== 'string' ||
    typeof rawDeferredUntil !== 'string'
  ) {
    return replayed;
  }
  const deferredAtDate = new Date(rawDeferredAt);
  const deferredUntilDate = new Date(rawDeferredUntil);
  if (
    Number.isNaN(deferredAtDate.getTime()) ||
    Number.isNaN(deferredUntilDate.getTime())
  ) {
    return replayed;
  }

  let latestReviewedAtMs = Number.NEGATIVE_INFINITY;
  for (const log of logs) {
    const ms = log.reviewedAt.getTime();
    if (ms > latestReviewedAtMs) {
      latestReviewedAtMs = ms;
    }
  }

  if (latestReviewedAtMs > deferredAtDate.getTime()) {
    return replayed;
  }

  const deferredAtIso = deferredAtDate.toISOString();
  const deferredUntilIso = deferredUntilDate.toISOString();
  if (replayed.dueAt.getTime() < deferredUntilDate.getTime()) {
    return {
      ...replayed,
      dueAt: deferredUntilDate,
      deferredAt: deferredAtIso,
      deferredUntil: deferredUntilIso,
    };
  }

  return {
    ...replayed,
    deferredAt: deferredAtIso,
    deferredUntil: deferredUntilIso,
  };
}

export async function replayAndUpsertCardState(
  tx: DbTransaction,
  userId: string,
  questionId: string,
  now: Date,
  bookId?: string,
): Promise<CardStateDto> {
  const [logs, existingCardRows, scheduler] = await Promise.all([
    tx
      .select({
        id: reviewLog.id,
        rating: reviewLog.rating,
        reviewedAt: reviewLog.reviewedAt,
      })
      .from(reviewLog)
      .where(
        and(
          eq(reviewLog.userId, userId),
          eq(reviewLog.questionId, questionId),
        ),
      )
      .orderBy(asc(reviewLog.reviewedAt), asc(reviewLog.id)),
    tx
      .select({
        fsrsState: cardState.fsrsState,
      })
      .from(cardState)
      .where(
        and(
          eq(cardState.userId, userId),
          eq(cardState.questionId, questionId),
        ),
      )
      .limit(1),
    getFsrsScheduler(),
  ]);

  const rawCard = replayFsrsLogs(logs, scheduler, { cardId: questionId });
  if (!rawCard) {
    throw new Error(`No review logs found to replay for question ${questionId}`);
  }

  const card = applyDeferFloor(rawCard, logs, existingCardRows[0]?.fsrsState);
  const serialized = serializeFsrsCard(card);
  const fsrsState: Record<string, unknown> = { ...serialized };

  await tx
    .insert(cardState)
    .values({
      userId,
      questionId,
      fsrsState,
      dueAt: card.dueAt,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [cardState.userId, cardState.questionId],
      set: {
        fsrsState,
        dueAt: card.dueAt,
        updatedAt: now,
      },
    });

  return toCardStateDto({
    questionId,
    bookId,
    card,
    updatedAt: now,
  });
}

export async function replayMultipleQuestions(
  tx: DbTransaction,
  userId: string,
  questionIds: readonly string[],
  now: Date,
): Promise<Map<string, FsrsCard>> {
  const uniqueIds = [...new Set(questionIds)].sort();
  const replayed = new Map<string, FsrsCard>();
  if (uniqueIds.length === 0) {
    return replayed;
  }

  const [allLogs, existingCardRows, scheduler] = await Promise.all([
    tx
      .select({
        id: reviewLog.id,
        questionId: reviewLog.questionId,
        rating: reviewLog.rating,
        reviewedAt: reviewLog.reviewedAt,
      })
      .from(reviewLog)
      .where(
        and(
          eq(reviewLog.userId, userId),
          inArray(reviewLog.questionId, uniqueIds),
        ),
      )
      .orderBy(asc(reviewLog.reviewedAt), asc(reviewLog.id)),
    tx
      .select({
        questionId: cardState.questionId,
        fsrsState: cardState.fsrsState,
      })
      .from(cardState)
      .where(
        and(
          eq(cardState.userId, userId),
          inArray(cardState.questionId, uniqueIds),
        ),
      ),
    getFsrsScheduler(),
  ]);

  const existingStateByQuestionId = new Map<string, Record<string, unknown>>();
  for (const row of existingCardRows) {
    existingStateByQuestionId.set(row.questionId, row.fsrsState);
  }

  const logsByQuestionId = new Map<
    string,
    Array<{
      readonly id: string;
      readonly rating: (typeof allLogs)[number]['rating'];
      readonly reviewedAt: Date;
    }>
  >();

  for (const row of allLogs) {
    const list = logsByQuestionId.get(row.questionId);
    if (list) {
      list.push(row);
    } else {
      logsByQuestionId.set(row.questionId, [row]);
    }
  }

  const upserts: Array<{
    readonly userId: string;
    readonly questionId: string;
    readonly fsrsState: Record<string, unknown>;
    readonly dueAt: Date;
    readonly updatedAt: Date;
  }> = [];

  for (const questionId of uniqueIds) {
    const logs = logsByQuestionId.get(questionId);
    if (!logs || logs.length === 0) {
      continue;
    }
    const rawCard = replayFsrsLogs(logs, scheduler, { cardId: questionId });
    if (!rawCard) {
      continue;
    }
    const card = applyDeferFloor(
      rawCard,
      logs,
      existingStateByQuestionId.get(questionId),
    );
    replayed.set(questionId, card);
    const serialized = serializeFsrsCard(card);
    upserts.push({
      userId,
      questionId,
      fsrsState: { ...serialized },
      dueAt: card.dueAt,
      updatedAt: now,
    });
  }

  if (upserts.length > 0) {
    await tx
      .insert(cardState)
      .values(upserts)
      .onConflictDoUpdate({
        target: [cardState.userId, cardState.questionId],
        set: {
          fsrsState: sql`excluded.fsrs_state`,
          dueAt: sql`excluded.due_at`,
          updatedAt: sql`excluded.updated_at`,
        },
      });
  }

  return replayed;
}

export async function buildUserProgress(
  executor: DbExecutor,
  userId: string,
  now: Date,
): Promise<ProgressResponse> {
  const [bookRows, questionRows, cardRows, reviewRows] = await Promise.all([
    executor
      .select({ id: book.id })
      .from(book)
      .orderBy(asc(book.sort), asc(book.id)),
    executor
      .select({ id: question.id, bookId: question.bookId })
      .from(question)
      .orderBy(asc(question.id)),
    executor
      .select({
        questionId: cardState.questionId,
        fsrsState: cardState.fsrsState,
        dueAt: cardState.dueAt,
        updatedAt: cardState.updatedAt,
      })
      .from(cardState)
      .where(eq(cardState.userId, userId))
      .orderBy(asc(cardState.questionId)),
    executor
      .select({
        rating: reviewLog.rating,
        reviewedAt: reviewLog.reviewedAt,
      })
      .from(reviewLog)
      .where(eq(reviewLog.userId, userId)),
  ]);

  const bookIdByQuestionId = new Map<string, string>();
  for (const row of questionRows) {
    bookIdByQuestionId.set(row.id, row.bookId);
  }

  const cardStates: CardStateDto[] = [];
  const statsCards: StatsCardRef[] = [];

  for (const row of cardRows) {
    const card = cardFromStateRow(row);
    cardStates.push(
      toCardStateDto({
        questionId: row.questionId,
        bookId: bookIdByQuestionId.get(row.questionId),
        card,
        updatedAt: row.updatedAt,
      }),
    );
    statsCards.push({
      questionId: row.questionId,
      dueAt: card.dueAt,
      state: card.state,
      reps: card.reps,
    });
  }

  const summary = computeProgressSummary({
    questions: questionRows,
    cards: statsCards,
    reviews: reviewRows,
    now,
    bookIds: bookRows.map((row) => row.id),
  });

  return {
    cardStates,
    bookProgress: [...summary.bookProgress],
    dueCount: summary.dueCount,
    masteredCount: summary.masteredCount,
    streakDays: summary.streakDays,
    accuracy: summary.accuracy,
    totalReviews: summary.totalReviews,
    dailyCounts: [...summary.dailyCounts],
  };
}
