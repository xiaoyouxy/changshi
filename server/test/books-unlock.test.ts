import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PAID_TRIAL_LIMIT } from '@changshi/shared/queue';
import {
  ApiErrorSchema,
  BookQuestionsResponseSchema,
  BooksListResponseSchema,
  RedeemCodeResponseSchema,
  RevisionSamplesResponseSchema,
  UnlockConfigResponseSchema,
} from '@changshi/shared/schemas';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { hc } from 'hono/client';
import postgres from 'postgres';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import {
  formatCodesCsv,
  generateAndStoreActivationCodes,
  parseGenerateCodesArgs,
} from '../scripts/generate-codes.js';
import { loadCuratedDataset, seedCuratedDataset } from '../scripts/seed.js';
import { type AppType, createApp } from '../src/app.js';
import * as schema from '../src/db/schema.js';
import { parseEnv } from '../src/env.js';
import {
  ACTIVATION_CODE_ALPHABET,
  generateActivationCode,
  generateUniqueActivationCodes,
  hashActivationCode,
  isValidActivationCode,
} from '../src/lib/activation-codes.js';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  PHASE1_ENTITLEMENT_SKU,
} from '../src/lib/auth.js';
import { AuthRateLimiter } from '../src/lib/rate-limit.js';
import type { Database } from '../src/middleware/session.js';
import {
  buildBookQuestionsEtag,
  ifNoneMatchMatches,
} from '../src/routes/books.js';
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

