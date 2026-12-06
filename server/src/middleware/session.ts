import type { AuthUser } from '@changshi/shared/schemas';
import { and, eq } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { db } from '../db/index.js';
import { appUser, deviceSession, entitlement } from '../db/schema.js';
import { type Env, env } from '../env.js';
import {
  hashSessionToken,
  isSessionExpired,
  PHASE1_ENTITLEMENT_SKU,
  SESSION_TOUCH_INTERVAL_MS,
  toAuthUser,
} from '../lib/auth.js';

export type Database = typeof db;

export type SessionVariables = {
  sessionUser: AuthUser | null;
  sessionId: string | null;
  sessionResolved: boolean;
};

export type AppEnv = {
  Variables: SessionVariables;
};

export interface SessionMiddlewareDeps {
  readonly db?: Database;
  readonly config?: Pick<
    Env,
    'SESSION_COOKIE_NAME' | 'SESSION_SECRET' | 'SESSION_TTL_DAYS'
  >;
  readonly now?: () => Date;
}

async function resolveSession(
  c: Context<AppEnv>,
  deps: SessionMiddlewareDeps,
): Promise<void> {
  if (c.get('sessionResolved') === true) {
    return;
  }

  const database = deps.db ?? db;
  const config = deps.config ?? env;
  const now = (deps.now ?? (() => new Date()))();
  const rawToken = getCookie(c, config.SESSION_COOKIE_NAME);

  if (!rawToken) {
    c.set('sessionUser', null);
    c.set('sessionId', null);
    c.set('sessionResolved', true);
    return;
  }

  const tokenHash = hashSessionToken(rawToken, config.SESSION_SECRET);
  const rows = await database
    .select({
      sessionId: deviceSession.id,
      lastSeenAt: deviceSession.lastSeenAt,
      userId: appUser.id,
      email: appUser.email,
      userCreatedAt: appUser.createdAt,
      entitlementSku: entitlement.sku,
    })
    .from(deviceSession)
    .innerJoin(appUser, eq(deviceSession.userId, appUser.id))
    .leftJoin(
      entitlement,
      and(
        eq(entitlement.userId, appUser.id),
        eq(entitlement.sku, PHASE1_ENTITLEMENT_SKU),
      ),
    )
    .where(eq(deviceSession.tokenHash, tokenHash))
    .limit(1);

  const row = rows[0];
  if (!row) {
    c.set('sessionUser', null);
    c.set('sessionId', null);
    c.set('sessionResolved', true);
    return;
  }

  if (isSessionExpired(row.lastSeenAt, now, config.SESSION_TTL_DAYS)) {
    await database
      .delete(deviceSession)
      .where(eq(deviceSession.id, row.sessionId));
    c.set('sessionUser', null);
    c.set('sessionId', null);
    c.set('sessionResolved', true);
    return;
  }

  if (now.getTime() - row.lastSeenAt.getTime() >= SESSION_TOUCH_INTERVAL_MS) {
    await database
      .update(deviceSession)
      .set({ lastSeenAt: now })
      .where(eq(deviceSession.id, row.sessionId));
  }

  c.set(
    'sessionUser',
    toAuthUser(
      {
        id: row.userId,
        email: row.email,
        createdAt: row.userCreatedAt,
      },
      row.entitlementSku !== null,
    ),
  );
  c.set('sessionId', row.sessionId);
  c.set('sessionResolved', true);
}

export function createOptionalSessionMiddleware(
  deps: SessionMiddlewareDeps = {},
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await resolveSession(c, deps);
    await next();
  };
}

export function createRequireAuthMiddleware(
  deps: SessionMiddlewareDeps = {},
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await resolveSession(c, deps);
    if (!c.get('sessionUser')) {
      return c.json(
        {
          error: 'UNAUTHORIZED',
          message: '请先登录',
        },
        401,
      );
    }
    await next();
  };
}

export const optionalSessionMiddleware = createOptionalSessionMiddleware();
export const requireAuthMiddleware = createRequireAuthMiddleware();
