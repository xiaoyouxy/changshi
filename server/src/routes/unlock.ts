import {
  ApiErrorSchema,
  RedeemCodeRequestSchema,
  RedeemCodeResponseSchema,
  UnlockConfigResponseSchema,
} from '@changshi/shared/schemas';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { activationCode, entitlement } from '../db/schema.js';
import { type Env, env } from '../env.js';
import {
  hashActivationCode,
  isValidActivationCode,
} from '../lib/activation-codes.js';
import { PHASE1_ENTITLEMENT_SKU } from '../lib/auth.js';
import {
  type RateLimitResult,
  SlidingWindowRateLimiter,
} from '../lib/rate-limit.js';
import {
  type AppEnv,
  createOptionalSessionMiddleware,
  createRequireAuthMiddleware,
  type Database,
} from '../middleware/session.js';

export const REDEEM_MAX_ATTEMPTS = 10;
export const REDEEM_WINDOW_SECONDS = 3_600;

export class UnlockRateLimiter {
  private readonly redeemAttempts = new SlidingWindowRateLimiter();

  checkRedeem(userId: string, nowMs: number = Date.now()): RateLimitResult {
    return this.redeemAttempts.check(
      userId,
      REDEEM_MAX_ATTEMPTS,
      REDEEM_WINDOW_SECONDS * 1000,
      nowMs,
    );
  }

  recordRedeem(userId: string, nowMs: number = Date.now()): void {
    this.redeemAttempts.record(userId, REDEEM_WINDOW_SECONDS * 1000, nowMs);
  }

  resetAll(): void {
    this.redeemAttempts.reset();
  }
}

export const defaultUnlockRateLimiter = new UnlockRateLimiter();

export interface UnlockRoutesDeps {
  readonly db?: Database;
  readonly config?: Env;
  readonly rateLimiter?: UnlockRateLimiter;
  readonly now?: () => Date;
}

const getUnlockConfigRoute = createRoute({
  method: 'get',
  path: '/config',
  tags: ['Unlock'],
  responses: {
    200: {
      description: 'Unlock pricing, store metadata, and current user entitlement',
      content: {
        'application/json': {
          schema: UnlockConfigResponseSchema,
        },
      },
    },
  },
});

const redeemCodeRoute = createRoute({
  method: 'post',
  path: '/redeem',
  tags: ['Unlock'],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: RedeemCodeRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Activation code redeemed and entitlement granted',
      content: {
        'application/json': {
          schema: RedeemCodeResponseSchema,
        },
      },
    },
    400: {
      description: 'Invalid request or activation code format',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: {
      description: 'Authentication required',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Activation code not found',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    409: {
      description: 'Activation code already redeemed by another account',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    410: {
      description: 'Activation code revoked',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Too many redemption attempts',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

type RedeemTxOutcome =
  | { readonly status: 200; readonly alreadyRedeemed: boolean }
  | {
      readonly status: 404 | 409 | 410;
      readonly error: string;
      readonly message: string;
    };

export function createUnlockRoutes(deps: UnlockRoutesDeps = {}) {
  const database = deps.db ?? db;
  const config = deps.config ?? env;
  const rateLimiter = deps.rateLimiter ?? defaultUnlockRateLimiter;
  const getNow = deps.now ?? (() => new Date());

  const optionalSession = createOptionalSessionMiddleware({
    db: database,
    config,
    now: getNow,
  });
  const requireAuth = createRequireAuthMiddleware({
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

  router.use('/config', optionalSession);
  router.use('/redeem', requireAuth);

  return router
    .openapi(getUnlockConfigRoute, (c) => {
      return c.json(
        {
          priceCny: config.UNLOCK_PRICE_CNY,
          storeName: config.UNLOCK_STORE_NAME,
          storeKeyword: config.UNLOCK_STORE_KEYWORD,
          entitled: Boolean(c.get('sessionUser')?.entitled),
        },
        200,
      );
    })
    .openapi(redeemCodeRoute, async (c) => {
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
      const limit = rateLimiter.checkRedeem(user.id, nowMs);
      if (!limit.allowed) {
        c.header('Retry-After', String(limit.retryAfterSeconds));
        return c.json(
          {
            error: 'RATE_LIMITED',
            message: '激活码尝试过于频繁，请稍后再试',
          },
          429,
        );
      }
      rateLimiter.recordRedeem(user.id, nowMs);

      const body = c.req.valid('json');
      if (!isValidActivationCode(body.code)) {
        return c.json(
          {
            error: 'INVALID_CODE_FORMAT',
            message: '激活码格式不正确，请输入16位有效激活码',
          },
          400,
        );
      }

      const codeHash = hashActivationCode(
        body.code,
        config.ACTIVATION_CODE_PEPPER,
      );

      const outcome = await database.transaction<RedeemTxOutcome>(
        async (tx) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext('redeem'), hashtext(${user.id}))`,
          );

          const rows = await tx
            .select()
            .from(activationCode)
            .where(eq(activationCode.codeHash, codeHash))
            .for('update');

          const row = rows[0];
          if (!row) {
            return {
              status: 404,
              error: 'CODE_NOT_FOUND',
              message: '激活码不存在，请核对后重试',
            };
          }

          if (row.revokedAt !== null) {
            return {
              status: 410,
              error: 'CODE_REVOKED',
              message: '该激活码已作废',
            };
          }

          if (row.redeemedBy === user.id) {
            await tx
              .insert(entitlement)
              .values({
                userId: user.id,
                sku: PHASE1_ENTITLEMENT_SKU,
                activationCodeId: row.id,
                createdAt: now,
              })
              .onConflictDoNothing({
                target: [entitlement.userId, entitlement.sku],
              });

            return {
              status: 200,
              alreadyRedeemed: true,
            };
          }

          if (row.redeemedBy !== null) {
            return {
              status: 409,
              error: 'CODE_ALREADY_REDEEMED',
              message: '该激活码已被其他账号使用',
            };
          }

          const existingEntitlement = await tx
            .select({ userId: entitlement.userId })
            .from(entitlement)
            .where(
              and(
                eq(entitlement.userId, user.id),
                eq(entitlement.sku, PHASE1_ENTITLEMENT_SKU),
              ),
            )
            .limit(1);

          if (existingEntitlement[0]) {
            return {
              status: 200,
              alreadyRedeemed: true,
            };
          }

          await tx
            .update(activationCode)
            .set({
              redeemedBy: user.id,
              redeemedAt: now,
            })
            .where(eq(activationCode.id, row.id));

          await tx
            .insert(entitlement)
            .values({
              userId: user.id,
              sku: PHASE1_ENTITLEMENT_SKU,
              activationCodeId: row.id,
              createdAt: now,
            })
            .onConflictDoNothing({
              target: [entitlement.userId, entitlement.sku],
            });

          return {
            status: 200,
            alreadyRedeemed: false,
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
          ok: true as const,
          sku: PHASE1_ENTITLEMENT_SKU,
          entitled: true as const,
          alreadyRedeemed: outcome.alreadyRedeemed,
        },
        200,
      );
    });
}

export const unlockRoutes = createUnlockRoutes();