describe('activation code helpers & CLI parsing', () => {
  it('generates valid unique 16-char codes excluding ambiguous characters', () => {
    const codes = generateUniqueActivationCodes(25);
    expect(new Set(codes).size).toBe(25);
    for (const code of codes) {
      expect(code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
      expect(code).not.toMatch(/[0O1IL]/);
      expect(isValidActivationCode(code)).toBe(true);
      for (const ch of code.replace(/-/g, '')) {
        expect(ACTIVATION_CODE_ALPHABET).toContain(ch);
      }
    }
    expect(() => generateUniqueActivationCodes(0)).toThrow();
    expect(() => generateUniqueActivationCodes(-3)).toThrow();
  });

  it('hashes normalized activation codes with HMAC-SHA256 and never leaks plaintext', () => {
    const code = generateActivationCode();
    const compactLower = code.replace(/-/g, '').toLowerCase();
    const spaced = code.replace(/-/g, ' ');
    const hashA = hashActivationCode(code, 'pepper-a');
    const hashB = hashActivationCode(compactLower, 'pepper-a');
    const hashC = hashActivationCode(spaced, 'pepper-a');
    const hashOtherPepper = hashActivationCode(code, 'pepper-b');

    expect(hashA).toHaveLength(64);
    expect(hashA).toBe(hashB);
    expect(hashA).toBe(hashC);
    expect(hashA).not.toBe(hashOtherPepper);
    expect(hashA).not.toContain(code.replace(/-/g, ''));
  });

  it('parses CLI flags with leading -- and formats CSV output', () => {
    const parsedRel = parseGenerateCodesArgs(
      ['--', '--count', '10', '--batch', 'xhs-2026', '--out', 'tmp/codes.csv'],
      '/repo/root',
    );
    expect(parsedRel).toEqual({
      count: 10,
      batch: 'xhs-2026',
      outPath: '/repo/root/tmp/codes.csv',
    });

    const parsedAbs = parseGenerateCodesArgs([
      '--count=3',
      '--batch=live-smoke',
      '--out=/tmp/pr04-codes.csv',
    ]);
    expect(parsedAbs).toEqual({
      count: 3,
      batch: 'live-smoke',
      outPath: '/tmp/pr04-codes.csv',
    });

    const csv = formatCodesCsv(['ABCD-2345-EFGH-6789'], 'xhs-batch');
    expect(csv).toBe('code,batch\nABCD-2345-EFGH-6789,xhs-batch\n');
  });

  it('matches If-None-Match weak and strong ETags cleanly', () => {
    const etag = buildBookQuestionsEtag('02-law', 1, 'full');
    expect(etag).toBe('"book-02-law-v1-full"');
    expect(ifNoneMatchMatches('"book-02-law-v1-full"', etag)).toBe(true);
    expect(ifNoneMatchMatches('W/"book-02-law-v1-full"', etag)).toBe(true);
    expect(ifNoneMatchMatches('"other", "book-02-law-v1-full"', etag)).toBe(true);
    expect(ifNoneMatchMatches('"book-02-law-v1-trial"', etag)).toBe(false);
    expect(ifNoneMatchMatches(undefined, etag)).toBe(false);
  });
});

describe('books, revisions, and unlock HTTP routes (PostgreSQL)', () => {
  const dbName = `changshi_test_books_unlock_${process.pid}_${Date.now()}`;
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
  let unlockRateLimiter: UnlockRateLimiter;
  let testApp: ReturnType<typeof createApp>;
  let fixturesQuestions: ReturnType<typeof loadCuratedDataset>['questions'];
  const tempFiles: string[] = [];

  const testConfig = parseEnv({
    NODE_ENV: 'test',
    DATABASE_URL: testDbUrl,
    SESSION_SECRET: 'books-unlock-test-secret-key-0123456789',
    SESSION_COOKIE_NAME: 'cs_session',
    SESSION_TTL_DAYS: '30',
    EMAIL_PROVIDER: 'console',
    ACTIVATION_CODE_PEPPER: 'books-unlock-test-pepper-0123456789',
    UNLOCK_PRICE_CNY: '29',
    UNLOCK_STORE_NAME: '常识校本官方店',
    UNLOCK_STORE_KEYWORD: '常识校本29元永久激活码',
  });

  async function createAuthenticatedUser(email: string): Promise<{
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
    fixturesQuestions = dataset.questions;
    await seedCuratedDataset(dataset, testDb);
  });

  beforeEach(async () => {
    now = new Date('2026-12-06T12:00:00.000Z');
    unlockRateLimiter = new UnlockRateLimiter();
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
      unlock: {
        db: testDb,
        config: testConfig,
        rateLimiter: unlockRateLimiter,
        now: () => now,
      },
    });

    await testDb.delete(schema.entitlement);
    await testDb.delete(schema.activationCode);
    await testDb.delete(schema.deviceSession);
    await testDb.delete(schema.appUser);
  });

  afterEach(() => {
    while (tempFiles.length > 0) {
      const filePath = tempFiles.pop();
      if (filePath && existsSync(filePath)) {
        rmSync(filePath, { force: true });
      }
    }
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

  it('registers books, revisions, and unlock paths in OpenAPI 3.1 schema', async () => {
    const res = await testApp.request('/api/openapi.json');
    expect(res.status).toBe(200);
    const doc = (await res.json()) as {
      paths?: Record<string, Record<string, unknown>>;
    };

    expect(doc.paths?.['/api/books']?.get).toBeDefined();
    expect(doc.paths?.['/api/books/{bookId}/questions']?.get).toBeDefined();
    expect(doc.paths?.['/api/revisions/samples']?.get).toBeDefined();
    expect(doc.paths?.['/api/unlock/config']?.get).toBeDefined();
    expect(doc.paths?.['/api/unlock/redeem']?.post).toBeDefined();
  });

  it('generates CSV with plaintext codes while storing only hashes in activation_code', async () => {
    const outPath = path.join(
      tmpdir(),
      `pr04-unit-codes-${process.pid}-${Date.now()}.csv`,
    );
    tempFiles.push(outPath);

    const result = await generateAndStoreActivationCodes(
      {
        count: 5,
        batch: 'unit-batch-1',
        outPath,
        pepper: testConfig.ACTIVATION_CODE_PEPPER,
      },
      testDb,
    );

    expect(result.codes).toHaveLength(5);
    const csvLines = readFileSync(outPath, 'utf-8').trim().split('\n');
    expect(csvLines[0]).toBe('code,batch');
    expect(csvLines).toHaveLength(6);

    const dbRows = await testDb.select().from(schema.activationCode);
    expect(dbRows).toHaveLength(5);

    const dbHashes = new Set(dbRows.map((row) => row.codeHash));
    for (const code of result.codes) {
      expect(isValidActivationCode(code)).toBe(true);
      const expectedHash = hashActivationCode(
        code,
        testConfig.ACTIVATION_CODE_PEPPER,
      );
      expect(dbHashes.has(expectedHash)).toBe(true);
      for (const row of dbRows) {
        expect(row.codeHash).not.toBe(code);
        expect(row.codeHash).not.toBe(code.replace(/-/g, ''));
        expect(row.batch).toBe('unit-batch-1');
      }
    }
  });

  it('lists all 5 curated books with accurate counts and access flags', async () => {
    const res = await testApp.request('/api/books');
    expect(res.status).toBe(200);
    const parsed = BooksListResponseSchema.parse(await res.json());

    expect(parsed.books).toHaveLength(5);
    expect(parsed.books.map((b) => b.id)).toEqual([
      '01-trial',
      '02-law',
      '03-politics-economy',
      '04-history-culture',
      '05-geo-tech',
    ]);
    expect(parsed.books[0]).toMatchObject({
      id: '01-trial',
      access: 'free',
      questionCount: 45,
      revisedCount: 4,
      trialLimit: null,
      unlocked: true,
    });
    expect(parsed.books[1]).toMatchObject({
      id: '02-law',
      access: 'paid',
      questionCount: 20,
      revisedCount: 1,
      trialLimit: PAID_TRIAL_LIMIT,
      unlocked: false,
    });
  });

  it('caps paid book questions strictly at 10 for guests and non-entitled users with zero leak', async () => {
    const lawQuestions = fixturesQuestions
      .filter((q) => q.bookId === '02-law')
      .sort((a, b) => a.id.localeCompare(b.id));
    expect(lawQuestions).toHaveLength(20);
    const lockedOutQuestions = lawQuestions.slice(PAID_TRIAL_LIMIT);
    expect(lockedOutQuestions).toHaveLength(10);

    const guestRes = await testApp.request('/api/books/02-law/questions');
    expect(guestRes.status).toBe(200);
    expect(guestRes.headers.get('etag')).toBe('"book-02-law-v1-trial"');
    const guestRaw = await guestRes.text();
    const guestBody = BookQuestionsResponseSchema.parse(JSON.parse(guestRaw));

    expect(guestBody.questions).toHaveLength(10);
    expect(guestBody.truncated).toBe(true);
    expect(guestBody.totalCount).toBe(20);
    expect(guestBody.trialLimit).toBe(10);
    expect(guestBody.book.unlocked).toBe(false);

    for (const hidden of lockedOutQuestions) {
      expect(guestRaw).not.toContain(hidden.id);
      expect(guestRaw).not.toContain(hidden.stem);
      if (hidden.explanation) {
        expect(guestRaw).not.toContain(hidden.explanation);
      }
    }

    const user = await createAuthenticatedUser('free-user@example.com');
    const authedRes = await testApp.request('/api/books/02-law/questions', {
      headers: { cookie: user.cookie },
    });
    expect(authedRes.status).toBe(200);
    const authedRaw = await authedRes.text();
    const authedBody = BookQuestionsResponseSchema.parse(JSON.parse(authedRaw));
    expect(authedBody.questions).toHaveLength(10);
    expect(authedBody.truncated).toBe(true);
    expect(authedBody.totalCount).toBe(20);
    for (const hidden of lockedOutQuestions) {
      expect(authedRaw).not.toContain(hidden.id);
      expect(authedRaw).not.toContain(hidden.stem);
    }

    const missingRes = await testApp.request('/api/books/non-existent/questions');
    expect(missingRes.status).toBe(404);
    expect(ApiErrorSchema.safeParse(await missingRes.json()).success).toBe(true);
  });

  it('serves full free book, returns 304 on matching ETag/version, and invalidates trial ETag after unlock', async () => {
    const freeRes = await testApp.request('/api/books/01-trial/questions');
    expect(freeRes.status).toBe(200);
    const freeEtag = freeRes.headers.get('etag');
    expect(freeEtag).toBe('"book-01-trial-v1-full"');
    const freeBody = BookQuestionsResponseSchema.parse(await freeRes.json());
    expect(freeBody.questions).toHaveLength(45);
    expect(freeBody.truncated).toBe(false);
    expect(freeBody.totalCount).toBe(45);
    expect(freeBody.trialLimit).toBeNull();
    expect(freeBody.questions[0]?.revisions[0]?.beforeText).toBeTruthy();
    expect(freeBody.questions[0]?.revisions[0]?.afterText).toBeTruthy();

    const free304ByEtag = await testApp.request('/api/books/01-trial/questions', {
      headers: { 'if-none-match': freeEtag ?? '' },
    });
    expect(free304ByEtag.status).toBe(304);
    expect(await free304ByEtag.text()).toBe('');

    const free304ByVersion = await testApp.request(
      '/api/books/01-trial/questions?version=1',
    );
    expect(free304ByVersion.status).toBe(304);

    const user = await createAuthenticatedUser('buyer@example.com');
    const trialRes = await testApp.request('/api/books/02-law/questions', {
      headers: { cookie: user.cookie },
    });
    expect(trialRes.status).toBe(200);
    const trialEtag = trialRes.headers.get('etag');
    expect(trialEtag).toBe('"book-02-law-v1-trial"');

    const trial304 = await testApp.request('/api/books/02-law/questions', {
      headers: { cookie: user.cookie, 'if-none-match': trialEtag ?? '' },
    });
    expect(trial304.status).toBe(304);

    const outPath = path.join(
      tmpdir(),
      `pr04-unlock-etag-${process.pid}-${Date.now()}.csv`,
    );
    tempFiles.push(outPath);
    const generated = await generateAndStoreActivationCodes(
      {
        count: 1,
        batch: 'etag-test',
        outPath,
        pepper: testConfig.ACTIVATION_CODE_PEPPER,
      },
      testDb,
    );
    const code = generated.codes[0] ?? '';

    const redeemRes = await testApp.request('/api/unlock/redeem', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code }),
    });
    expect(redeemRes.status).toBe(200);
    const redeemBody = RedeemCodeResponseSchema.parse(await redeemRes.json());
    expect(redeemBody).toEqual({
      ok: true,
      sku: PHASE1_ENTITLEMENT_SKU,
      entitled: true,
      alreadyRedeemed: false,
    });

    const afterUnlockWithStaleEtag = await testApp.request(
      '/api/books/02-law/questions?version=1',
      {
        headers: {
          cookie: user.cookie,
          'if-none-match': trialEtag ?? '',
        },
      },
    );
    expect(afterUnlockWithStaleEtag.status).toBe(200);
    const fullEtag = afterUnlockWithStaleEtag.headers.get('etag');
    expect(fullEtag).toBe('"book-02-law-v1-full"');
    const fullBody = BookQuestionsResponseSchema.parse(
      await afterUnlockWithStaleEtag.json(),
    );
    expect(fullBody.questions).toHaveLength(20);
    expect(fullBody.truncated).toBe(false);
    expect(fullBody.totalCount).toBe(20);
    expect(fullBody.trialLimit).toBeNull();
    expect(fullBody.book.unlocked).toBe(true);

    const afterUnlockWithVersionOnly = await testApp.request(
      '/api/books/02-law/questions?version=1',
      {
        headers: { cookie: user.cookie },
      },
    );
    expect(afterUnlockWithVersionOnly.status).toBe(200);

    const full304 = await testApp.request('/api/books/02-law/questions', {
      headers: {
        cookie: user.cookie,
        'if-none-match': fullEtag ?? '',
      },
    });
    expect(full304.status).toBe(304);

    const booksAfterUnlock = BooksListResponseSchema.parse(
      await (
        await testApp.request('/api/books', {
          headers: { cookie: user.cookie },
        })
      ).json(),
    );
    expect(booksAfterUnlock.books.every((b) => b.unlocked)).toBe(true);
  });

  it('returns 3 representative revision samples and aggregate counts', async () => {
    const res = await testApp.request('/api/revisions/samples');
    expect(res.status).toBe(200);
    const body = RevisionSamplesResponseSchema.parse(await res.json());

    expect(body.samples).toHaveLength(3);
    expect(body.totalCount).toBe(110);
    expect(body.verifiedCount).toBe(110);
    expect(body.revisedCount).toBe(6);

    const distinctQuestions = new Set(body.samples.map((s) => s.questionId));
    expect(distinctQuestions.size).toBe(3);
    for (const sample of body.samples) {
      expect(['law', 'correct']).toContain(sample.revision.kind);
      expect(sample.revision.beforeText).toBeTruthy();
      expect(sample.revision.afterText).toBeTruthy();
      expect(sample.bookName).toBeTruthy();
      expect(sample.stem).toBeTruthy();
    }
  });

  it('returns unlock config reflecting entitlement status and blocks unauthenticated redeem', async () => {
    const guestCfgRes = await testApp.request('/api/unlock/config');
    expect(guestCfgRes.status).toBe(200);
    expect(UnlockConfigResponseSchema.parse(await guestCfgRes.json())).toEqual({
      priceCny: 29,
      storeName: '常识校本官方店',
      storeKeyword: '常识校本29元永久激活码',
      entitled: false,
    });

    const unauthRedeem = await testApp.request('/api/unlock/redeem', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: generateActivationCode() }),
    });
    expect(unauthRedeem.status).toBe(401);
    expect(ApiErrorSchema.safeParse(await unauthRedeem.json()).success).toBe(true);
  });

  it('handles concurrent redemption atomically, allows idempotent self-retry, and rejects revoked/bad codes', async () => {
    const userA = await createAuthenticatedUser('race-a@example.com');
    const userB = await createAuthenticatedUser('race-b@example.com');

    const outPath = path.join(
      tmpdir(),
      `pr04-race-${process.pid}-${Date.now()}.csv`,
    );
    tempFiles.push(outPath);
    const generated = await generateAndStoreActivationCodes(
      {
        count: 2,
        batch: 'race-batch',
        outPath,
        pepper: testConfig.ACTIVATION_CODE_PEPPER,
      },
      testDb,
    );
    const contestedCode = generated.codes[0] ?? '';
    const revokedCode = generated.codes[1] ?? '';

    const [resA, resB] = await Promise.all([
      testApp.request('/api/unlock/redeem', {
        method: 'POST',
        headers: {
          cookie: userA.cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: contestedCode }),
      }),
      testApp.request('/api/unlock/redeem', {
        method: 'POST',
        headers: {
          cookie: userB.cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: contestedCode }),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const winner = resA.status === 200 ? userA : userB;
    const loser = resA.status === 200 ? userB : userA;

    const winnerEnts = await testDb
      .select()
      .from(schema.entitlement)
      .where(eq(schema.entitlement.userId, winner.userId));
    const loserEnts = await testDb
      .select()
      .from(schema.entitlement)
      .where(eq(schema.entitlement.userId, loser.userId));
    expect(winnerEnts).toHaveLength(1);
    expect(loserEnts).toHaveLength(0);

    const retryRes = await testApp.request('/api/unlock/redeem', {
      method: 'POST',
      headers: {
        cookie: winner.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        code: contestedCode.replace(/-/g, '').toLowerCase(),
      }),
    });
    expect(retryRes.status).toBe(200);
    expect(RedeemCodeResponseSchema.parse(await retryRes.json())).toEqual({
      ok: true,
      sku: PHASE1_ENTITLEMENT_SKU,
      entitled: true,
      alreadyRedeemed: true,
    });

    const winnerCfg = UnlockConfigResponseSchema.parse(
      await (
        await testApp.request('/api/unlock/config', {
          headers: { cookie: winner.cookie },
        })
      ).json(),
    );
    expect(winnerCfg.entitled).toBe(true);

    const revokedHash = hashActivationCode(
      revokedCode,
      testConfig.ACTIVATION_CODE_PEPPER,
    );
    await testDb
      .update(schema.activationCode)
      .set({ revokedAt: now })
      .where(eq(schema.activationCode.codeHash, revokedHash));

    const revokedRes = await testApp.request('/api/unlock/redeem', {
      method: 'POST',
      headers: {
        cookie: loser.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: revokedCode }),
    });
    expect(revokedRes.status).toBe(410);
    expect(ApiErrorSchema.safeParse(await revokedRes.json()).success).toBe(true);

    const invalidFormatRes = await testApp.request('/api/unlock/redeem', {
      method: 'POST',
      headers: {
        cookie: loser.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: '0000-1111-OOOO-IIII' }),
    });
    expect(invalidFormatRes.status).toBe(400);
  });

  it('rate limits redemption to 10 attempts per user per hour (429 on 11th)', async () => {
    const user = await createAuthenticatedUser('bruteforce@example.com');

    for (let i = 0; i < 10; i += 1) {
      const res = await testApp.request('/api/unlock/redeem', {
        method: 'POST',
        headers: {
          cookie: user.cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: generateActivationCode() }),
      });
      expect(res.status).toBe(404);
    }

    const eleventh = await testApp.request('/api/unlock/redeem', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: generateActivationCode() }),
    });
    expect(eleventh.status).toBe(429);
    expect(Number(eleventh.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(ApiErrorSchema.safeParse(await eleventh.json()).success).toBe(true);

    now = new Date(now.getTime() + 3_600_001);
    const afterWindow = await testApp.request('/api/unlock/redeem', {
      method: 'POST',
      headers: {
        cookie: user.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: generateActivationCode() }),
    });
    expect(afterWindow.status).toBe(404);
  });

  it('never leaks paid #11+ questions via /api/revisions/samples and leads with free-book samples', async () => {
    const lawQuestions = fixturesQuestions
      .filter((q) => q.bookId === '02-law')
      .sort((a, b) => a.id.localeCompare(b.id));
    const lockedQuestion = lawQuestions[PAID_TRIAL_LIMIT]!;
    const secretRevisionId = 'rev-paid-locked-leak-probe';
    const secretMarker = 'PAYWALL_LEAK_PROBE_REASON_XYZ';

    await testDb.insert(schema.questionRevision).values({
      id: secretRevisionId,
      questionId: lockedQuestion.id,
      kind: 'law',
      field: 'explanation',
      before: 'old',
      after: 'new',
      reason: secretMarker,
      basis: '测试法条依据',
      basisUrl: null,
      createdAt: new Date('2026-12-07T00:00:00.000Z'),
    });

    try {
      const resWithFree = await testApp.request('/api/revisions/samples');
      expect(resWithFree.status).toBe(200);
      const rawWithFree = await resWithFree.text();
      const bodyWithFree = RevisionSamplesResponseSchema.parse(
        JSON.parse(rawWithFree),
      );
      expect(bodyWithFree.samples).toHaveLength(3);
      expect(bodyWithFree.samples.every((s) => s.bookId === '01-trial')).toBe(
        true,
      );
      expect(rawWithFree).not.toContain(lockedQuestion.id);
      expect(rawWithFree).not.toContain(lockedQuestion.stem);
      expect(rawWithFree).not.toContain(secretMarker);

      const savedRevisions = await testDb
        .select()
        .from(schema.questionRevision);
      const freeQuestionIds = new Set(
        fixturesQuestions
          .filter((q) => q.bookId === '01-trial')
          .map((q) => q.id),
      );
      const removedFreeRevisions = savedRevisions.filter((r) =>
        freeQuestionIds.has(r.questionId),
      );
      for (const rev of removedFreeRevisions) {
        await testDb
          .delete(schema.questionRevision)
          .where(eq(schema.questionRevision.id, rev.id));
      }

      try {
        const resPaidOnly = await testApp.request('/api/revisions/samples');
        expect(resPaidOnly.status).toBe(200);
        const rawPaidOnly = await resPaidOnly.text();
        const bodyPaidOnly = RevisionSamplesResponseSchema.parse(
          JSON.parse(rawPaidOnly),
        );
        expect(bodyPaidOnly.samples.length).toBeGreaterThan(0);
        expect(
          bodyPaidOnly.samples.some((s) => s.questionId === lockedQuestion.id),
        ).toBe(false);
        expect(rawPaidOnly).not.toContain(lockedQuestion.id);
        expect(rawPaidOnly).not.toContain(lockedQuestion.stem);
        expect(rawPaidOnly).not.toContain(secretMarker);
      } finally {
        if (removedFreeRevisions.length > 0) {
          await testDb
            .insert(schema.questionRevision)
            .values(removedFreeRevisions)
            .onConflictDoNothing();
        }
      }
    } finally {
      await testDb
        .delete(schema.questionRevision)
        .where(eq(schema.questionRevision.id, secretRevisionId));
    }
  });

  it('infers string version query in hc<AppType> and requires matching ETag (no ?version= 304) for paid books', async () => {
    const client = hc<AppType>('http://localhost', {
      fetch: (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => testApp.request(input, init),
    });

    const free304Res = await client.api.books[':bookId'].questions.$get({
      param: { bookId: '01-trial' },
      query: { version: '1' },
    });
    expect(free304Res.status).toBe(304);

    const paidVersionOnlyGuest = await client.api.books[
      ':bookId'
    ].questions.$get({
      param: { bookId: '02-law' },
      query: { version: '1' },
    });
    expect(paidVersionOnlyGuest.status).toBe(200);
    const paidTrialBody = BookQuestionsResponseSchema.parse(
      await paidVersionOnlyGuest.json(),
    );
    expect(paidTrialBody.questions).toHaveLength(PAID_TRIAL_LIMIT);

    const invalidVersionRes = await testApp.request(
      '/api/books/01-trial/questions?version=0',
    );
    expect(invalidVersionRes.status).toBe(400);
    const nonNumericVersionRes = await testApp.request(
      '/api/books/01-trial/questions?version=abc',
    );
    expect(nonNumericVersionRes.status).toBe(400);
  });

  it('does not burn a second unused activation code for an already-entitled user (sequential and concurrent)', async () => {
    const userA = await createAuthenticatedUser('entitled-a@example.com');
    const userB = await createAuthenticatedUser('buyer-b@example.com');
    const userC = await createAuthenticatedUser('concurrent-c@example.com');
    const userD = await createAuthenticatedUser('buyer-d@example.com');

    const outPath = path.join(
      tmpdir(),
      `pr04-no-burn-${process.pid}-${Date.now()}.csv`,
    );
    tempFiles.push(outPath);
    const generated = await generateAndStoreActivationCodes(
      {
        count: 4,
        batch: 'no-burn-batch',
        outPath,
        pepper: testConfig.ACTIVATION_CODE_PEPPER,
      },
      testDb,
    );
    const [code1, code2, code3, code4] = generated.codes;

    const firstRedeem = await testApp.request('/api/unlock/redeem', {
      method: 'POST',
      headers: {
        cookie: userA.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: code1 }),
    });
    expect(firstRedeem.status).toBe(200);
    expect(RedeemCodeResponseSchema.parse(await firstRedeem.json())).toEqual({
      ok: true,
      sku: PHASE1_ENTITLEMENT_SKU,
      entitled: true,
      alreadyRedeemed: false,
    });

    const secondCodeSameUser = await testApp.request('/api/unlock/redeem', {
      method: 'POST',
      headers: {
        cookie: userA.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: code2 }),
    });
    expect(secondCodeSameUser.status).toBe(200);
    expect(
      RedeemCodeResponseSchema.parse(await secondCodeSameUser.json()),
    ).toEqual({
      ok: true,
      sku: PHASE1_ENTITLEMENT_SKU,
      entitled: true,
      alreadyRedeemed: true,
    });

    const code2Hash = hashActivationCode(
      code2!,
      testConfig.ACTIVATION_CODE_PEPPER,
    );
    const [code2Row] = await testDb
      .select()
      .from(schema.activationCode)
      .where(eq(schema.activationCode.codeHash, code2Hash));
    expect(code2Row?.redeemedBy).toBeNull();
    expect(code2Row?.redeemedAt).toBeNull();

    const userBRedeemCode2 = await testApp.request('/api/unlock/redeem', {
      method: 'POST',
      headers: {
        cookie: userB.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: code2 }),
    });
    expect(userBRedeemCode2.status).toBe(200);
    expect(
      RedeemCodeResponseSchema.parse(await userBRedeemCode2.json()),
    ).toEqual({
      ok: true,
      sku: PHASE1_ENTITLEMENT_SKU,
      entitled: true,
      alreadyRedeemed: false,
    });

    const [concRes1, concRes2] = await Promise.all([
      testApp.request('/api/unlock/redeem', {
        method: 'POST',
        headers: {
          cookie: userC.cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: code3 }),
      }),
      testApp.request('/api/unlock/redeem', {
        method: 'POST',
        headers: {
          cookie: userC.cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: code4 }),
      }),
    ]);
    expect(concRes1.status).toBe(200);
    expect(concRes2.status).toBe(200);
    const concBodies = [
      RedeemCodeResponseSchema.parse(await concRes1.json()),
      RedeemCodeResponseSchema.parse(await concRes2.json()),
    ];
    expect(concBodies.filter((b) => !b.alreadyRedeemed)).toHaveLength(1);
    expect(concBodies.filter((b) => b.alreadyRedeemed)).toHaveLength(1);

    const code3Hash = hashActivationCode(
      code3!,
      testConfig.ACTIVATION_CODE_PEPPER,
    );
    const code4Hash = hashActivationCode(
      code4!,
      testConfig.ACTIVATION_CODE_PEPPER,
    );
    const [row3] = await testDb
      .select()
      .from(schema.activationCode)
      .where(eq(schema.activationCode.codeHash, code3Hash));
    const [row4] = await testDb
      .select()
      .from(schema.activationCode)
      .where(eq(schema.activationCode.codeHash, code4Hash));

    const sparedCode = row3?.redeemedBy === null ? code3! : code4!;
    expect([row3?.redeemedBy, row4?.redeemedBy].filter(Boolean)).toEqual([
      userC.userId,
    ]);

    const userDRedeemsSpared = await testApp.request('/api/unlock/redeem', {
      method: 'POST',
      headers: {
        cookie: userD.cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: sparedCode }),
    });
    expect(userDRedeemsSpared.status).toBe(200);
    expect(
      RedeemCodeResponseSchema.parse(await userDRedeemsSpared.json())
        .alreadyRedeemed,
    ).toBe(false);
  });
});
