import { State } from 'ts-fsrs';
import { describe, expect, it } from 'vitest';
import {
  createInitialFsrsCard,
  deserializeFsrsCard,
  getFsrsScheduler,
  isCardDue,
  isCardMastered,
  replayFsrsLogs,
  serializeFsrsCard,
  toFsrsGrade,
} from '../src/fsrs.js';

describe('@changshi/shared/fsrs', () => {
  it('caches the async scheduler singleton and initializes cards identically to scheduler.newCard', async () => {
    const [s1, s2] = await Promise.all([
      getFsrsScheduler(),
      getFsrsScheduler(),
    ]);
    expect(s1).toBe(s2);

    const now = new Date('2026-12-06T08:00:00.000Z');
    const fromHelper = s1.review({
      card: createInitialFsrsCard(now, 'q-1'),
      now,
      grade: toFsrsGrade(3),
    }).card;
    const fromScheduler = s1.review({
      card: s1.newCard({ now, cardId: 'q-1' }),
      now,
      grade: toFsrsGrade(3),
    }).card;

    expect(fromHelper.dueAt.getTime()).toBe(fromScheduler.dueAt.getTime());
    expect(fromHelper.stability).toBe(fromScheduler.stability);
    expect(fromHelper.difficulty).toBe(fromScheduler.difficulty);
    expect(fromHelper.state).toBe(State.Review);
    expect(isCardMastered(fromHelper)).toBe(true);
    expect(isCardDue(fromHelper, now)).toBe(false);
  });

  it('survives JSON.parse(JSON.stringify(card)) roundtrip via serialize/deserialize and replays identically', async () => {
    const scheduler = await getFsrsScheduler();
    const t1 = new Date('2026-12-01T01:00:00.000Z');
    const first = scheduler.review({
      card: createInitialFsrsCard(t1, 'q-roundtrip'),
      now: t1,
      grade: toFsrsGrade(3),
    }).card;

    const roundtrippedRaw: unknown = JSON.parse(
      JSON.stringify(serializeFsrsCard(first)),
    );
    const revived = deserializeFsrsCard(
      roundtrippedRaw as Record<string, unknown>,
    );

    expect(revived.dueAt).toBeInstanceOf(Date);
    expect(revived.lastReviewAt).toBeInstanceOf(Date);
    expect(revived.dueAt.toISOString()).toBe(first.dueAt.toISOString());

    const t2 = new Date(first.dueAt.getTime());
    const directSecond = scheduler.review({
      card: first,
      now: t2,
      grade: toFsrsGrade(3),
    }).card;
    const revivedSecond = scheduler.review({
      card: revived,
      now: t2,
      grade: toFsrsGrade(3),
    }).card;

    expect(revivedSecond.dueAt.getTime()).toBe(directSecond.dueAt.getTime());
    expect(revivedSecond.reps).toBe(2);
    expect(revivedSecond.stability).toBe(directSecond.stability);
  });

  it('revives legacy due/last_review keys and rejects invalid timestamps', () => {
    const revived = deserializeFsrsCard({
      due: '2026-12-10T00:00:00.000Z',
      last_review: '2026-12-06T00:00:00.000Z',
      state: State.Review,
      reps: 1,
      lapses: 0,
      stability: 3.9,
      stabilityFast: 3.1,
      difficulty: 3.5,
      scheduledDays: 4,
      learningStep: 0,
    });
    expect(revived.dueAt.toISOString()).toBe('2026-12-10T00:00:00.000Z');
    expect(revived.lastReviewAt?.toISOString()).toBe(
      '2026-12-06T00:00:00.000Z',
    );
    expect(revived.scheduleStatus).toBe('review');

    expect(() =>
      deserializeFsrsCard({ dueAt: 'not-a-date', state: 0 }),
    ).toThrow();
  });

  it('replays logs deterministically regardless of input order and breaks same-timestamp ties by id ASC', async () => {
    const scheduler = await getFsrsScheduler();
    const sameTime = '2026-12-06T02:00:00.000Z';

    const logsA = [
      {
        id: '00000000-0000-4000-8000-000000000002',
        rating: 3 as const,
        reviewedAt: sameTime,
      },
      {
        id: '00000000-0000-4000-8000-000000000001',
        rating: 1 as const,
        reviewedAt: sameTime,
      },
      {
        id: '00000000-0000-4000-8000-000000000003',
        rating: 3 as const,
        reviewedAt: '2026-12-08T02:00:00.000Z',
      },
    ];
    const logsB = [logsA[2]!, logsA[0]!, logsA[1]!];

    const cardA = replayFsrsLogs(logsA, scheduler, { cardId: 'q-tie' });
    const cardB = replayFsrsLogs(logsB, scheduler, { cardId: 'q-tie' });

    expect(cardA).not.toBeNull();
    expect(cardB).not.toBeNull();
    expect(cardA!.dueAt.getTime()).toBe(cardB!.dueAt.getTime());
    expect(cardA!.reps).toBe(3);
    expect(cardA!.lapses).toBe(cardB!.lapses);

    const sameTsOnlyForward = replayFsrsLogs(
      [
        {
          id: '00000000-0000-4000-8000-000000000001',
          rating: 1,
          reviewedAt: sameTime,
        },
        {
          id: '00000000-0000-4000-8000-000000000002',
          rating: 3,
          reviewedAt: sameTime,
        },
      ],
      scheduler,
      { cardId: 'q-same' },
    );
    const sameTsOnlySwapped = replayFsrsLogs(
      [
        {
          id: '00000000-0000-4000-8000-000000000002',
          rating: 3,
          reviewedAt: sameTime,
        },
        {
          id: '00000000-0000-4000-8000-000000000001',
          rating: 1,
          reviewedAt: sameTime,
        },
      ],
      scheduler,
      { cardId: 'q-same' },
    );

    expect(sameTsOnlyForward!.dueAt.getTime()).toBe(
      sameTsOnlySwapped!.dueAt.getTime(),
    );
    expect(sameTsOnlyForward!.state).toBe(sameTsOnlySwapped!.state);
  });

  it('marks lapsed cards as not mastered until reviewed Good again', async () => {
    const scheduler = await getFsrsScheduler();
    const afterAgain = replayFsrsLogs(
      [
        {
          id: '00000000-0000-4000-8000-000000000010',
          rating: 3,
          reviewedAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: '00000000-0000-4000-8000-000000000011',
          rating: 1,
          reviewedAt: '2026-12-06T00:00:00.000Z',
        },
      ],
      scheduler,
      { cardId: 'q-lapse' },
    );

    expect(afterAgain).not.toBeNull();
    expect(afterAgain!.lapses).toBe(1);
    expect(isCardMastered(afterAgain!)).toBe(false);
    expect(replayFsrsLogs([], scheduler)).toBeNull();
  });

  it('deduplicates repeated log IDs inside replayFsrsLogs for strict idempotence', async () => {
    const scheduler = await getFsrsScheduler();
    const logs = [
      {
        id: '00000000-0000-4000-8000-000000000101',
        rating: 3 as const,
        reviewedAt: '2026-12-01T08:00:00.000Z',
      },
      {
        id: '00000000-0000-4000-8000-000000000102',
        rating: 1 as const,
        reviewedAt: '2026-12-05T08:00:00.000Z',
      },
    ];

    const single = replayFsrsLogs(logs, scheduler, { cardId: 'q-dup' });
    const duplicated = replayFsrsLogs(
      [logs[0]!, logs[1]!, logs[0]!, logs[1]!],
      scheduler,
      { cardId: 'q-dup' },
    );

    expect(single).not.toBeNull();
    expect(duplicated).not.toBeNull();
    expect(duplicated!.reps).toBe(single!.reps);
    expect(duplicated!.lapses).toBe(single!.lapses);
    expect(duplicated!.stability).toBe(single!.stability);
    expect(duplicated!.dueAt.getTime()).toBe(single!.dueAt.getTime());
  });

  it('preserves optional deferredAt and deferredUntil metadata through serialize/deserialize', async () => {
    const scheduler = await getFsrsScheduler();
    const base = scheduler.review({
      card: createInitialFsrsCard(
        new Date('2026-12-01T08:00:00.000Z'),
        'q-defer-meta',
      ),
      now: new Date('2026-12-01T08:00:00.000Z'),
      grade: toFsrsGrade(1),
    }).card;

    const plainSerialized = serializeFsrsCard(base);
    expect(plainSerialized.deferredAt).toBeUndefined();
    expect(plainSerialized.deferredUntil).toBeUndefined();

    const withDefer = serializeFsrsCard({
      ...base,
      dueAt: new Date('2026-12-10T00:00:00.000Z'),
      deferredAt: '2026-12-06T12:00:00.000Z',
      deferredUntil: '2026-12-10T00:00:00.000Z',
    });
    expect(withDefer.deferredAt).toBe('2026-12-06T12:00:00.000Z');
    expect(withDefer.deferredUntil).toBe('2026-12-10T00:00:00.000Z');

    const revived = deserializeFsrsCard(withDefer);
    expect(revived.deferredAt).toBe('2026-12-06T12:00:00.000Z');
    expect(revived.deferredUntil).toBe('2026-12-10T00:00:00.000Z');

    const reserialized = serializeFsrsCard(revived);
    expect(reserialized.deferredAt).toBe('2026-12-06T12:00:00.000Z');
    expect(reserialized.deferredUntil).toBe('2026-12-10T00:00:00.000Z');

    expect(() =>
      deserializeFsrsCard({
        ...plainSerialized,
        deferredAt: 'not-a-valid-date',
      }),
    ).toThrow();
  });
});
