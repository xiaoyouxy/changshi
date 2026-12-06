import { Rating } from 'ts-fsrs';
import { describe, expect, it } from 'vitest';
import {
  BookSchema,
  createFsrsScheduler,
  FSRS_DEFAULT_OPTIONS,
  FSRS_DESIRED_RETENTION,
  HealthResponseSchema,
  QuestionRevisionSchema,
  QuestionSchema,
  ReviewRatingSchema,
  SCORING_RULES,
  toFsrsGrade,
} from '../src/index.js';

describe('@changshi/shared schemas', () => {
  it('parses a book entity', () => {
    const parsed = BookSchema.parse({
      id: 'book-01',
      name: '高频体验池',
      description: '免费精选高频公考常识题',
      access: 'free',
      sort: 1,
      version: 1,
      updatedAt: '2026-12-06T00:00:00Z',
    });

    expect(parsed.access).toBe('free');
    expect(parsed.version).toBe(1);
  });

  it('parses all four question variants and rejects mismatched payloads', () => {
    const base = {
      bookId: 'book-01',
      explanation: '依据现行法律规定。',
      sourceRef: '原题本第 1 题',
      version: 1,
    };

    const single = QuestionSchema.parse({
      ...base,
      id: 'q-single',
      type: 'single',
      stem: '2023 年修订的《公司法》规定，有限责任公司股东认缴出资额应当自公司成立之日起几年内缴足？',
      options: ['二年', '三年', '五年', '十年'],
      answer: 2,
    });
    expect(single.type).toBe('single');
    expect(single.revisions).toEqual([]);

    const judge = QuestionSchema.parse({
      ...base,
      id: 'q-judge',
      type: 'judge',
      stem: '我国现行宪法于 1982 年通过。',
      options: ['对', '错'],
      answer: true,
    });
    expect(judge.type).toBe('judge');

    const recall = QuestionSchema.parse({
      ...base,
      id: 'q-recall',
      type: 'recall',
      stem: '我国的根本政治制度是什么？',
      answer: '人民代表大会制度',
    });
    expect(recall.type).toBe('recall');

    const multi = QuestionSchema.parse({
      ...base,
      id: 'q-multi',
      type: 'multi',
      stem: '下列属于我国基本政治制度的有？',
      options: ['人民代表大会制度', '民族区域自治制度', '基层群众自治制度'],
      answer: [1, 2],
    });
    expect(multi.type).toBe('multi');

    expect(
      QuestionSchema.safeParse({
        ...base,
        id: 'q-bad-judge',
        type: 'judge',
        stem: '非法判断题',
        options: ['对', '错'],
        answer: 1,
      }).success,
    ).toBe(false);

    expect(
      QuestionSchema.safeParse({
        ...base,
        id: 'q-bad-single',
        type: 'single',
        stem: '缺选项单选题',
        options: ['只有一个选项'],
        answer: 0,
      }).success,
    ).toBe(false);
  });

  it('parses question revisions, two-grade ratings, and health responses', () => {
    const revision = QuestionRevisionSchema.parse({
      id: 'rev-1',
      questionId: 'q-single',
      kind: 'law',
      field: 'answer',
      before: '无认缴期限上限',
      after: '自公司成立之日起五年内缴足',
      reason: '2023 年修订《公司法》增设五年实缴上限',
      basis: '《公司法》（2023 年修订）第四十七条',
      basisUrl: null,
      createdAt: '2026-12-06T00:00:00Z',
    });
    expect(revision.kind).toBe('law');

    expect(ReviewRatingSchema.parse(1)).toBe(1);
    expect(ReviewRatingSchema.parse(3)).toBe(3);
    expect(ReviewRatingSchema.safeParse(2).success).toBe(false);
    expect(ReviewRatingSchema.safeParse(4).success).toBe(false);

    const health = HealthResponseSchema.parse({
      status: 'ok',
      service: 'changshi-server',
      timestamp: '2026-12-06T00:00:00Z',
    });
    expect(health.status).toBe('ok');
  });
});

describe('@changshi/shared fsrs', () => {
  it('uses 0.9 desired retention and maps two-grade ratings', async () => {
    expect(FSRS_DESIRED_RETENTION).toBe(0.9);
    expect(FSRS_DEFAULT_OPTIONS.desiredRetention).toBe(0.9);
    expect(toFsrsGrade(1)).toBe(Rating.Again);
    expect(toFsrsGrade(3)).toBe(Rating.Good);

    const scheduler = await createFsrsScheduler();
    const now = new Date('2026-12-06T00:00:00Z');
    const initial = scheduler.newCard({ now });
    const reviewed = scheduler.review({
      card: initial,
      now,
      grade: toFsrsGrade(3),
    });

    expect(reviewed.card.reps).toBe(1);
    expect(reviewed.card.dueAt.getTime()).toBeGreaterThan(now.getTime());
  });
});

describe('@changshi/shared scoring', () => {
  it('matches Section 4.2 scoring rules', () => {
    expect(SCORING_RULES.due_good.points).toBe(3);
    expect(SCORING_RULES.due_again.points).toBe(1);
    expect(SCORING_RULES.new_good.points).toBe(1);
    expect(SCORING_RULES.new_good.limit).toEqual({
      kind: 'daily_points',
      maxPointsPerDay: 30,
    });
    expect(SCORING_RULES.complete_daily.points).toBe(10);
    expect(SCORING_RULES.pk_win.points).toBe(15);
    expect(SCORING_RULES.pk_join.points).toBe(3);
  });
});
