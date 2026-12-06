import {
  ApiErrorSchema,
  AuthMeResponseSchema,
  AuthOkResponseSchema,
  type EmailCodePurpose,
  LoginRequestSchema,
  RegisterRequestSchema,
  ResetPasswordRequestSchema,
  SendCodeRequestSchema,
  SendCodeResponseSchema,
} from '@changshi/shared/schemas';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { db } from '../db/index.js';
import {
  appUser,
  deviceSession,
  emailCode,
  entitlement,
} from '../db/schema.js';
import { type Env, env } from '../env.js';
import {
  clearSessionCookie,
  EMAIL_CODE_COOLDOWN_SECONDS,
  EMAIL_CODE_MAX_ATTEMPTS,
  EMAIL_CODE_TTL_SECONDS,
  generateSessionToken,
  generateVerificationCode,
  hashPassword,
  hashSessionToken,
  hashVerificationCode,
  normalizeEmail,
  PHASE1_ENTITLEMENT_SKU,
  setSessionCookie,
  toAuthUser,
  verifyHexHashEqual,
  verifyPassword,
} from '../lib/auth.js';
import {
  type SendMailOptions,
  sendVerificationEmail,
} from '../lib/mailer.js';
import {
  type AuthRateLimiter,
  defaultAuthRateLimiter,
} from '../lib/rate-limit.js';
import {
  type AppEnv,
  createOptionalSessionMiddleware,
  type Database,
} from '../middleware/session.js';

export interface AuthRoutesDeps {
  readonly db?: Database;
  readonly config?: Env;
  readonly rateLimiter?: AuthRateLimiter;
  readonly now?: () => Date;
  readonly mailOptions?: SendMailOptions;
}

