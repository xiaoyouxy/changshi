import path from 'node:path';
import {
  ApiErrorSchema,
  AuthMeResponseSchema,
  AuthOkResponseSchema,
  SendCodeResponseSchema,
} from '@changshi/shared/schemas';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { Hono } from 'hono';
import postgres from 'postgres';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { createApp } from '../src/app.js';
import * as schema from '../src/db/schema.js';
import { parseEnv } from '../src/env.js';
import {
  hashPassword,
  hashSessionToken,
  hashVerificationCode,
  maskEmail,
  normalizeEmail,
  PHASE1_ENTITLEMENT_SKU,
  verifyHexHashEqual,
  verifyPassword,
} from '../src/lib/auth.js';
import {
  clearMailerListeners,
  registerMailerListener,
  sendVerificationEmail,
  type VerificationEmailMessage,
} from '../src/lib/mailer.js';
import { AuthRateLimiter } from '../src/lib/rate-limit.js';
import {
  type AppEnv,
  createOptionalSessionMiddleware,
  createRequireAuthMiddleware,
  type Database,
} from '../src/middleware/session.js';

function buildAdminDatabaseUrl(baseUrl: string): {
  readonly adminUrl: string;
  readonly baseParsed: URL;
} {
  const parsed = new URL(baseUrl);
  const admin = new URL(parsed.toString());
  admin.pathname = '/postgres';
  return { adminUrl: admin.toString(), baseParsed: parsed };
}

function extractCookiePair(setCookieHeader: string | null): string {
  expect(setCookieHeader).toBeTruthy();
  const firstSegment = setCookieHeader?.split(';')[0] ?? '';
  expect(firstSegment).toContain('=');
  return firstSegment;
}

