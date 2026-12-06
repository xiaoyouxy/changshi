import { describe, expect, it } from 'vitest';
import {
  buildStudyQueue,
  planBacklogDefer,
  type QueueCardSnapshot,
  type QueueQuestionItem,
} from '../src/queue.js';

function makeQuestions(
  count: number,
  bookId = 'book-01',
  access: 'free' | 'paid' = 'free',
  unlocked = true,
  type: QueueQuestionItem['type'] = 'single',
): QueueQuestionItem[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `${bookId}-q-${String(idx + 1).padStart(2, '0')}`,
    bookId,
    type,
    access,
    unlocked,
  }));
}

describe('@changshi/shared/queue', () => {
  it('builds a 10-question queue prioritizing oldest-due reviews, then new up to daily limit, then future fallback', () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const questions = makeQuestions(15, 'book-01');
    const cards = new Map<string, QueueCardSnapshot>([
      [
        'book-01-q-02',
        {
          questionId: 'book-01-q-02',
          dueAt: '2026-12-05T08:00:00.000Z',
          state: 2,
          reps: 1,
          lapses: 0,
        },
      ],
      [
        'book-01-q-01',
        {
          questionId: 'book-01-q-01',
          dueAt: '2026-12-04T08:00:00.000Z',
          state: 2,
          reps: 2,
          lapses: 0,
        },
      ],
      [
        'book-01-q-03',
        {
          questionId: 'book-01-q-03',
          dueAt: '2026-12-06T10:00:00.000Z',
          state: 1,
          reps: 1,
          lapses: 0,
        },
      ],
      [
        'book-01-q-04',
        {
          questionId: 'book-01-q-04',
          dueAt: '2026-12-08T00:00:00.000Z',
          state: 2,
          reps: 1,
          lapses: 0,
        },
      ],
      [
        'book-01-q-05',
        {
          questionId: 'book-01-q-05',
          dueAt: '2026-12-07T00:00:00.000Z',
          state: 2,
          reps: 1,
          lapses: 0,
        },
      ],
    ]);

    const result = buildStudyQueue({
      questions,
      cardsByQuestionId: cards,
      now,
      sessionSize: 10,
      dailyNewLimit: 5,
      newDoneToday: 0,
    });

    expect(result.questionIds).toEqual([
      'book-01-q-01',
      'book-01-q-02',
      'book-01-q-03',
      'book-01-q-06',
      'book-01-q-07',
      'book-01-q-08',
      'book-01-q-09',
      'book-01-q-10',
      'book-01-q-05',
      'book-01-q-04',
    ]);
    expect(result.dueCount).toBe(3);
    expect(result.newCount).toBe(5);
    expect(result.fallbackCount).toBe(2);
    expect(result.totalDueBacklog).toBe(3);
    expect(result.shouldOfferDefer).toBe(false);
  });

  it('enforces paid trial limit of 10 when targeting a locked paid book and excludes locked paid books from global queue', () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const freeQuestions = makeQuestions(5, 'book-free', 'free', true);
    const paidQuestions = makeQuestions(20, 'book-paid', 'paid', false);
    const all = [...freeQuestions, ...paidQuestions];

    const globalQueue = buildStudyQueue({
      questions: all,
      cardsByQuestionId: {},
      now,
    });
    expect(globalQueue.questionIds).toHaveLength(5);
    expect(globalQueue.questionIds.every((id) => id.startsWith('book-free'))).toBe(
      true,
    );

    const paidTrialQueue = buildStudyQueue({
      questions: all,
      cardsByQuestionId: {},
      now,
      bookId: 'book-paid',
      sessionSize: 20,
    });
    expect(paidTrialQueue.questionIds).toHaveLength(10);
    expect(paidTrialQueue.questionIds[9]).toBe('book-paid-q-10');

    const unlockedPaidQueue = buildStudyQueue({
      questions: makeQuestions(20, 'book-paid', 'paid', true),
      cardsByQuestionId: {},
      now,
      bookId: 'book-paid',
      sessionSize: 15,
    });
    expect(unlockedPaidQueue.questionIds).toHaveLength(15);
  });

  it('supports mistakes, skim, and recall modes', () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const questions: QueueQuestionItem[] = [
      { id: 'q-1', bookId: 'b1', type: 'single' },
      { id: 'q-2', bookId: 'b1', type: 'recall' },
      { id: 'q-3', bookId: 'b1', type: 'judge' },
      { id: 'q-4', bookId: 'b1', type: 'multi' },
    ];
    const cards: Record<string, QueueCardSnapshot> = {
      'q-1': {
        questionId: 'q-1',
        dueAt: '2026-12-08T00:00:00.000Z',
        state: 2,
        reps: 2,
        lapses: 0,
        lastRating: 3,
      },
      'q-2': {
        questionId: 'q-2',
        dueAt: '2026-12-06T09:00:00.000Z',
        state: 3,
        reps: 2,
        lapses: 1,
        lastRating: 1,
      },
      'q-3': {
        questionId: 'q-3',
        dueAt: '2026-12-09T00:00:00.000Z',
        state: 2,
        reps: 3,
        lapses: 1,
        lastRating: 3,
      },
    };

    const mistakes = buildStudyQueue({
      questions,
      cardsByQuestionId: cards,
      now,
      mode: 'mistakes',
    });
    expect(mistakes.questionIds).toEqual(['q-2', 'q-3']);

    const skim = buildStudyQueue({
      questions,
      cardsByQuestionId: cards,
      now,
      mode: 'skim',
    });
    expect(skim.questionIds).toEqual(['q-1', 'q-2', 'q-3', 'q-4']);

    const recall = buildStudyQueue({
      questions,
      cardsByQuestionId: cards,
      now,
      mode: 'recall',
    });
    expect(recall.questionIds).toEqual(['q-2', 'q-4']);
  });

  it('defers 46 due cards into 20 kept due today and 26 deferred evenly across future days, and is idempotent', () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const dueCards = Array.from({ length: 46 }, (_, i) => ({
      questionId: `q-${String(i + 1).padStart(2, '0')}`,
      dueAt: new Date(now.getTime() - (46 - i) * 3_600_000),
    }));

    const plan = planBacklogDefer(dueCards, now);

    expect(plan.applied).toBe(true);
    expect(plan.totalDueBefore).toBe(46);
    expect(plan.keptDueQuestionIds).toHaveLength(20);
    expect(plan.keptDueQuestionIds[0]).toBe('q-01');
    expect(plan.keptDueQuestionIds[19]).toBe('q-20');
    expect(plan.updates).toHaveLength(26);
    expect(plan.updates.every((u) => u.newDueAt.getTime() > now.getTime())).toBe(
      true,
    );

    const perDay = new Map<number, number>();
    for (const update of plan.updates) {
      perDay.set(update.dayOffset, (perDay.get(update.dayOffset) ?? 0) + 1);
    }
    expect([...perDay.entries()].sort((a, b) => a[0] - b[0])).toEqual([
      [1, 9],
      [2, 9],
      [3, 8],
    ]);

    const updateById = new Map(
      plan.updates.map((u) => [u.questionId, u.newDueAt]),
    );
    const updatedCards = dueCards.map((c) => ({
      questionId: c.questionId,
      dueAt: updateById.get(c.questionId) ?? c.dueAt,
    }));

    const secondPlan = planBacklogDefer(updatedCards, now);
    expect(secondPlan.applied).toBe(false);
    expect(secondPlan.totalDueBefore).toBe(20);
    expect(secondPlan.updates).toHaveLength(0);
  });

  it('does not defer when due backlog is at or below 30 cards', () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const thirtyDue = Array.from({ length: 30 }, (_, i) => ({
      questionId: `q-${i + 1}`,
      dueAt: new Date(now.getTime() - (i + 1) * 60_000),
    }));

    const plan = planBacklogDefer(thirtyDue, now);
    expect(plan.applied).toBe(false);
    expect(plan.totalDueBefore).toBe(30);
    expect(plan.keptDueQuestionIds).toHaveLength(30);
    expect(plan.updates).toHaveLength(0);
  });
});
