import { describe, expect, it } from 'vitest';
import {
  computeAccuracy,
  computeDailyCounts,
  computeProgressSummary,
  computeStreakDays,
  toDayKey,
} from '../src/stats.js';

describe('@changshi/shared/stats', () => {
  it('buckets 7-day rolling counts accurately across Asia/Shanghai midnight', () => {
    expect(toDayKey('2026-12-06T15:59:59.000Z')).toBe('2026-12-06');
    expect(toDayKey('2026-12-06T16:00:00.000Z')).toBe('2026-12-07');

    const now = new Date('2026-12-06T16:30:00.000Z');
    const reviews = [
      { rating: 3 as const, reviewedAt: '2026-11-30T15:59:59.000Z' },
      { rating: 3 as const, reviewedAt: '2026-11-30T16:00:00.000Z' },
      { rating: 1 as const, reviewedAt: '2026-12-06T15:59:59.000Z' },
      { rating: 3 as const, reviewedAt: '2026-12-06T16:00:00.000Z' },
      { rating: 3 as const, reviewedAt: '2026-12-06T16:15:00.000Z' },
    ];

    const daily = computeDailyCounts(reviews, now);
    expect(daily).toHaveLength(7);
    expect(daily[0]).toEqual({ dayKey: '2026-12-01', total: 1, correct: 1 });
    expect(daily[5]).toEqual({ dayKey: '2026-12-06', total: 1, correct: 0 });
    expect(daily[6]).toEqual({ dayKey: '2026-12-07', total: 2, correct: 2 });
  });

  it('computes streak days for active today, active yesterday, and broken streaks', () => {
    const now = new Date('2026-12-07T04:00:00.000Z');

    expect(
      computeStreakDays(
        [
          { rating: 3, reviewedAt: '2026-12-05T04:00:00.000Z' },
          { rating: 3, reviewedAt: '2026-12-06T04:00:00.000Z' },
          { rating: 1, reviewedAt: '2026-12-07T01:00:00.000Z' },
        ],
        now,
      ),
    ).toBe(3);

    expect(
      computeStreakDays(
        [
          { rating: 3, reviewedAt: '2026-12-05T04:00:00.000Z' },
          { rating: 3, reviewedAt: '2026-12-06T04:00:00.000Z' },
        ],
        now,
      ),
    ).toBe(2);

    expect(
      computeStreakDays(
        [{ rating: 3, reviewedAt: '2026-12-04T04:00:00.000Z' }],
        now,
      ),
    ).toBe(0);

    expect(computeStreakDays([], now)).toBe(0);
  });

  it('computes accuracy and per-book progress summary', () => {
    const now = new Date('2026-12-07T04:00:00.000Z');
    const summary = computeProgressSummary({
      bookIds: ['b1', 'b2', 'b3'],
      questions: [
        { id: 'q1', bookId: 'b1' },
        { id: 'q2', bookId: 'b1' },
        { id: 'q3', bookId: 'b2' },
      ],
      cards: [
        {
          questionId: 'q1',
          dueAt: '2026-12-10T00:00:00.000Z',
          state: 2,
          reps: 2,
        },
        {
          questionId: 'q2',
          dueAt: '2026-12-07T00:00:00.000Z',
          state: 1,
          reps: 1,
        },
        {
          questionId: 'q3',
          dueAt: '2026-12-06T00:00:00.000Z',
          state: 2,
          reps: 1,
        },
      ],
      reviews: [
        { rating: 3, reviewedAt: '2026-12-07T01:00:00.000Z' },
        { rating: 3, reviewedAt: '2026-12-07T01:05:00.000Z' },
        { rating: 1, reviewedAt: '2026-12-07T01:10:00.000Z' },
        { rating: 3, reviewedAt: '2026-12-07T01:15:00.000Z' },
      ],
      now,
    });

    expect(computeAccuracy([])).toBe(0);
    expect(summary.accuracy).toBe(0.75);
    expect(summary.totalReviews).toBe(4);
    expect(summary.streakDays).toBe(1);
    expect(summary.masteredCount).toBe(2);
    expect(summary.dueCount).toBe(2);
    expect(summary.bookProgress).toEqual([
      {
        bookId: 'b1',
        totalCount: 2,
        learnedCount: 2,
        masteredCount: 1,
        dueCount: 1,
      },
      {
        bookId: 'b2',
        totalCount: 1,
        learnedCount: 1,
        masteredCount: 1,
        dueCount: 1,
      },
      {
        bookId: 'b3',
        totalCount: 0,
        learnedCount: 0,
        masteredCount: 0,
        dueCount: 0,
      },
    ]);
  });
});
