import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  deserializeFsrsCard,
  getFsrsScheduler,
  replayFsrsLogs,
} from '@changshi/shared/fsrs';
import { PAID_TRIAL_LIMIT, planBacklogDefer } from '@changshi/shared/queue';
import {
  ApiErrorSchema,
  DeferProgressResponseSchema,
  ImportGuestReviewsResponseSchema,
  ProgressResponseSchema,
  type ReviewInput,
  ReviewSubmitResponseSchema,
} from '@changshi/shared/schemas';
import { toDayKey } from '@changshi/shared/stats';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { loadCuratedDataset, seedCuratedDataset } from '../scripts/seed.js';
import { createApp } from '../src/app.js';
import * as schema from '../src/db/schema.js';
import { parseEnv } from '../src/env.js';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  PHASE1_ENTITLEMENT_SKU,
} from '../src/lib/auth.js';
import { AuthRateLimiter } from '../src/lib/rate-limit.js';
import type { Database } from '../src/middleware/session.js';
import {
  REVIEW_SUBMIT_MAX_PER_MINUTE,
  ReviewsRateLimiter,
} from '../src/routes/reviews.js';
import { UnlockRateLimiter } from '../src/routes/unlock.js';

function buildAdminDatabaseUrl(baseUrl: string): {
  readonly adminUrl: string;
  readonly baseParsed: URL;
} {
  const parsed = new URL(baseUrl);
  const admin = new URL(parsed.toString());
  admin.pathname = '/postgres';
  return { adminUrl: admin.toString(), baseParsed: parsed };
}

