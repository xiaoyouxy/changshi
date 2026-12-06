import { serializeFsrsCard } from '@changshi/shared/fsrs';
import { planBacklogDefer } from '@changshi/shared/queue';
import {
  ApiErrorSchema,
  type CardStateDto,
  DeferProgressResponseSchema,
  ImportGuestReviewsRequestSchema,
  ImportGuestReviewsResponseSchema,
  ProgressResponseSchema,
  ReviewInputSchema,
  ReviewSubmitResponseSchema,
} from '@changshi/shared/schemas';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { cardState, reviewLog } from '../db/schema.js';
import { type Env, env } from '../env.js';
import {
  acquireQuestionLocks,
  buildUserProgress,
  cardFromStateRow,
  checkQuestionAccess,
  filterAccessibleQuestionIds,
  replayAndUpsertCardState,
  replayMultipleQuestions,
  toCardStateDto,
} from '../lib/fsrs-replay.js';
import {
  type RateLimitResult,
  SlidingWindowRateLimiter,
} from '../lib/rate-limit.js';
import {
  type AppEnv,
  createRequireAuthMiddleware,
  type Database,
} from '../middleware/session.js';

export const REVIEW_SUBMIT_MAX_PER_MINUTE = 120;
export const REVIEW_SUBMIT_WINDOW_SECONDS = 60;

export class ReviewsRateLimiter {
  private readonly submitAttempts = new SlidingWindowRateLimiter();

  checkSubmit(userId: string, nowMs: number = Date.now()): RateLimitResult {
    return this.submitAttempts.check(
      userId,
      REVIEW_SUBMIT_MAX_PER_MINUTE,
      REVIEW_SUBMIT_WINDOW_SECONDS * 1000,
      nowMs,
    );
  }

  recordSubmit(userId: string, nowMs: number = Date.now()): void {
    this.submitAttempts.record(
      userId,
      REVIEW_SUBMIT_WINDOW_SECONDS * 1000,
      nowMs,
    );
  }

  resetAll(): void {
    this.submitAttempts.reset();
  }
}

export const defaultReviewsRateLimiter = new ReviewsRateLimiter();

export interface ReviewsRoutesDeps {
  readonly db?: Database;
  readonly config?: Env;
  readonly rateLimiter?: ReviewsRateLimiter;
  readonly now?: () => Date;
}

export interface ProgressRoutesDeps {
  readonly db?: Database;
  readonly config?: Env;
  readonly now?: () => Date;
}

const submitReviewRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['Reviews'],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: ReviewInputSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Idempotent review submission and updated FSRS card state',
      content: {
        'application/json': {
          schema: ReviewSubmitResponseSchema,
        },
      },
    },
    400: {
      description: 'Invalid review payload',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: {
      description: 'Authentication required',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    403: {
      description: 'Paid book question requires unlock entitlement',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Question not found',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    409: {
      description: 'Review ID conflict with another record',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Review submission rate limit exceeded',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

const importGuestReviewsRoute = createRoute({
  method: 'post',
  path: '/import-guest',
  tags: ['Reviews'],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: ImportGuestReviewsRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Batch guest review import summary and recalculated progress',
      content: {
        'application/json': {
          schema: ImportGuestReviewsResponseSchema,
        },
      },
    },
    400: {
      description: 'Invalid import payload',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: {
      description: 'Authentication required',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

const getProgressRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Progress'],
  responses: {
    200: {
      description: 'Current user FSRS card states and aggregated study progress',
      content: {
        'application/json': {
          schema: ProgressResponseSchema,
        },
      },
    },
    401: {
      description: 'Authentication required',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

const deferProgressRoute = createRoute({
  method: 'post',
  path: '/defer',
  tags: ['Progress'],
  responses: {
    200: {
      description: 'Idempotent backlog defer result',
      content: {
        'application/json': {
          schema: DeferProgressResponseSchema,
        },
      },
    },
    401: {
      description: 'Authentication required',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

type SubmitReviewTxOutcome =
  | {
      readonly status: 200;
      readonly cardState: CardStateDto;
      readonly duplicate: boolean;
    }
  | {
      readonly status: 409;
      readonly error: string;
      readonly message: string;
    };

function createOpenApiRouter(): OpenAPIHono<AppEnv> {
  return new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          {
            error: 'VALIDATION_ERROR',
            message: '请求参数不合法',
            details: result.error.issues,
          },
          400,
        );
      }
      return undefined;
    },
  });
}

export function createReviewsRoutes(deps: ReviewsRoutesDeps = {}) {
  const database = deps.db ?? db;
  const config = deps.config ?? env;
  const rateLimiter = deps.rateLimiter ?? defaultReviewsRateLimiter;
  const getNow = deps.now ?? (() => new Date());

  const requireAuth = createRequireAuthMiddleware({
    db: database,
    config,
    now: getNow,
  });

  const router = createOpenApiRouter();
  router.use('*', requireAuth);

  return router
    .openapi(submitReviewRoute, async (c) => {
      const user = c.get('sessionUser');
      if (!user) {
        return c.json(
          {
            error: 'UNAUTHORIZED',
            message: '请先登录',
          },
          401,
        );
      }

      const now = getNow();
      const nowMs = now.getTime();
      const limit = rateLimiter.checkSubmit(user.id, nowMs);
      if (!limit.allowed) {
        c.header('Retry-After', String(limit.retryAfterSeconds));
        return c.json(
          {
            error: 'RATE_LIMITED',
            message: '复习提交过于频繁，请稍后再试',
          },
          429,
        );
      }
      rateLimiter.recordSubmit(user.id, nowMs);

      const body = c.req.valid('json');
      const access = await checkQuestionAccess(
        database,
        body.questionId,
        user.entitled,
      );
      if (!access.allowed) {
        if (access.reason === 'NOT_FOUND') {
          return c.json(
            {
              error: 'QUESTION_NOT_FOUND',
              message: '未找到指定题目',
            },
            404,
          );
        }
        return c.json(
          {
            error: 'QUESTION_FORBIDDEN',
            message: '该题目属于付费题册，请先解锁后再提交复习记录',
          },
          403,
        );
      }

      const reviewedAt = new Date(body.reviewedAt);

      const outcome = await database.transaction<SubmitReviewTxOutcome>(
        async (tx) => {
          await acquireQuestionLocks(tx, user.id, [body.questionId]);

          const inserted = await tx
            .insert(reviewLog)
            .values({
              id: body.id,
              userId: user.id,
              questionId: body.questionId,
              rating: body.rating,
              source: body.source,
              reviewedAt,
              createdAt: now,
            })
            .onConflictDoNothing({ target: reviewLog.id })
            .returning({ id: reviewLog.id });

          if (inserted.length === 0) {
            const existingRows = await tx
              .select({
                userId: reviewLog.userId,
                questionId: reviewLog.questionId,
                rating: reviewLog.rating,
                reviewedAt: reviewLog.reviewedAt,
              })
              .from(reviewLog)
              .where(eq(reviewLog.id, body.id))
              .limit(1);

            const existing = existingRows[0];
            if (
              !existing ||
              existing.userId !== user.id ||
              existing.questionId !== body.questionId ||
              existing.rating !== body.rating ||
              existing.reviewedAt.getTime() !== reviewedAt.getTime()
            ) {
              return {
                status: 409,
                error: 'REVIEW_ID_CONFLICT',
                message: '该复习记录编号已被使用',
              };
            }

            const existingCardRows = await tx
              .select({
                fsrsState: cardState.fsrsState,
                dueAt: cardState.dueAt,
                updatedAt: cardState.updatedAt,
              })
              .from(cardState)
              .where(
                and(
                  eq(cardState.userId, user.id),
                  eq(cardState.questionId, body.questionId),
                ),
              )
              .limit(1);

            const existingCard = existingCardRows[0];
            if (existingCard) {
              return {
                status: 200,
                cardState: toCardStateDto({
                  questionId: body.questionId,
                  bookId: access.bookId,
                  card: cardFromStateRow(existingCard),
                  updatedAt: existingCard.updatedAt,
                }),
                duplicate: true,
              };
            }

            const replayed = await replayAndUpsertCardState(
              tx,
              user.id,
              body.questionId,
              now,
              access.bookId,
            );
            return {
              status: 200,
              cardState: replayed,
              duplicate: true,
            };
          }

          const updatedCardState = await replayAndUpsertCardState(
            tx,
            user.id,
            body.questionId,
            now,
            access.bookId,
          );
          return {
            status: 200,
            cardState: updatedCardState,
            duplicate: false,
          };
        },
      );

      if (outcome.status !== 200) {
        return c.json(
          {
            error: outcome.error,
            message: outcome.message,
          },
          outcome.status,
        );
      }

      return c.json(
        {
          cardState: outcome.cardState,
          duplicate: outcome.duplicate,
        },
        200,
      );
    })
    .openapi(importGuestReviewsRoute, async (c) => {
      const user = c.get('sessionUser');
      if (!user) {
        return c.json(
          {
            error: 'UNAUTHORIZED',
            message: '请先登录',
          },
          401,
        );
      }

      const body = c.req.valid('json');
      const now = getNow();

      const result = await database.transaction(async (tx) => {
        if (body.reviews.length === 0) {
          const progress = await buildUserProgress(tx, user.id, now);
          return {
            importedCount: 0,
            skippedCount: 0,
            progress,
          };
        }

        const dedupedById = new Map<string, (typeof body.reviews)[number]>();
        for (const item of body.reviews) {
          if (!dedupedById.has(item.id)) {
            dedupedById.set(item.id, item);
          }
        }
        const uniqueReviews = [...dedupedById.values()];

        const accessibleMap = await filterAccessibleQuestionIds(
          tx,
          uniqueReviews.map((item) => item.questionId),
          user.entitled,
        );

        const candidateReviews = uniqueReviews.filter((item) =>
          accessibleMap.has(item.questionId),
        );

        let importedCount = 0;
        if (candidateReviews.length > 0) {
          const candidateQuestionIds = candidateReviews.map(
            (item) => item.questionId,
          );
          await acquireQuestionLocks(tx, user.id, candidateQuestionIds);

          const insertedRows = await tx
            .insert(reviewLog)
            .values(
              candidateReviews.map((item) => ({
                id: item.id,
                userId: user.id,
                questionId: item.questionId,
                rating: item.rating,
                source: item.source,
                reviewedAt: new Date(item.reviewedAt),
                createdAt: now,
              })),
            )
            .onConflictDoNothing({ target: reviewLog.id })
            .returning({
              id: reviewLog.id,
              questionId: reviewLog.questionId,
            });

          importedCount = insertedRows.length;
          if (insertedRows.length > 0) {
            const affectedQuestionIds = insertedRows.map(
              (row) => row.questionId,
            );
            await replayMultipleQuestions(tx, user.id, affectedQuestionIds, now);
          }
        }

        const progress = await buildUserProgress(tx, user.id, now);
        return {
          importedCount,
          skippedCount: body.reviews.length - importedCount,
          progress,
        };
      });

      return c.json(result, 200);
    });
}

export function createProgressRoutes(deps: ProgressRoutesDeps = {}) {
  const database = deps.db ?? db;
  const config = deps.config ?? env;
  const getNow = deps.now ?? (() => new Date());

  const requireAuth = createRequireAuthMiddleware({
    db: database,
    config,
    now: getNow,
  });

  const router = createOpenApiRouter();
  router.use('*', requireAuth);

  return router
    .openapi(getProgressRoute, async (c) => {
      const user = c.get('sessionUser');
      if (!user) {
        return c.json(
          {
            error: 'UNAUTHORIZED',
            message: '请先登录',
          },
          401,
        );
      }

      c.header('Cache-Control', 'no-store');
      const progress = await buildUserProgress(database, user.id, getNow());
      return c.json(progress, 200);
    })
    .openapi(deferProgressRoute, async (c) => {
      const user = c.get('sessionUser');
      if (!user) {
        return c.json(
          {
            error: 'UNAUTHORIZED',
            message: '请先登录',
          },
          401,
        );
      }

      c.header('Cache-Control', 'no-store');
      const now = getNow();

      const result = await database.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext('defer'), hashtext(${user.id}))`,
        );

        const rows = await tx
          .select({
            questionId: cardState.questionId,
            fsrsState: cardState.fsrsState,
            dueAt: cardState.dueAt,
          })
          .from(cardState)
          .where(eq(cardState.userId, user.id))
          .orderBy(asc(cardState.questionId))
          .for('update');

        const cardsByQuestionId = new Map<
          string,
          ReturnType<typeof cardFromStateRow>
        >();
        const deferCandidates: Array<{
          readonly questionId: string;
          readonly dueAt: Date;
        }> = [];

        for (const row of rows) {
          const card = cardFromStateRow(row);
          if (card.reps <= 0) {
            continue;
          }
          cardsByQuestionId.set(row.questionId, card);
          deferCandidates.push({
            questionId: row.questionId,
            dueAt: card.dueAt,
          });
        }

        const plan = planBacklogDefer(deferCandidates, now);
        if (!plan.applied || plan.updates.length === 0) {
          return {
            deferredCount: 0,
            remainingDueCount: plan.keptDueQuestionIds.length,
            totalDueBefore: plan.totalDueBefore,
            applied: false,
          };
        }

        const updatedRows: Array<{
          readonly userId: string;
          readonly questionId: string;
          readonly fsrsState: Record<string, unknown>;
          readonly dueAt: Date;
          readonly updatedAt: Date;
        }> = [];

        for (const update of plan.updates) {
          const existingCard = cardsByQuestionId.get(update.questionId);
          if (!existingCard) {
            continue;
          }
          const updatedCard = {
            ...existingCard,
            dueAt: update.newDueAt,
            deferredAt: now.toISOString(),
            deferredUntil: update.newDueAt.toISOString(),
          };
          const serialized = serializeFsrsCard(updatedCard);
          updatedRows.push({
            userId: user.id,
            questionId: update.questionId,
            fsrsState: { ...serialized },
            dueAt: update.newDueAt,
            updatedAt: now,
          });
        }

        if (updatedRows.length > 0) {
          await tx
            .insert(cardState)
            .values(updatedRows)
            .onConflictDoUpdate({
              target: [cardState.userId, cardState.questionId],
              set: {
                fsrsState: sql`excluded.fsrs_state`,
                dueAt: sql`excluded.due_at`,
                updatedAt: sql`excluded.updated_at`,
              },
            });
        }

        return {
          deferredCount: updatedRows.length,
          remainingDueCount: plan.keptDueQuestionIds.length,
          totalDueBefore: plan.totalDueBefore,
          applied: true,
        };
      });

      return c.json(result, 200);
    });
}

export const reviewsRoutes = createReviewsRoutes();
export const progressRoutes = createProgressRoutes();
