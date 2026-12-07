import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { AuthUser, EmailCodePurpose } from '@changshi/shared/schemas';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import type { Context } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { type Env, env } from '../env.js';

export const EMAIL_CODE_TTL_SECONDS = 600;
export const EMAIL_CODE_COOLDOWN_SECONDS = 60;
export const EMAIL_CODE_DAILY_LIMIT = 10;
export const EMAIL_CODE_DAILY_WINDOW_SECONDS = 86_400;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;
export const LOGIN_FAILURE_WINDOW_SECONDS = 3_600;
export const LOGIN_FAILURE_MAX_ATTEMPTS = 10;
export const SESSION_TOUCH_INTERVAL_MS = 3_600_000;
export const PHASE1_ENTITLEMENT_SKU = 'phase1_all';

const ARGON2ID_ALGORITHM = 2;
const ARGON2_OPTIONS = {
  algorithm: ARGON2ID_ALGORITHM,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function maskEmail(email: string): string {
  const normalized = normalizeEmail(email);
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === normalized.length - 1) {
    return '***';
  }
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  const visiblePrefix = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visiblePrefix}***@${domain}`;
}

export async function hashPassword(password: string): Promise<string> {
  return argon2Hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(
  passwordHash: string,
  password: string,
): Promise<boolean> {
  try {
    return await argon2Verify(passwordHash, password);
  } catch {
    return false;
  }
}

export function generateVerificationCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashVerificationCode(
  email: string,
  purpose: EmailCodePurpose,
  code: string,
  secret: string = env.SESSION_SECRET,
): string {
  return createHmac('sha256', secret)
    .update(`email-code:${normalizeEmail(email)}:${purpose}:${code}`)
    .digest('hex');
}

export function hashSessionToken(
  token: string,
  secret: string = env.SESSION_SECRET,
): string {
  return createHmac('sha256', secret)
    .update(`session-token:${token}`)
    .digest('hex');
}

export function verifyHexHashEqual(expectedHex: string, actualHex: string): boolean {
  if (expectedHex.length !== actualHex.length || expectedHex.length % 2 !== 0) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(actualHex, 'hex');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

export function isSessionExpired(
  lastSeenAt: Date,
  now: Date,
  ttlDays: number = env.SESSION_TTL_DAYS,
): boolean {
  return now.getTime() - lastSeenAt.getTime() > ttlDays * 86_400_000;
}

export function shouldUseSecureCookie(
  config: Pick<Env, 'NODE_ENV' | 'APP_ORIGIN'> = env,
): boolean {
  return (
    config.NODE_ENV === 'production' &&
    config.APP_ORIGIN.toLowerCase().startsWith('https://')
  );
}

export function setSessionCookie(
  c: Context,
  token: string,
  config: Pick<
    Env,
    'NODE_ENV' | 'APP_ORIGIN' | 'SESSION_COOKIE_NAME' | 'SESSION_TTL_DAYS'
  > = env,
): void {
  setCookie(c, config.SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: shouldUseSecureCookie(config),
    maxAge: config.SESSION_TTL_DAYS * 86_400,
  });
}

export function clearSessionCookie(
  c: Context,
  config: Pick<Env, 'NODE_ENV' | 'APP_ORIGIN' | 'SESSION_COOKIE_NAME'> = env,
): void {
  deleteCookie(c, config.SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: shouldUseSecureCookie(config),
  });
}

export function toAuthUser(
  row: { readonly id: string; readonly email: string; readonly createdAt: Date },
  entitled: boolean,
): AuthUser {
  return {
    id: row.id,
    email: row.email,
    maskedEmail: maskEmail(row.email),
    entitled,
    createdAt: row.createdAt.toISOString(),
  };
}