describe('reviews, guest import, and server FSRS progress routes (PostgreSQL)', () => {
  const dbName = `changshi_test_reviews_${process.pid}_${Date.now()}`;
  const baseDatabaseUrl =
    process.env.DATABASE_URL ?? 'postgres://localhost:5432/postgres';
  const { adminUrl, baseParsed } = buildAdminDatabaseUrl(baseDatabaseUrl);
  const testDbUrlObj = new URL(baseParsed.toString());
  testDbUrlObj.pathname = `/${dbName}`;
  const testDbUrl = testDbUrlObj.toString();

  let adminClient: ReturnType<typeof postgres>;
  let testClient: ReturnType<typeof postgres>;
  let testDb: Database;
  let now = new Date('2026-12-06T12:00:00.000Z');
  let reviewsRateLimiter: ReviewsRateLimiter;
  let testApp: ReturnType<typeof createApp>;
  let freeQuestionIds: string[];
  let lawQuestionIds: string[];

  const testConfig = parseEnv({
    NODE_ENV: 'test',
    DATABASE_URL: testDbUrl,
    SESSION_SECRET: 'reviews-progress-test-secret-0123456789',
    SESSION_COOKIE_NAME: 'cs_session',
    SESSION_TTL_DAYS: '30',
    EMAIL_PROVIDER: 'console',
    ACTIVATION_CODE_PEPPER: 'reviews-progress-test-pepper-0123456789',
  });

  async function createAuthenticatedUser(
    email: string,
    entitled = false,
  ): Promise<{
    readonly userId: string;
    readonly cookie: string;
  }> {
    const passwordHash = await hashPassword('PassWord123!');
    const [insertedUser] = await testDb
      .insert(schema.appUser)
      .values({
        email,
        passwordHash,
        emailVerifiedAt: now,
        createdAt: now,
      })
      .returning({ id: schema.appUser.id });

    if (!insertedUser) {
      throw new Error('Failed to create test user');
    }

    if (entitled) {
      await testDb.insert(schema.entitlement).values({
        userId: insertedUser.id,
        sku: PHASE1_ENTITLEMENT_SKU,
        createdAt: now,
      });
    }

    const sessionToken = generateSessionToken();
    const tokenHash = hashSessionToken(sessionToken, testConfig.SESSION_SECRET);
    await testDb.insert(schema.deviceSession).values({
      userId: insertedUser.id,
      tokenHash,
      lastSeenAt: now,
    });

    return {
      userId: insertedUser.id,
      cookie: `${testConfig.SESSION_COOKIE_NAME}=${sessionToken}`,
    };
  }

  beforeAll(async () => {
    adminClient = postgres(adminUrl, { max: 1 });
    await adminClient.unsafe(`CREATE DATABASE "${dbName}"`);

    testClient = postgres(testDbUrl, { max: 10 });
    testDb = drizzle(testClient, { schema });

    const migrationsFolder = path.resolve(
      import.meta.dirname,
      '../drizzle',
    );
    await migrate(testDb, { migrationsFolder });

    const fixturesDir = path.resolve(import.meta.dirname, '../../data/fixtures');
    const dataset = loadCuratedDataset(fixturesDir);
    await seedCuratedDataset(dataset, testDb);

    freeQuestionIds = dataset.questions
      .filter((q) => q.bookId === '01-trial')
      .map((q) => q.id)
      .sort();
    lawQuestionIds = dataset.questions
      .filter((q) => q.bookId === '02-law')
      .map((q) => q.id)
      .sort();
  });

  beforeEach(async () => {
    now = new Date('2026-12-06T12:00:00.000Z');
    reviewsRateLimiter = new ReviewsRateLimiter();
    testApp = createApp({
      auth: {
        db: testDb,
        config: testConfig,
        rateLimiter: new AuthRateLimiter(),
        now: () => now,
      },
      books: {
        db: testDb,
        config: testConfig,
        now: () => now,
      },
      revisions: {
        db: testDb,
      },
      reviews: {
        db: testDb,
        config: testConfig,
        rateLimiter: reviewsRateLimiter,
        now: () => now,
      },
      progress: {
        db: testDb,
        config: testConfig,
        now: () => now,
      },
      unlock: {
        db: testDb,
        config: testConfig,
        rateLimiter: new UnlockRateLimiter(),
        now: () => now,
      },
    });

    await testDb.delete(schema.cardState);
    await testDb.delete(schema.reviewLog);
    await testDb.delete(schema.entitlement);
    await testDb.delete(schema.deviceSession);
    await testDb.delete(schema.appUser);
  });

  afterAll(async () => {
    await testClient?.end({ timeout: 5 });
    if (adminClient) {
      await adminClient.unsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`,
      );
      await adminClient.unsafe(`DROP DATABASE IF EXISTS "${dbName}"`);
      await adminClient.end({ timeout: 5 });
    }
  });

  it('rejects unauthenticated requests to all four review and progress routes with 401', async () => {
    const sampleReview: ReviewInput = {
      id: randomUUID(),
      questionId: freeQuestionIds[0]!,
      rating: 3,
      reviewedAt: now.toISOString(),
      source: 'solo',
    };

    const responses = await Promise.all([
      testApp.request('/api/reviews', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(sampleReview),
      }),
      testApp.request('/api/reviews/import-guest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reviews: [sampleReview] }),
      }),
      testApp.request('/api/progress'),
      testApp.request('/api/progress/defer', { method: 'POST' }),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(401);
      expect(ApiErrorSchema.safeParse(await res.json()).success).toBe(true);
    }
  });

  it('deduplicates concurrent and sequential POST /api/reviews with identical UUID and matches shared FSRS replay to the millisecond', async () => {
    const userA = await createAuthenticatedUser('idempotent-a@example.com');
    const userB = await createAuthenticatedUser('idempotent-b@example.com');
    const questionId = freeQuestionIds[0]!;
    const reviewId = randomUUID();
    const reviewedAt = '2026-12-06T08:30:15.123Z';

    const payload = {
      id: reviewId,
      questionId,
      rating: 3 as const,
      reviewedAt,
    };

    const concurrentResponses = await Promise.all(
      [0, 1, 2].map(() =>
        testApp.request('/api/reviews', {
          method: 'POST',
          headers: {
            cookie: userA.cookie,
            'content-type': 'application/json',
          },
          body: JSON.stringify(payload),
        }),
      ),
    );

    const parsedResults = await Promise.all(
      concurrentResponses.map(async (res) => {
        expect(res.status).toBe(200);
        return ReviewSubmitResponseSchema.parse(await res.json());
      }),
    );

    const freshCount = parsedResults.filter((r) => !r.duplicate).length;
    const dupCount = parsedResults.filter((r) => r.duplicate).length;
    expect(freshCount).toBe(1);
    expect(dupCount).toBe(2);

    const scheduler = await getFsrsScheduler();
    const expectedCard = replayFsrsLogs(
      [{ id: reviewId, rating: 3, reviewedAt }],
      scheduler,
      { cardId: questionId },
    );
    expect(expectedCard).not.toBeNull();

    for (const result of parsedResults) {
      expect(result.cardState.questionId).toBe(questionId);
      expect(result.cardState.dueAt).toBe(expectedCard!.dueAt.toISOString());
      expect(result.cardState.reps).toBe(expectedCard!.reps);
      expect(result.cardState.lapses).toBe(expectedCard!.lapses);
    }

    const dbLogs = await testDb
      .select()
      .from(schema.reviewLog)
      .where(eq(schema.reviewLog.userId, userA.userId));
    expect(dbLogs).toHaveLength(1);

    const dbCards = await testDb
      .select()
      .from(schema.cardState)
      .where(eq(schema.cardState.userId, userA.userId));
    expect(dbCards).toHaveLength(1);
    expect(dbCards[0]!.dueAt.getTime()).toBe(expectedCard!.dueAt.getTime());

    const crossUserCollision = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: userB.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    expect(crossUserCollision.status).toBe(409);
    expect(ApiErrorSchema.safeParse(await crossUserCollision.json()).success).toBe(
      true,
    );

    const secondReviewId = randomUUID();
    const secondReviewedAt = '2026-12-06T09:15:00.456Z';
    const earlierReviewId = randomUUID();
    const earlierReviewedAt = '2026-12-06T08:00:00.000Z';

    const res2 = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: userA.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: secondReviewId,
        questionId,
        rating: 1,
        reviewedAt: secondReviewedAt,
      }),
    });
    expect(res2.status).toBe(200);

    const res3 = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: userA.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: earlierReviewId,
        questionId,
        rating: 3,
        reviewedAt: earlierReviewedAt,
      }),
    });
    expect(res3.status).toBe(200);
    const parsed3 = ReviewSubmitResponseSchema.parse(await res3.json());

    const expectedMultiCard = replayFsrsLogs(
      [
        { id: reviewId, rating: 3, reviewedAt },
        { id: secondReviewId, rating: 1, reviewedAt: secondReviewedAt },
        { id: earlierReviewId, rating: 3, reviewedAt: earlierReviewedAt },
      ],
      scheduler,
      { cardId: questionId },
    );
    expect(parsed3.duplicate).toBe(false);
    expect(parsed3.cardState.dueAt).toBe(expectedMultiCard!.dueAt.toISOString());
    expect(parsed3.cardState.reps).toBe(expectedMultiCard!.reps);
    expect(parsed3.cardState.lapses).toBe(expectedMultiCard!.lapses);
  });

  it('enforces paid book trial limit (403 on #11+, 404 on unknown) and unlocks after entitlement', async () => {
    const freeUser = await createAuthenticatedUser('trial-only@example.com', false);
    const paidUser = await createAuthenticatedUser('entitled@example.com', true);

    expect(lawQuestionIds.length).toBeGreaterThan(PAID_TRIAL_LIMIT);
    const tenthLawQuestionId = lawQuestionIds[PAID_TRIAL_LIMIT - 1]!;
    const eleventhLawQuestionId = lawQuestionIds[PAID_TRIAL_LIMIT]!;

    const missingRes = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: freeUser.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: randomUUID(),
        questionId: 'does-not-exist-q999',
        rating: 3,
        reviewedAt: now.toISOString(),
      }),
    });
    expect(missingRes.status).toBe(404);
    expect(ApiErrorSchema.safeParse(await missingRes.json()).success).toBe(true);

    const tenthRes = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: freeUser.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: randomUUID(),
        questionId: tenthLawQuestionId,
        rating: 3,
        reviewedAt: now.toISOString(),
      }),
    });
    expect(tenthRes.status).toBe(200);

    const eleventhRes = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: freeUser.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: randomUUID(),
        questionId: eleventhLawQuestionId,
        rating: 3,
        reviewedAt: now.toISOString(),
      }),
    });
    expect(eleventhRes.status).toBe(403);
    expect(ApiErrorSchema.safeParse(await eleventhRes.json()).success).toBe(true);

    const entitledEleventhRes = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: paidUser.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: randomUUID(),
        questionId: eleventhLawQuestionId,
        rating: 3,
        reviewedAt: now.toISOString(),
      }),
    });
    expect(entitledEleventhRes.status).toBe(200);
  });

  it('imports guest reviews idempotently, filters locked paid questions, and reports exact progress', async () => {
    const user = await createAuthenticatedUser('guest-merge@example.com', false);
    const tenGuestReviews: ReviewInput[] = freeQuestionIds
      .slice(0, 10)
      .map((questionId, idx) => ({
        id: randomUUID(),
        questionId,
        rating: idx < 7 ? 3 : 1,
        reviewedAt: new Date(now.getTime() - (10 - idx) * 60_000).toISOString(),
        source: 'solo',
      }));

    const firstImportRes = await testApp.request('/api/reviews/import-guest', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ reviews: tenGuestReviews }),
    });
    expect(firstImportRes.status).toBe(200);
    const firstImport = ImportGuestReviewsResponseSchema.parse(
      await firstImportRes.json(),
    );
    expect(firstImport.importedCount).toBe(10);
    expect(firstImport.skippedCount).toBe(0);
    expect(firstImport.progress.totalReviews).toBe(10);
    expect(firstImport.progress.accuracy).toBeCloseTo(0.7, 6);
    expect(firstImport.progress.streakDays).toBe(1);
    expect(firstImport.progress.cardStates).toHaveLength(10);

    const repeatImportRes = await testApp.request('/api/reviews/import-guest', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ reviews: tenGuestReviews }),
    });
    expect(repeatImportRes.status).toBe(200);
    const repeatImport = ImportGuestReviewsResponseSchema.parse(
      await repeatImportRes.json(),
    );
    expect(repeatImport.importedCount).toBe(0);
    expect(repeatImport.skippedCount).toBe(10);

    const dbLogsAfterRepeat = await testDb
      .select()
      .from(schema.reviewLog)
      .where(eq(schema.reviewLog.userId, user.userId));
    expect(dbLogsAfterRepeat).toHaveLength(10);

    const mixedPayload: ReviewInput[] = [
      {
        id: randomUUID(),
        questionId: lawQuestionIds[PAID_TRIAL_LIMIT]!,
        rating: 3,
        reviewedAt: now.toISOString(),
        source: 'solo',
      },
      {
        id: randomUUID(),
        questionId: lawQuestionIds[PAID_TRIAL_LIMIT + 1]!,
        rating: 1,
        reviewedAt: now.toISOString(),
        source: 'solo',
      },
      {
        id: randomUUID(),
        questionId: 'non-existent-question',
        rating: 3,
        reviewedAt: now.toISOString(),
        source: 'solo',
      },
      {
        id: randomUUID(),
        questionId: lawQuestionIds[0]!,
        rating: 3,
        reviewedAt: now.toISOString(),
        source: 'solo',
      },
    ];

    const mixedRes = await testApp.request('/api/reviews/import-guest', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ reviews: mixedPayload }),
    });
    expect(mixedRes.status).toBe(200);
    const mixedBody = ImportGuestReviewsResponseSchema.parse(
      await mixedRes.json(),
    );
    expect(mixedBody.importedCount).toBe(1);
    expect(mixedBody.skippedCount).toBe(3);

    const progressRes = await testApp.request('/api/progress', {
      headers: { cookie: user.cookie },
    });
    expect(progressRes.status).toBe(200);
    expect(progressRes.headers.get('cache-control')).toBe('no-store');
    const progress = ProgressResponseSchema.parse(await progressRes.json());
    expect(progress.totalReviews).toBe(11);
    expect(progress.cardStates).toHaveLength(11);

    const todayKey = toDayKey(now);
    const todayBucket = progress.dailyCounts.find((d) => d.dayKey === todayKey);
    expect(todayBucket).toEqual({
      dayKey: todayKey,
      total: 11,
      correct: 8,
    });
  });

  it('defers 46 due backlog cards down to 20 and is idempotent on repeat and concurrent calls', async () => {
    const user = await createAuthenticatedUser('backlog-defer@example.com', false);

    const backlogQuestionIds = [...freeQuestionIds, lawQuestionIds[0]!];
    expect(backlogQuestionIds).toHaveLength(46);

    const pastBaseMs = now.getTime() - 10 * 86_400_000;
    const backlogReviews: ReviewInput[] = backlogQuestionIds.map(
      (questionId, idx) => ({
        id: randomUUID(),
        questionId,
        rating: 1,
        reviewedAt: new Date(pastBaseMs + idx * 60_000).toISOString(),
        source: 'solo',
      }),
    );

    const importRes = await testApp.request('/api/reviews/import-guest', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ reviews: backlogReviews }),
    });
    expect(importRes.status).toBe(200);
    const imported = ImportGuestReviewsResponseSchema.parse(
      await importRes.json(),
    );
    expect(imported.importedCount).toBe(46);
    expect(imported.progress.dueCount).toBe(46);

    const expectedPlan = planBacklogDefer(
      imported.progress.cardStates.map((card) => ({
        questionId: card.questionId,
        dueAt: card.dueAt,
      })),
      now,
    );
    expect(expectedPlan.applied).toBe(true);
    expect(expectedPlan.updates).toHaveLength(26);

    const [deferResA, deferResB] = await Promise.all([
      testApp.request('/api/progress/defer', {
        method: 'POST',
        headers: { cookie: user.cookie },
      }),
      testApp.request('/api/progress/defer', {
        method: 'POST',
        headers: { cookie: user.cookie },
      }),
    ]);

    expect(deferResA.status).toBe(200);
    expect(deferResB.status).toBe(200);
    const deferBodies = [
      DeferProgressResponseSchema.parse(await deferResA.json()),
      DeferProgressResponseSchema.parse(await deferResB.json()),
    ];

    const appliedBody = deferBodies.find((b) => b.applied);
    const noopBody = deferBodies.find((b) => !b.applied);
    expect(appliedBody).toEqual({
      applied: true,
      totalDueBefore: 46,
      remainingDueCount: 20,
      deferredCount: 26,
    });
    expect(noopBody).toEqual({
      applied: false,
      totalDueBefore: 20,
      remainingDueCount: 20,
      deferredCount: 0,
    });

    const progressAfterDefer = ProgressResponseSchema.parse(
      await (
        await testApp.request('/api/progress', {
          headers: { cookie: user.cookie },
        })
      ).json(),
    );
    expect(progressAfterDefer.dueCount).toBe(20);

    const dbCardRows = await testDb
      .select()
      .from(schema.cardState)
      .where(eq(schema.cardState.userId, user.userId));
    expect(dbCardRows).toHaveLength(46);

    const expectedDueById = new Map(
      expectedPlan.updates.map((u) => [u.questionId, u.newDueAt.getTime()]),
    );
    const updatedAtSnapshot = new Map<string, number>();

    for (const row of dbCardRows) {
      updatedAtSnapshot.set(row.questionId, row.updatedAt.getTime());
      const parsedFsrs = deserializeFsrsCard(row.fsrsState);
      expect(parsedFsrs.dueAt.getTime()).toBe(row.dueAt.getTime());

      const expectedDeferredDue = expectedDueById.get(row.questionId);
      if (expectedDeferredDue !== undefined) {
        expect(row.dueAt.getTime()).toBe(expectedDeferredDue);
        expect(row.dueAt.getTime()).toBeGreaterThan(now.getTime());
      } else {
        expect(row.dueAt.getTime()).toBeLessThanOrEqual(now.getTime());
      }
    }

    now = new Date(now.getTime() + 5_000);
    const secondDeferRes = await testApp.request('/api/progress/defer', {
      method: 'POST',
      headers: { cookie: user.cookie },
    });
    expect(secondDeferRes.status).toBe(200);
    expect(DeferProgressResponseSchema.parse(await secondDeferRes.json())).toEqual(
      {
        applied: false,
        totalDueBefore: 20,
        remainingDueCount: 20,
        deferredCount: 0,
      },
    );

    const dbCardRowsAfterSecondDefer = await testDb
      .select()
      .from(schema.cardState)
      .where(eq(schema.cardState.userId, user.userId));
    for (const row of dbCardRowsAfterSecondDefer) {
      expect(row.updatedAt.getTime()).toBe(updatedAtSnapshot.get(row.questionId));
    }
  });

  it('rate limits POST /api/reviews at 120 requests per minute per user', async () => {
    const user = await createAuthenticatedUser('rate-limit@example.com');
    const questionId = freeQuestionIds[0]!;

    for (let i = 0; i < REVIEW_SUBMIT_MAX_PER_MINUTE; i += 1) {
      reviewsRateLimiter.recordSubmit(user.userId, now.getTime());
    }

    const limitedRes = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: randomUUID(),
        questionId,
        rating: 3,
        reviewedAt: now.toISOString(),
      }),
    });
    expect(limitedRes.status).toBe(429);
    expect(Number(limitedRes.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(ApiErrorSchema.safeParse(await limitedRes.json()).success).toBe(true);

    now = new Date(now.getTime() + 60_001);
    const afterWindowRes = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: randomUUID(),
        questionId,
        rating: 3,
        reviewedAt: now.toISOString(),
      }),
    });
    expect(afterWindowRes.status).toBe(200);
  });

  it('returns 409 REVIEW_ID_CONFLICT when same user reuses review UUID with different rating or reviewedAt', async () => {
    const user = await createAuthenticatedUser('uuid-conflict@example.com');
    const questionId = freeQuestionIds[0]!;
    const reviewId = randomUUID();
    const reviewedAt = '2026-12-06T08:00:00.000Z';

    const first = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: reviewId,
        questionId,
        rating: 3,
        reviewedAt,
      }),
    });
    expect(first.status).toBe(200);

    const diffRating = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: reviewId,
        questionId,
        rating: 1,
        reviewedAt,
      }),
    });
    expect(diffRating.status).toBe(409);
    expect(ApiErrorSchema.parse(await diffRating.json()).error).toBe(
      'REVIEW_ID_CONFLICT',
    );

    const diffTime = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: reviewId,
        questionId,
        rating: 3,
        reviewedAt: '2026-12-06T09:00:00.000Z',
      }),
    });
    expect(diffTime.status).toBe(409);
    expect(ApiErrorSchema.parse(await diffTime.json()).error).toBe(
      'REVIEW_ID_CONFLICT',
    );
  });

  it('preserves defer floor against pre-defer out-of-order reviews and clears it on post-defer review', async () => {
    const user = await createAuthenticatedUser('defer-floor@example.com');
    const backlogQuestionIds = [...freeQuestionIds, lawQuestionIds[0]!];
    const pastBaseMs = now.getTime() - 10 * 86_400_000;

    const backlogReviews: ReviewInput[] = backlogQuestionIds.map(
      (questionId, idx) => ({
        id: randomUUID(),
        questionId,
        rating: 1,
        reviewedAt: new Date(pastBaseMs + idx * 60_000).toISOString(),
        source: 'solo',
      }),
    );

    const importRes = await testApp.request('/api/reviews/import-guest', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ reviews: backlogReviews }),
    });
    expect(importRes.status).toBe(200);

    const deferRes = await testApp.request('/api/progress/defer', {
      method: 'POST',
      headers: { cookie: user.cookie },
    });
    expect(deferRes.status).toBe(200);
    const deferBody = DeferProgressResponseSchema.parse(await deferRes.json());
    expect(deferBody.applied).toBe(true);
    expect(deferBody.remainingDueCount).toBe(20);

    const deferredRows = (
      await testDb
        .select()
        .from(schema.cardState)
        .where(eq(schema.cardState.userId, user.userId))
    ).filter((row) => row.dueAt.getTime() > now.getTime());
    expect(deferredRows).toHaveLength(26);

    const targetSingle = deferredRows[0]!;
    const targetImport = deferredRows[1]!;
    const deferredAtIso = now.toISOString();
    expect(targetSingle.fsrsState.deferredAt).toBe(deferredAtIso);
    expect(targetSingle.fsrsState.deferredUntil).toBe(
      targetSingle.dueAt.toISOString(),
    );

    const preDeferReviewRes = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: randomUUID(),
        questionId: targetSingle.questionId,
        rating: 1,
        reviewedAt: new Date(pastBaseMs - 86_400_000).toISOString(),
      }),
    });
    expect(preDeferReviewRes.status).toBe(200);
    const preDeferBody = ReviewSubmitResponseSchema.parse(
      await preDeferReviewRes.json(),
    );
    expect(preDeferBody.cardState.dueAt).toBe(targetSingle.dueAt.toISOString());
    expect(preDeferBody.cardState.fsrsState.deferredAt).toBe(deferredAtIso);
    expect(preDeferBody.cardState.fsrsState.deferredUntil).toBe(
      targetSingle.dueAt.toISOString(),
    );

    const preDeferImportRes = await testApp.request(
      '/api/reviews/import-guest',
      {
        method: 'POST',
        headers: {
          cookie: user.cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          reviews: [
            {
              id: randomUUID(),
              questionId: targetImport.questionId,
              rating: 1,
              reviewedAt: new Date(pastBaseMs - 86_400_000).toISOString(),
              source: 'solo',
            },
          ],
        }),
      },
    );
    expect(preDeferImportRes.status).toBe(200);
    const preDeferImportBody = ImportGuestReviewsResponseSchema.parse(
      await preDeferImportRes.json(),
    );
    expect(preDeferImportBody.progress.dueCount).toBe(20);
    const importedCardState = preDeferImportBody.progress.cardStates.find(
      (c) => c.questionId === targetImport.questionId,
    );
    expect(importedCardState?.dueAt).toBe(targetImport.dueAt.toISOString());

    const postDeferTime = new Date(now.getTime() + 3_600_000);
    now = postDeferTime;
    const postDeferReviewRes = await testApp.request('/api/reviews', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        id: randomUUID(),
        questionId: targetSingle.questionId,
        rating: 3,
        reviewedAt: postDeferTime.toISOString(),
      }),
    });
    expect(postDeferReviewRes.status).toBe(200);
    const postDeferBody = ReviewSubmitResponseSchema.parse(
      await postDeferReviewRes.json(),
    );
    expect(postDeferBody.cardState.fsrsState.deferredAt).toBeUndefined();
    expect(postDeferBody.cardState.fsrsState.deferredUntil).toBeUndefined();
    expect(postDeferBody.cardState.dueAt).not.toBe(
      targetSingle.dueAt.toISOString(),
    );
  });
});
