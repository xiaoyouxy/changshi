import {
  EMAIL_CODE_COOLDOWN_SECONDS,
  EMAIL_CODE_DAILY_LIMIT,
  EMAIL_CODE_DAILY_WINDOW_SECONDS,
  LOGIN_FAILURE_MAX_ATTEMPTS,
  LOGIN_FAILURE_WINDOW_SECONDS,
} from './auth.js';

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

export interface RateLimitReservation extends RateLimitResult {
  readonly rollback: () => void;
}

interface BucketEntry {
  readonly ts: number;
  readonly id: number;
}

const MAX_TRACKED_KEYS = 10_000;
const NOOP_ROLLBACK = (): void => {};

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, BucketEntry[]>();
  private nextEntryId = 1;

  private prune(key: string, windowMs: number, nowMs: number): BucketEntry[] {
    const existing = this.buckets.get(key);
    if (!existing) {
      return [];
    }
    const cutoff = nowMs - windowMs;
    let firstValid = 0;
    while (
      firstValid < existing.length &&
      (existing[firstValid]?.ts ?? 0) <= cutoff
    ) {
      firstValid += 1;
    }
    const active = firstValid === 0 ? existing : existing.slice(firstValid);
    if (active.length === 0) {
      this.buckets.delete(key);
    } else if (firstValid > 0) {
      this.buckets.set(key, active);
    }
    return active;
  }

  private evictIfNeeded(windowMs: number, nowMs: number): void {
    if (this.buckets.size < MAX_TRACKED_KEYS) {
      return;
    }
    const cutoff = nowMs - windowMs;
    for (const [key, entries] of this.buckets) {
      const latest = entries[entries.length - 1];
      if (latest === undefined || latest.ts <= cutoff) {
        this.buckets.delete(key);
      }
    }
  }

  check(
    key: string,
    limit: number,
    windowMs: number,
    nowMs: number = Date.now(),
  ): RateLimitResult {
    const active = this.prune(key, windowMs, nowMs);
    if (active.length >= limit) {
      const oldest = active[0]?.ts ?? nowMs;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + windowMs - nowMs) / 1000),
      );
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds,
      };
    }
    return {
      allowed: true,
      remaining: limit - active.length,
      retryAfterSeconds: 0,
    };
  }

  record(key: string, windowMs: number, nowMs: number = Date.now()): number {
    this.evictIfNeeded(windowMs, nowMs);
    const active = this.prune(key, windowMs, nowMs);
    const id = this.nextEntryId;
    this.nextEntryId += 1;
    active.push({ ts: nowMs, id });
    this.buckets.set(key, active);
    return id;
  }

  remove(key: string, entryId: number): void {
    const existing = this.buckets.get(key);
    if (!existing) {
      return;
    }
    const idx = existing.findIndex((entry) => entry.id === entryId);
    if (idx === -1) {
      return;
    }
    existing.splice(idx, 1);
    if (existing.length === 0) {
      this.buckets.delete(key);
    }
  }

  reserve(
    key: string,
    limit: number,
    windowMs: number,
    nowMs: number = Date.now(),
  ): RateLimitReservation {
    const check = this.check(key, limit, windowMs, nowMs);
    if (!check.allowed) {
      return {
        ...check,
        rollback: NOOP_ROLLBACK,
      };
    }
    const entryId = this.record(key, windowMs, nowMs);
    return {
      allowed: true,
      remaining: Math.max(0, check.remaining - 1),
      retryAfterSeconds: 0,
      rollback: () => {
        this.remove(key, entryId);
      },
    };
  }

  reset(key?: string): void {
    if (key === undefined) {
      this.buckets.clear();
      return;
    }
    this.buckets.delete(key);
  }
}

export class AuthRateLimiter {
  private readonly sendCodeCooldown = new SlidingWindowRateLimiter();
  private readonly sendCodeDaily = new SlidingWindowRateLimiter();
  private readonly loginFailuresByEmail = new SlidingWindowRateLimiter();
  private readonly loginFailuresByEmailIp = new SlidingWindowRateLimiter();

  reserveSendCode(
    email: string,
    nowMs: number = Date.now(),
  ): RateLimitReservation {
    const cooldownMs = EMAIL_CODE_COOLDOWN_SECONDS * 1000;
    const dailyMs = EMAIL_CODE_DAILY_WINDOW_SECONDS * 1000;

    const cooldown = this.sendCodeCooldown.check(email, 1, cooldownMs, nowMs);
    if (!cooldown.allowed) {
      return {
        ...cooldown,
        rollback: NOOP_ROLLBACK,
      };
    }
    const daily = this.sendCodeDaily.check(
      email,
      EMAIL_CODE_DAILY_LIMIT,
      dailyMs,
      nowMs,
    );
    if (!daily.allowed) {
      return {
        ...daily,
        rollback: NOOP_ROLLBACK,
      };
    }

    const cooldownId = this.sendCodeCooldown.record(email, cooldownMs, nowMs);
    const dailyId = this.sendCodeDaily.record(email, dailyMs, nowMs);
    return {
      allowed: true,
      remaining: Math.max(0, daily.remaining - 1),
      retryAfterSeconds: 0,
      rollback: () => {
        this.sendCodeCooldown.remove(email, cooldownId);
        this.sendCodeDaily.remove(email, dailyId);
      },
    };
  }

  reserveLoginAttempt(
    email: string,
    clientIp: string,
    nowMs: number = Date.now(),
  ): RateLimitReservation {
    const windowMs = LOGIN_FAILURE_WINDOW_SECONDS * 1000;
    const emailIpKey = `${email}|${clientIp}`;

    const byEmail = this.loginFailuresByEmail.check(
      email,
      LOGIN_FAILURE_MAX_ATTEMPTS,
      windowMs,
      nowMs,
    );
    const byEmailIp = this.loginFailuresByEmailIp.check(
      emailIpKey,
      LOGIN_FAILURE_MAX_ATTEMPTS,
      windowMs,
      nowMs,
    );
    if (!byEmail.allowed || !byEmailIp.allowed) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(
          byEmail.retryAfterSeconds,
          byEmailIp.retryAfterSeconds,
        ),
        rollback: NOOP_ROLLBACK,
      };
    }

    const emailEntryId = this.loginFailuresByEmail.record(
      email,
      windowMs,
      nowMs,
    );
    const emailIpEntryId = this.loginFailuresByEmailIp.record(
      emailIpKey,
      windowMs,
      nowMs,
    );
    return {
      allowed: true,
      remaining: Math.max(
        0,
        Math.min(byEmail.remaining, byEmailIp.remaining) - 1,
      ),
      retryAfterSeconds: 0,
      rollback: () => {
        this.loginFailuresByEmail.remove(email, emailEntryId);
        this.loginFailuresByEmailIp.remove(emailIpKey, emailIpEntryId);
      },
    };
  }

  resetLoginFailures(email: string, clientIp: string): void {
    this.loginFailuresByEmail.reset(email);
    this.loginFailuresByEmailIp.reset(`${email}|${clientIp}`);
  }

  resetAll(): void {
    this.sendCodeCooldown.reset();
    this.sendCodeDaily.reset();
    this.loginFailuresByEmail.reset();
    this.loginFailuresByEmailIp.reset();
  }
}

export const defaultAuthRateLimiter = new AuthRateLimiter();