describe('auth helpers & mailer', () => {
  it('hashes passwords with argon2id and verifies matching/non-matching inputs', async () => {
    const hash = await hashPassword('secret-pass-2026');

    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(hash).not.toContain('secret-pass-2026');
    expect(await verifyPassword(hash, 'secret-pass-2026')).toBe(true);
    expect(await verifyPassword(hash, 'wrong-password')).toBe(false);
    expect(await verifyPassword('not-a-valid-hash', 'secret-pass-2026')).toBe(
      false,
    );
  });

  it('normalizes and masks emails and hashes codes/tokens without plaintext', () => {
    expect(normalizeEmail('  Alice@Example.COM ')).toBe('alice@example.com');
    expect(maskEmail('alice@example.com')).toBe('al***@example.com');
    expect(maskEmail('ab@example.com')).toBe('a***@example.com');
    expect(maskEmail('a@example.com')).toBe('a***@example.com');

    const codeHash = hashVerificationCode(
      'Alice@Example.com',
      'register',
      '123456',
      'unit-test-secret',
    );
    const sameHash = hashVerificationCode(
      'alice@example.com',
      'register',
      '123456',
      'unit-test-secret',
    );
    const otherPurposeHash = hashVerificationCode(
      'alice@example.com',
      'reset',
      '123456',
      'unit-test-secret',
    );
    expect(codeHash).not.toContain('123456');
    expect(verifyHexHashEqual(codeHash, sameHash)).toBe(true);
    expect(verifyHexHashEqual(codeHash, otherPurposeHash)).toBe(false);

    const tokenHash = hashSessionToken('raw-session-token', 'unit-test-secret');
    expect(tokenHash).not.toContain('raw-session-token');
    expect(tokenHash).toHaveLength(64);
  });

  it('sends email via Resend HTTP API when EMAIL_PROVIDER=resend', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 }),
    );

    await sendVerificationEmail(
      {
        to: 'user@example.com',
        purpose: 'reset',
        code: '654321',
        expiresInMinutes: 10,
      },
      {
        config: {
          EMAIL_PROVIDER: 'resend',
          RESEND_API_KEY: 're_test_key',
          EMAIL_FROM: '常识校本 <noreply@example.com>',
        },
        fetchImpl: mockFetch,
      },
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] ?? [];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      Authorization: 'Bearer re_test_key',
      'Content-Type': 'application/json',
    });
    const payload = JSON.parse(String(init?.body)) as {
      from: string;
      to: string[];
      subject: string;
      text: string;
    };
    expect(payload.to).toEqual(['user@example.com']);
    expect(payload.text).toContain('654321');
  });

  it('validates SMTP env requirements and sends email via SMTP transport', async () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'test',
        EMAIL_PROVIDER: 'smtp',
      }),
    ).toThrow(/SMTP_HOST/);

    const parsed = parseEnv({
      NODE_ENV: 'test',
      EMAIL_PROVIDER: 'smtp',
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '465',
      SMTP_USER: 'demo@gmail.com',
      SMTP_PASS: 'abcdefghijklmnop',
      EMAIL_FROM: '常识校本 <demo@gmail.com>',
    });
    expect(parsed.SMTP_SECURE).toBe(true);

    const parsedStartTls = parseEnv({
      NODE_ENV: 'test',
      EMAIL_PROVIDER: 'smtp',
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '587',
      SMTP_USER: 'demo@gmail.com',
      SMTP_PASS: 'abcdefghijklmnop',
    });
    expect(parsedStartTls.SMTP_SECURE).toBe(false);

    const sendMail = vi.fn().mockResolvedValue({ messageId: 'smtp-1' });
    const close = vi.fn();

    await sendVerificationEmail(
      {
        to: 'candidate@example.com',
        purpose: 'register',
        code: '135790',
        expiresInMinutes: 10,
      },
      {
        config: parsed,
        smtpTransport: { sendMail, close },
      },
    );

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledWith({
      from: '常识校本 <demo@gmail.com>',
      to: 'candidate@example.com',
      subject: '常识校本注册验证码',
      text: expect.stringContaining('135790'),
    });
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('auth HTTP routes, session middleware, and rate limits', () => {
  const testDbName = `changshi_test_auth_${process.pid}_${Date.now()}`;
  const baseDatabaseUrl =
    process.env.DATABASE_URL ?? 'postgres://localhost:5432/changshi_xiaoben';
  const { adminUrl, baseParsed } = buildAdminDatabaseUrl(baseDatabaseUrl);
  const testDbUrl = new URL(baseParsed.toString());
  testDbUrl.pathname = `/${testDbName}`;

  let testSql: ReturnType<typeof postgres>;
  let testDb: Database;
  let rateLimiter: AuthRateLimiter;
  let nowMs: number;
  let sentEmails: VerificationEmailMessage[];
  let unsubscribeMailer: (() => void) | undefined;

  const testConfig = parseEnv({
    NODE_ENV: 'test',
    DATABASE_URL: testDbUrl.toString(),
    SESSION_SECRET: 'test-session-secret-key-for-pr03-auth-suite',
    SESSION_COOKIE_NAME: 'cs_session',
    SESSION_TTL_DAYS: '30',
    EMAIL_PROVIDER: 'console',
  });

  function buildTestApp() {
    return createApp({
      auth: {
        db: testDb,
        config: testConfig,
        rateLimiter,
        now: () => new Date(nowMs),
      },
    });
  }

  beforeAll(async () => {
    const adminSql = postgres(adminUrl, { max: 1 });
    try {
      await adminSql.unsafe(`CREATE DATABASE "${testDbName}"`);
    } finally {
      await adminSql.end({ timeout: 5 });
    }

    testSql = postgres(testDbUrl.toString(), { max: 5 });
    testDb = drizzle(testSql, { schema });

    const migrationsFolder = path.resolve(import.meta.dirname, '../drizzle');
    await migrate(testDb, { migrationsFolder });
  });

  afterAll(async () => {
    if (testSql) {
      await testSql.end({ timeout: 5 });
    }
    const adminSql = postgres(adminUrl, { max: 1 });
    try {
      await adminSql.unsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${testDbName}' AND pid <> pg_backend_pid()`,
      );
      await adminSql.unsafe(`DROP DATABASE IF EXISTS "${testDbName}"`);
    } finally {
      await adminSql.end({ timeout: 5 });
    }
  });

  beforeEach(() => {
    nowMs = Date.parse('2026-12-07T08:00:00.000Z');
    rateLimiter = new AuthRateLimiter();
    sentEmails = [];
    clearMailerListeners();
    unsubscribeMailer = registerMailerListener((msg) => {
      sentEmails.push(msg);
    });
  });

  afterEach(() => {
    unsubscribeMailer?.();
    clearMailerListeners();
  });

  it('runs full lifecycle: send-code -> register -> me -> logout -> login -> reset-password invalidates old cookies', async () => {
    const app = buildTestApp();
    const email = 'lifecycle@example.com';

    const sendRes = await app.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'Lifecycle@Example.com', purpose: 'register' }),
    });
    expect(sendRes.status).toBe(200);
    const sendBody = SendCodeResponseSchema.parse(await sendRes.json());
    expect(sendBody.cooldownSeconds).toBe(60);
    expect(sendBody.expiresInSeconds).toBe(600);
    expect(sentEmails).toHaveLength(1);
    const registerCode = sentEmails[0]?.code ?? '';
    expect(registerCode).toMatch(/^\d{6}$/);

    const storedCodes = await testDb
      .select()
      .from(schema.emailCode)
      .where(eq(schema.emailCode.email, email));
    expect(storedCodes).toHaveLength(1);
    expect(storedCodes[0]?.codeHash).not.toBe(registerCode);
    expect(storedCodes[0]?.codeHash).not.toContain(registerCode);

    const registerRes = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email,
        password: 'Password123!',
        code: registerCode,
      }),
    });
    expect(registerRes.status).toBe(201);
    const setCookie = registerRes.headers.get('set-cookie');
    expect(setCookie).toContain('cs_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');

    const registerBody = AuthOkResponseSchema.parse(await registerRes.json());
    expect(registerBody.user?.email).toBe(email);
    expect(registerBody.user?.maskedEmail).toBe('li***@example.com');
    expect(registerBody.user?.entitled).toBe(false);

    const storedUsers = await testDb
      .select()
      .from(schema.appUser)
      .where(eq(schema.appUser.email, email));
    expect(storedUsers).toHaveLength(1);
    expect(storedUsers[0]?.passwordHash.startsWith('$argon2id$')).toBe(true);

    const cookie1 = extractCookiePair(setCookie);
    const meRes = await app.request('/api/auth/me', {
      headers: { cookie: cookie1 },
    });
    expect(meRes.status).toBe(200);
    const meBody = AuthMeResponseSchema.parse(await meRes.json());
    expect(meBody.user?.id).toBe(registerBody.user?.id);
    expect(meBody.user?.entitled).toBe(false);

    await testDb.insert(schema.entitlement).values({
      userId: registerBody.user!.id,
      sku: PHASE1_ENTITLEMENT_SKU,
    });
    const meEntitledRes = await app.request('/api/auth/me', {
      headers: { cookie: cookie1 },
    });
    const meEntitledBody = AuthMeResponseSchema.parse(
      await meEntitledRes.json(),
    );
    expect(meEntitledBody.user?.entitled).toBe(true);

    const logoutRes = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: { cookie: cookie1 },
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');

    const meAfterLogout = await app.request('/api/auth/me', {
      headers: { cookie: cookie1 },
    });
    expect(AuthMeResponseSchema.parse(await meAfterLogout.json()).user).toBeNull();

    const loginResA = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'Password123!' }),
    });
    expect(loginResA.status).toBe(200);
    const cookieA = extractCookiePair(loginResA.headers.get('set-cookie'));

    const loginResB = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'Password123!' }),
    });
    expect(loginResB.status).toBe(200);
    const cookieB = extractCookiePair(loginResB.headers.get('set-cookie'));

    nowMs += 61_000;
    const resetSendRes = await app.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, purpose: 'reset' }),
    });
    expect(resetSendRes.status).toBe(200);
    const resetCode = sentEmails[1]?.code ?? '';

    const resetRes = await app.request('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        email,
        code: resetCode,
        newPassword: 'NewPassword456!',
      }),
    });
    expect(resetRes.status).toBe(200);

    const meWithOldA = await app.request('/api/auth/me', {
      headers: { cookie: cookieA },
    });
    const meWithOldB = await app.request('/api/auth/me', {
      headers: { cookie: cookieB },
    });
    expect(AuthMeResponseSchema.parse(await meWithOldA.json()).user).toBeNull();
    expect(AuthMeResponseSchema.parse(await meWithOldB.json()).user).toBeNull();

    const oldPasswordLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'Password123!' }),
    });
    expect(oldPasswordLogin.status).toBe(401);

    const newPasswordLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'NewPassword456!' }),
    });
    expect(newPasswordLogin.status).toBe(200);

    const duplicateSend = await app.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, purpose: 'register' }),
    });
    expect(duplicateSend.status).toBe(409);
    expect(ApiErrorSchema.parse(await duplicateSend.json()).error).toBe(
      'EMAIL_ALREADY_REGISTERED',
    );
  });

  it('enforces 60s send-code cooldown and 10/day send-code cap with 429 and Retry-After', async () => {
    const app = buildTestApp();
    const email = 'cooldown@example.com';

    const first = await app.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, purpose: 'register' }),
    });
    expect(first.status).toBe(200);

    nowMs += 30_000;
    const tooSoon = await app.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, purpose: 'register' }),
    });
    expect(tooSoon.status).toBe(429);
    expect(Number(tooSoon.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(ApiErrorSchema.parse(await tooSoon.json()).error).toBe('RATE_LIMITED');

    for (let i = 1; i < 10; i += 1) {
      nowMs += 61_000;
      const res = await app.request('/api/auth/send-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, purpose: 'register' }),
      });
      expect(res.status).toBe(200);
    }

    nowMs += 61_000;
    const eleventh = await app.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, purpose: 'register' }),
    });
    expect(eleventh.status).toBe(429);
    expect(Number(eleventh.headers.get('retry-after'))).toBeGreaterThan(60);
    expect(ApiErrorSchema.parse(await eleventh.json()).error).toBe('RATE_LIMITED');
  });

  it('rejects expired verification codes and locks out after 5 wrong code attempts', async () => {
    const app = buildTestApp();

    const expiredEmail = 'expired@example.com';
    await app.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: expiredEmail, purpose: 'register' }),
    });
    const expiredCode = sentEmails[0]?.code ?? '';
    nowMs += 10 * 60_000 + 1;

    const expiredRes = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: expiredEmail,
        password: 'Password123!',
        code: expiredCode,
      }),
    });
    expect(expiredRes.status).toBe(400);
    expect(ApiErrorSchema.parse(await expiredRes.json()).error).toBe(
      'CODE_EXPIRED',
    );

    const bruteEmail = 'attempts@example.com';
    await app.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: bruteEmail, purpose: 'register' }),
    });
    const realCode = sentEmails[1]?.code ?? '';
    const wrongCode = realCode === '000000' ? '111111' : '000000';

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const res = await app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: bruteEmail,
          password: 'Password123!',
          code: wrongCode,
        }),
      });
      expect(res.status).toBe(400);
      const parsed = ApiErrorSchema.parse(await res.json());
      expect(parsed.error).toBe(
        attempt < 5 ? 'INVALID_CODE' : 'CODE_TOO_MANY_ATTEMPTS',
      );
    }

    const sixthWithRealCode = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: bruteEmail,
        password: 'Password123!',
        code: realCode,
      }),
    });
    expect(sixthWithRealCode.status).toBe(400);
    expect(ApiErrorSchema.parse(await sixthWithRealCode.json()).error).toBe(
      'CODE_TOO_MANY_ATTEMPTS',
    );
  });

  it('returns 429 on 11th failed login even when rotating X-Forwarded-For while isolating other emails', async () => {
    const app = buildTestApp();
    const email = 'bruteforce@example.com';
    const otherEmail = 'other-user@example.com';

    for (const target of [email, otherEmail]) {
      await app.request('/api/auth/send-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: target, purpose: 'register' }),
      });
      const code = sentEmails[sentEmails.length - 1]?.code ?? '';
      const reg = await app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: target,
          password: 'CorrectPassword1!',
          code,
        }),
      });
      expect(reg.status).toBe(201);
    }

    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const res = await app.request('/api/auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': `203.0.113.${attempt}`,
        },
        body: JSON.stringify({ email, password: 'WrongPassword!' }),
      });
      expect(res.status).toBe(401);
    }

    const eleventhSpoofedIp = await app.request('/api/auth/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.99',
      },
      body: JSON.stringify({ email, password: 'CorrectPassword1!' }),
    });
    expect(eleventhSpoofedIp.status).toBe(429);
    expect(
      Number(eleventhSpoofedIp.headers.get('retry-after')),
    ).toBeGreaterThanOrEqual(1);
    expect(ApiErrorSchema.parse(await eleventhSpoofedIp.json()).error).toBe(
      'RATE_LIMITED',
    );

    const otherUserLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.99',
      },
      body: JSON.stringify({
        email: otherEmail,
        password: 'CorrectPassword1!',
      }),
    });
    expect(otherUserLogin.status).toBe(200);
  });

  it('prevents concurrent send-code race, concurrent login burst race, OTP 5-attempt race, and concurrent reset-password reuse', async () => {
    const app = buildTestApp();
    const burstEmail = 'send-burst@example.com';

    const sendBurst = await Promise.all(
      Array.from({ length: 12 }, () =>
        app.request('/api/auth/send-code', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: burstEmail, purpose: 'register' }),
        }),
      ),
    );
    const send200 = sendBurst.filter((r) => r.status === 200);
    const send429 = sendBurst.filter((r) => r.status === 429);
    expect(send200).toHaveLength(1);
    expect(send429).toHaveLength(11);
    expect(sentEmails).toHaveLength(1);

    const storedBurstCodes = await testDb
      .select()
      .from(schema.emailCode)
      .where(eq(schema.emailCode.email, burstEmail));
    expect(storedBurstCodes).toHaveLength(1);

    const realRegisterCode = sentEmails[0]?.code ?? '';
    const wrongRegisterCode = realRegisterCode === '000000' ? '111111' : '000000';

    const wrongCodeBurst = await Promise.all(
      Array.from({ length: 15 }, () =>
        app.request('/api/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: burstEmail,
            password: 'Password123!',
            code: wrongRegisterCode,
          }),
        }),
      ),
    );
    for (const res of wrongCodeBurst) {
      expect(res.status).toBe(400);
    }

    const afterWrongBurstCodes = await testDb
      .select()
      .from(schema.emailCode)
      .where(eq(schema.emailCode.email, burstEmail));
    expect(afterWrongBurstCodes).toHaveLength(1);
    expect(afterWrongBurstCodes[0]?.attempts).toBe(5);

    const validAfterLockout = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: burstEmail,
        password: 'Password123!',
        code: realRegisterCode,
      }),
    });
    expect(validAfterLockout.status).toBe(400);
    expect(ApiErrorSchema.parse(await validAfterLockout.json()).error).toBe(
      'CODE_TOO_MANY_ATTEMPTS',
    );

    nowMs += 61_000;
    const freshSend = await app.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: burstEmail, purpose: 'register' }),
    });
    expect(freshSend.status).toBe(200);
    const freshCode = sentEmails[sentEmails.length - 1]?.code ?? '';

    const regOk = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: burstEmail,
        password: 'InitialPassword1!',
        code: freshCode,
      }),
    });
    expect(regOk.status).toBe(201);

    const loginBurst = await Promise.all(
      Array.from({ length: 15 }, (_, idx) =>
        app.request('/api/auth/login', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': `198.51.100.${idx + 1}`,
          },
          body: JSON.stringify({
            email: burstEmail,
            password: 'WrongPassword!',
          }),
        }),
      ),
    );
    const login401 = loginBurst.filter((r) => r.status === 401);
    const login429 = loginBurst.filter((r) => r.status === 429);
    expect(login401).toHaveLength(10);
    expect(login429).toHaveLength(5);

    nowMs += 61_000;
    const resetSend = await app.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: burstEmail, purpose: 'reset' }),
    });
    expect(resetSend.status).toBe(200);
    const resetCode = sentEmails[sentEmails.length - 1]?.code ?? '';

    const resetBurst = await Promise.all(
      [1, 2, 3].map((n) =>
        app.request('/api/auth/reset-password', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: burstEmail,
            code: resetCode,
            newPassword: `ResetPass${n}234!`,
          }),
        }),
      ),
    );
    const reset200 = resetBurst.filter((r) => r.status === 200);
    const reset400 = resetBurst.filter((r) => r.status === 400);
    expect(reset200).toHaveLength(1);
    expect(reset400).toHaveLength(2);
    for (const failed of reset400) {
      expect(ApiErrorSchema.parse(await failed.json()).error).toBe(
        'INVALID_CODE',
      );
    }

    const failingMailConfig = parseEnv({
      NODE_ENV: 'test',
      DATABASE_URL: testDbUrl.toString(),
      SESSION_SECRET: 'test-session-secret-key-for-pr03-auth-suite',
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 're_test_key',
      EMAIL_FROM: '常识校本 <noreply@example.com>',
    });
    let shouldFail = true;
    const retryableApp = createApp({
      auth: {
        db: testDb,
        config: failingMailConfig,
        rateLimiter,
        now: () => new Date(nowMs),
        mailOptions: {
          fetchImpl: async () => {
            if (shouldFail) {
              return new Response('upstream error', { status: 500 });
            }
            return new Response(JSON.stringify({ id: 'msg_ok' }), {
              status: 200,
            });
          },
        },
      },
    });
    const rollbackEmail = 'rollback-mail@example.com';
    const failedDelivery = await retryableApp.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: rollbackEmail, purpose: 'register' }),
    });
    expect(failedDelivery.status).toBe(503);

    shouldFail = false;
    const immediateRetry = await retryableApp.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: rollbackEmail, purpose: 'register' }),
    });
    expect(immediateRetry.status).toBe(200);
  });

  it('supports optionalSessionMiddleware, requireAuthMiddleware, session TTL expiry, and OpenAPI schema', async () => {
    const app = buildTestApp();
    const email = 'middleware@example.com';

    await app.request('/api/auth/send-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, purpose: 'register' }),
    });
    const code = sentEmails[0]?.code ?? '';
    const reg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'Password123!', code }),
    });
    const cookie = extractCookiePair(reg.headers.get('set-cookie'));

    const guarded = new Hono<AppEnv>();
    const optionalMw = createOptionalSessionMiddleware({
      db: testDb,
      config: testConfig,
      now: () => new Date(nowMs),
    });
    const requireMw = createRequireAuthMiddleware({
      db: testDb,
      config: testConfig,
      now: () => new Date(nowMs),
    });
    guarded.get('/protected', optionalMw, requireMw, (c) => {
      return c.json({ userId: c.get('sessionUser')?.id ?? null }, 200);
    });

    const unauth = await guarded.request('/protected');
    expect(unauth.status).toBe(401);
    expect(ApiErrorSchema.parse(await unauth.json()).error).toBe('UNAUTHORIZED');

    const authed = await guarded.request('/protected', {
      headers: { cookie },
    });
    expect(authed.status).toBe(200);

    nowMs += 31 * 86_400_000;
    const expired = await guarded.request('/protected', {
      headers: { cookie },
    });
    expect(expired.status).toBe(401);

    const openApiRes = await app.request('/api/openapi.json');
    expect(openApiRes.status).toBe(200);
    const doc = (await openApiRes.json()) as {
      paths?: Record<string, Record<string, unknown>>;
    };
    expect(doc.paths?.['/api/auth/send-code']?.post).toBeDefined();
    expect(doc.paths?.['/api/auth/register']?.post).toBeDefined();
    expect(doc.paths?.['/api/auth/login']?.post).toBeDefined();
    expect(doc.paths?.['/api/auth/logout']?.post).toBeDefined();
    expect(doc.paths?.['/api/auth/reset-password']?.post).toBeDefined();
    expect(doc.paths?.['/api/auth/me']?.get).toBeDefined();
  });
});