const sendCodeRoute = createRoute({
  method: 'post',
  path: '/send-code',
  tags: ['Auth'],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: SendCodeRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Verification code sent',
      content: {
        'application/json': {
          schema: SendCodeResponseSchema,
        },
      },
    },
    400: {
      description: 'Invalid request',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Account not found for password reset',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    409: {
      description: 'Email already registered',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limited',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    503: {
      description: 'Email delivery failed',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

const registerRoute = createRoute({
  method: 'post',
  path: '/register',
  tags: ['Auth'],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: RegisterRequestSchema,
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Account created and session cookie issued',
      content: {
        'application/json': {
          schema: AuthOkResponseSchema,
        },
      },
    },
    400: {
      description: 'Invalid request or verification code',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    409: {
      description: 'Email already registered',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

const loginRoute = createRoute({
  method: 'post',
  path: '/login',
  tags: ['Auth'],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: LoginRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Authenticated and session cookie issued',
      content: {
        'application/json': {
          schema: AuthOkResponseSchema,
        },
      },
    },
    400: {
      description: 'Invalid request',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: {
      description: 'Invalid email or password',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Too many failed login attempts',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

const logoutRoute = createRoute({
  method: 'post',
  path: '/logout',
  tags: ['Auth'],
  responses: {
    200: {
      description: 'Session revoked and cookie cleared',
      content: {
        'application/json': {
          schema: AuthOkResponseSchema,
        },
      },
    },
  },
});

const resetPasswordRoute = createRoute({
  method: 'post',
  path: '/reset-password',
  tags: ['Auth'],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: ResetPasswordRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Password updated and all sessions invalidated',
      content: {
        'application/json': {
          schema: AuthOkResponseSchema,
        },
      },
    },
    400: {
      description: 'Invalid request or verification code',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

const meRoute = createRoute({
  method: 'get',
  path: '/me',
  tags: ['Auth'],
  responses: {
    200: {
      description: 'Current authenticated user or null',
      content: {
        'application/json': {
          schema: AuthMeResponseSchema,
        },
      },
    },
  },
});

function getClientIp(c: Context): string {
  const forwardedFor = c.req.header('x-forwarded-for');
  if (forwardedFor) {
    const firstIp = forwardedFor.split(',')[0]?.trim();
    if (firstIp) {
      return firstIp;
    }
  }
  const realIp = c.req.header('x-real-ip')?.trim();
  if (realIp) {
    return realIp;
  }
  return 'local';
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const record = error as { code?: unknown; cause?: { code?: unknown } };
  return record.code === '23505' || record.cause?.code === '23505';
}

type CodeVerifyResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string; readonly message: string };

async function verifyEmailCode(
  database: Database,
  email: string,
  purpose: EmailCodePurpose,
  code: string,
  now: Date,
  secret: string,
): Promise<CodeVerifyResult> {
  const rows = await database
    .select()
    .from(emailCode)
    .where(and(eq(emailCode.email, email), eq(emailCode.purpose, purpose)))
    .orderBy(desc(emailCode.createdAt), desc(emailCode.id))
    .limit(1);

  const latest = rows[0];
  if (!latest) {
    return {
      ok: false,
      error: 'INVALID_CODE',
      message: '验证码无效或已过期',
    };
  }

  if (latest.expiresAt.getTime() <= now.getTime()) {
    return {
      ok: false,
      error: 'CODE_EXPIRED',
      message: '验证码已过期，请重新获取',
    };
  }

  if (latest.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
    return {
      ok: false,
      error: 'CODE_TOO_MANY_ATTEMPTS',
      message: '验证码错误次数过多，请重新获取',
    };
  }

  const candidateHash = hashVerificationCode(email, purpose, code, secret);
  if (!verifyHexHashEqual(latest.codeHash, candidateHash)) {
    const updated = await database
      .update(emailCode)
      .set({ attempts: sql`${emailCode.attempts} + 1` })
      .where(eq(emailCode.id, latest.id))
      .returning({ attempts: emailCode.attempts });

    const attemptCount = updated[0]?.attempts ?? latest.attempts + 1;
    if (attemptCount >= EMAIL_CODE_MAX_ATTEMPTS) {
      return {
        ok: false,
        error: 'CODE_TOO_MANY_ATTEMPTS',
        message: '验证码错误次数过多，请重新获取',
      };
    }

    return {
      ok: false,
      error: 'INVALID_CODE',
      message: '验证码错误',
    };
  }

  return { ok: true };
}

export function createAuthRoutes(deps: AuthRoutesDeps = {}) {
  const database = deps.db ?? db;
  const config = deps.config ?? env;
  const rateLimiter = deps.rateLimiter ?? defaultAuthRateLimiter;
  const getNow = deps.now ?? (() => new Date());
  const sessionMiddleware = createOptionalSessionMiddleware({
    db: database,
    config,
    now: getNow,
  });

  const router = new OpenAPIHono<AppEnv>({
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

  router.use('/me', sessionMiddleware);

  return router
    .openapi(sendCodeRoute, async (c) => {
      const body = c.req.valid('json');
      const email = normalizeEmail(body.email);
      const now = getNow();

      const existing = await database
        .select({ id: appUser.id })
        .from(appUser)
        .where(eq(appUser.email, email))
        .limit(1);

      if (body.purpose === 'register' && existing[0]) {
        return c.json(
          {
            error: 'EMAIL_ALREADY_REGISTERED',
            message: '该邮箱已注册，请直接登录',
          },
          409,
        );
      }

      if (body.purpose === 'reset' && !existing[0]) {
        return c.json(
          {
            error: 'ACCOUNT_NOT_FOUND',
            message: '该邮箱尚未注册',
          },
          404,
        );
      }

      const limit = rateLimiter.checkSendCode(email, now.getTime());
      if (!limit.allowed) {
        c.header('Retry-After', String(limit.retryAfterSeconds));
        return c.json(
          {
            error: 'RATE_LIMITED',
            message: '验证码发送过于频繁，请稍后再试',
          },
          429,
        );
      }

      const code = generateVerificationCode();
      const codeHash = hashVerificationCode(
        email,
        body.purpose,
        code,
        config.SESSION_SECRET,
      );
      const expiresAt = new Date(
        now.getTime() + EMAIL_CODE_TTL_SECONDS * 1000,
      );

      const inserted = await database
        .insert(emailCode)
        .values({
          email,
          purpose: body.purpose,
          codeHash,
          attempts: 0,
          expiresAt,
          createdAt: now,
        })
        .returning({ id: emailCode.id });

      const insertedId = inserted[0]?.id;

      try {
        await sendVerificationEmail(
          {
            to: email,
            purpose: body.purpose,
            code,
            expiresInMinutes: EMAIL_CODE_TTL_SECONDS / 60,
          },
          {
            config,
            fetchImpl: deps.mailOptions?.fetchImpl,
          },
        );
      } catch {
        if (insertedId) {
          await database.delete(emailCode).where(eq(emailCode.id, insertedId));
        }
        return c.json(
          {
            error: 'EMAIL_SEND_FAILED',
            message: '验证码发送失败，请稍后重试',
          },
          503,
        );
      }

      rateLimiter.recordSendCode(email, now.getTime());

      return c.json(
        {
          ok: true as const,
          cooldownSeconds: EMAIL_CODE_COOLDOWN_SECONDS,
          expiresInSeconds: EMAIL_CODE_TTL_SECONDS,
        },
        200,
      );
    })
    .openapi(registerRoute, async (c) => {
      const body = c.req.valid('json');
      const email = normalizeEmail(body.email);
      const now = getNow();

      const existing = await database
        .select({ id: appUser.id })
        .from(appUser)
        .where(eq(appUser.email, email))
        .limit(1);

      if (existing[0]) {
        return c.json(
          {
            error: 'EMAIL_ALREADY_REGISTERED',
            message: '该邮箱已注册，请直接登录',
          },
          409,
        );
      }

      const codeCheck = await verifyEmailCode(
        database,
        email,
        'register',
        body.code,
        now,
        config.SESSION_SECRET,
      );
      if (!codeCheck.ok) {
        return c.json(
          {
            error: codeCheck.error,
            message: codeCheck.message,
          },
          400,
        );
      }

      const passwordHash = await hashPassword(body.password);
      const sessionToken = generateSessionToken();
      const tokenHash = hashSessionToken(sessionToken, config.SESSION_SECRET);

      let createdUser:
        | { id: string; email: string; createdAt: Date }
        | undefined;
      try {
        createdUser = await database.transaction(async (tx) => {
          const insertedUsers = await tx
            .insert(appUser)
            .values({
              email,
              passwordHash,
              emailVerifiedAt: now,
              createdAt: now,
            })
            .returning({
              id: appUser.id,
              email: appUser.email,
              createdAt: appUser.createdAt,
            });

          const user = insertedUsers[0];
          if (!user) {
            throw new Error('Failed to create user');
          }

          await tx
            .delete(emailCode)
            .where(
              and(eq(emailCode.email, email), eq(emailCode.purpose, 'register')),
            );

          await tx.insert(deviceSession).values({
            userId: user.id,
            tokenHash,
            lastSeenAt: now,
          });

          return user;
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          return c.json(
            {
              error: 'EMAIL_ALREADY_REGISTERED',
              message: '该邮箱已注册，请直接登录',
            },
            409,
          );
        }
        throw error;
      }

      setSessionCookie(c, sessionToken, config);

      return c.json(
        {
          ok: true as const,
          user: toAuthUser(createdUser, false),
        },
        201,
      );
    })
    .openapi(loginRoute, async (c) => {
      const body = c.req.valid('json');
      const email = normalizeEmail(body.email);
      const clientIp = getClientIp(c);
      const now = getNow();

      const limit = rateLimiter.checkLoginAttempt(
        email,
        clientIp,
        now.getTime(),
      );
      if (!limit.allowed) {
        c.header('Retry-After', String(limit.retryAfterSeconds));
        return c.json(
          {
            error: 'RATE_LIMITED',
            message: '登录尝试过于频繁，请稍后再试',
          },
          429,
        );
      }

      const rows = await database
        .select({
          id: appUser.id,
          email: appUser.email,
          passwordHash: appUser.passwordHash,
          createdAt: appUser.createdAt,
          entitlementSku: entitlement.sku,
        })
        .from(appUser)
        .leftJoin(
          entitlement,
          and(
            eq(entitlement.userId, appUser.id),
            eq(entitlement.sku, PHASE1_ENTITLEMENT_SKU),
          ),
        )
        .where(eq(appUser.email, email))
        .limit(1);

      const row = rows[0];
      const passwordValid = row
        ? await verifyPassword(row.passwordHash, body.password)
        : false;

      if (!row || !passwordValid) {
        rateLimiter.recordLoginFailure(email, clientIp, now.getTime());
        return c.json(
          {
            error: 'INVALID_CREDENTIALS',
            message: '邮箱或密码错误',
          },
          401,
        );
      }

      rateLimiter.resetLoginFailures(email, clientIp);

      const sessionToken = generateSessionToken();
      const tokenHash = hashSessionToken(sessionToken, config.SESSION_SECRET);

      await database.insert(deviceSession).values({
        userId: row.id,
        tokenHash,
        lastSeenAt: now,
      });

      setSessionCookie(c, sessionToken, config);

      return c.json(
        {
          ok: true as const,
          user: toAuthUser(
            {
              id: row.id,
              email: row.email,
              createdAt: row.createdAt,
            },
            row.entitlementSku !== null,
          ),
        },
        200,
      );
    })
    .openapi(logoutRoute, async (c) => {
      const rawToken = getCookie(c, config.SESSION_COOKIE_NAME);
      if (rawToken) {
        const tokenHash = hashSessionToken(rawToken, config.SESSION_SECRET);
        await database
          .delete(deviceSession)
          .where(eq(deviceSession.tokenHash, tokenHash));
      }
      clearSessionCookie(c, config);
      return c.json({ ok: true as const }, 200);
    })
    .openapi(resetPasswordRoute, async (c) => {
      const body = c.req.valid('json');
      const email = normalizeEmail(body.email);
      const now = getNow();

      const existing = await database
        .select({ id: appUser.id })
        .from(appUser)
        .where(eq(appUser.email, email))
        .limit(1);

      const user = existing[0];
      if (!user) {
        return c.json(
          {
            error: 'INVALID_CODE',
            message: '验证码无效或已过期',
          },
          400,
        );
      }

      const codeCheck = await verifyEmailCode(
        database,
        email,
        'reset',
        body.code,
        now,
        config.SESSION_SECRET,
      );
      if (!codeCheck.ok) {
        return c.json(
          {
            error: codeCheck.error,
            message: codeCheck.message,
          },
          400,
        );
      }

      const passwordHash = await hashPassword(body.newPassword);

      await database.transaction(async (tx) => {
        await tx
          .update(appUser)
          .set({ passwordHash })
          .where(eq(appUser.id, user.id));

        await tx
          .delete(deviceSession)
          .where(eq(deviceSession.userId, user.id));

        await tx
          .delete(emailCode)
          .where(
            and(eq(emailCode.email, email), eq(emailCode.purpose, 'reset')),
          );
      });

      clearSessionCookie(c, config);

      return c.json({ ok: true as const }, 200);
    })
    .openapi(meRoute, (c) => {
      return c.json({ user: c.get('sessionUser') }, 200);
    });
}

export const authRoutes = createAuthRoutes();
