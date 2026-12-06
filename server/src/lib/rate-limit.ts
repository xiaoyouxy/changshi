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

const MAX_TRACKED_KEYS = 10_000;

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  private prune(key: string, windowMs: number, nowMs: number): number[] {
    const existing = this.buckets.get(key);
    if (!existing) {
      return [];
    }
    const cutoff = nowMs - windowMs;
    let firstValid = 0;
    while (firstValid < existing.length && (existing[firstValid] ?? 0) <= cutoff) {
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
    for (const [key, timestamps] of this.buckets) {
      const latest = timestamps[timestamps.length - 1];
      if (latest === undefined || latest <= cutoff) {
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
      const oldest = active[0] ?? nowMs;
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

  record(key: string, windowMs: number, nowMs: number = Date.now()): void {
    this.evictIfNeeded(windowMs, nowMs);
    const active = this.prune(key, windowMs, nowMs);
    active.push(nowMs);
    this.buckets.set(key, active);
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
  private readonly loginFailures = new SlidingWindowRateLimiter();

  checkSendCode(email: string, nowMs: number = Date.now()): RateLimitResult {
    const cooldown = this.sendCodeCooldown.check(
      email,
      1,
      EMAIL_CODE_COOLDOWN_SECONDS * 1000,
      nowMs,
    );
    if (!cooldown.allowed) {
      return cooldown;
    }
    return this.sendCodeDaily.check(
      email,
      EMAIL_CODE_DAILY_LIMIT,
      EMAIL_CODE_DAILY_WINDOW_SECONDS * 1000,
      nowMs,
    );
  }

  recordSendCode(email: string, nowMs: number = Date.now()): void {
    this.sendCodeCooldown.record(
      email,
      EMAIL_CODE_COOLDOWN_SECONDS * 1000,
      nowMs,
    );
    this.sendCodeDaily.record(
      email,
      EMAIL_CODE_DAILY_WINDOW_SECONDS * 1000,
      nowMs,
    );
  }

  checkLoginAttempt(
    email: string,
    clientIp: string,
    nowMs: number = Date.now(),
  ): RateLimitResult {
    return this.loginFailures.check(
      `${email}|${clientIp}`,
      LOGIN_FAILURE_MAX_ATTEMPTS,
      LOGIN_FAILURE_WINDOW_SECONDS * 1000,
      nowMs,
    );
  }

  recordLoginFailure(
    email: string,
    clientIp: string,
    nowMs: number = Date.now(),
  ): void {
    this.loginFailures.record(
      `${email}|${clientIp}`,
      LOGIN_FAILURE_WINDOW_SECONDS * 1000,
      nowMs,
    );
  }

  resetLoginFailures(email: string, clientIp: string): void {
    this.loginFailures.reset(`${email}|${clientIp}`);
  }

  resetAll(): void {
    this.sendCodeCooldown.reset();
    this.sendCodeDaily.reset();
    this.loginFailures.reset();
  }
}

export const defaultAuthRateLimiter = new AuthRateLimiter();
