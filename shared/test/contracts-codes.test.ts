import { describe, expect, it } from 'vitest';
import {
  ACTIVATION_CODE_ALPHABET,
  formatActivationCode,
  isValidActivationCode,
  normalizeActivationCode,
} from '../src/codes.js';
import {
  ApiErrorSchema,
  AuthMeResponseSchema,
  BookQuestionsResponseSchema,
  BooksListResponseSchema,
  DeferProgressResponseSchema,
  formatRevisionValue,
  getRevisionDisplayText,
  ImportGuestReviewsRequestSchema,
  ProgressResponseSchema,
  QuestionRevisionSchema,
  RedeemCodeRequestSchema,
  RedeemCodeResponseSchema,
  RegisterRequestSchema,
  ReviewInputSchema,
  RevisionSamplesResponseSchema,
  SendCodeRequestSchema,
  UnlockConfigResponseSchema,
} from '../src/schemas.js';

describe('@changshi/shared/codes', () => {
  it('excludes 0, O, 1, I, L from alphabet and normalizes/formats valid 16-char codes', () => {
    for (const forbidden of ['0', 'O', '1', 'I', 'L']) {
      expect(ACTIVATION_CODE_ALPHABET.includes(forbidden)).toBe(false);
    }

    const input = ' k7px-3mwd 9qrt_hb2n ';
    expect(normalizeActivationCode(input)).toBe('K7PX3MWD9QRTHB2N');
    expect(formatActivationCode(input)).toBe('K7PX-3MWD-9QRT-HB2N');
    expect(isValidActivationCode(input)).toBe(true);
    expect(isValidActivationCode('K7PX-3MWD-9QRT-HB2N')).toBe(true);
  });

  it('rejects ambiguous characters, wrong lengths, and symbols', () => {
    expect(isValidActivationCode('07PX-3MWD-9QRT-HB2N')).toBe(false);
    expect(isValidActivationCode('O7PX-3MWD-9QRT-HB2N')).toBe(false);
    expect(isValidActivationCode('17PX-3MWD-9QRT-HB2N')).toBe(false);
    expect(isValidActivationCode('I7PX-3MWD-9QRT-HB2N')).toBe(false);
    expect(isValidActivationCode('L7PX-3MWD-9QRT-HB2N')).toBe(false);
    expect(isValidActivationCode('K7PX-3MWD-9QRT-HB2')).toBe(false);
    expect(isValidActivationCode('K7PX-3MWD-9QRT-HB2N2')).toBe(false);
    expect(isValidActivationCode('K7PX-3MWD-9QRT-HB2!')).toBe(false);
  });
});

describe('@changshi/shared/schemas Phase 1 contracts', () => {
  it('supports string, number, boolean, and integer array revision patches with display helpers', () => {
    const base = {
      id: 'rev-1',
      questionId: 'q-1',
      kind: 'law' as const,
      field: 'answer' as const,
      reason: '法规更新',
      basis: '《公司法》第四十七条',
      basisUrl: null,
      createdAt: '2026-12-06T00:00:00Z',
    };

    const boolRev = QuestionRevisionSchema.parse({
      ...base,
      before: true,
      after: false,
    });
    expect(getRevisionDisplayText(boolRev)).toEqual({
      beforeText: '对',
      afterText: '错',
    });

    const numRev = QuestionRevisionSchema.parse({
      ...base,
      before: 0,
      after: 2,
    });
    expect(
      getRevisionDisplayText(numRev, ['二年', '三年', '五年', '十年']),
    ).toEqual({
      beforeText: '二年',
      afterText: '五年',
    });

    const arrRev = QuestionRevisionSchema.parse({
      ...base,
      before: [0, 1],
      after: [1, 2],
      beforeText: '自定义旧展示',
    });
    expect(
      getRevisionDisplayText(arrRev, ['甲', '乙', '丙']),
    ).toEqual({
      beforeText: '自定义旧展示',
      afterText: '乙、丙',
    });

    expect(formatRevisionValue('旧表述')).toBe('旧表述');
    expect(
      QuestionRevisionSchema.safeParse({
        ...base,
        before: [1.5],
        after: [2],
      }).success,
    ).toBe(false);
  });

  it('validates Auth, Books, Revisions, Reviews, Progress, and Unlock API contracts', () => {
    expect(
      SendCodeRequestSchema.parse({
        email: 'user@example.com',
        purpose: 'register',
      }).purpose,
    ).toBe('register');

    expect(
      RegisterRequestSchema.safeParse({
        email: 'user@example.com',
        password: 'short',
        code: '123456',
      }).success,
    ).toBe(false);

    expect(AuthMeResponseSchema.parse({ user: null }).user).toBeNull();

    const bookSummary = {
      id: 'book-02',
      name: '法律常识',
      description: '高频法律考点',
      access: 'paid' as const,
      sort: 2,
      version: 1,
      updatedAt: '2026-12-06T00:00:00+08:00',
      questionCount: 20,
      revisedCount: 3,
      trialLimit: 10,
      unlocked: false,
    };

    expect(BooksListResponseSchema.parse({ books: [bookSummary] }).books).toHaveLength(1);
    expect(
      BookQuestionsResponseSchema.parse({
        book: bookSummary,
        questions: [],
        truncated: true,
        totalCount: 20,
        trialLimit: 10,
      }).truncated,
    ).toBe(true);

    expect(
      RevisionSamplesResponseSchema.parse({
        samples: [],
        verifiedCount: 100,
        revisedCount: 5,
        totalCount: 110,
      }).verifiedCount,
    ).toBe(100);

    const review = ReviewInputSchema.parse({
      id: '550e8400-e29b-41d4-a716-446655440000',
      questionId: 'q-1',
      rating: 3,
      reviewedAt: '2026-12-06T08:00:00Z',
    });
    expect(review.source).toBe('solo');

    const tooMany = Array.from({ length: 501 }, () => review);
    expect(
      ImportGuestReviewsRequestSchema.safeParse({ reviews: tooMany }).success,
    ).toBe(false);

    expect(
      ProgressResponseSchema.parse({
        cardStates: [],
        bookProgress: [],
        dueCount: 0,
        masteredCount: 0,
        streakDays: 0,
        accuracy: 0,
        totalReviews: 0,
        dailyCounts: [],
      }).dueCount,
    ).toBe(0);

    expect(
      DeferProgressResponseSchema.parse({
        deferredCount: 26,
        remainingDueCount: 20,
        totalDueBefore: 46,
        applied: true,
      }).applied,
    ).toBe(true);

    expect(
      UnlockConfigResponseSchema.parse({
        priceCny: 29,
        storeName: '常识校本官方店',
        storeKeyword: '常识校本29元永久激活码',
        entitled: false,
      }).priceCny,
    ).toBe(29);

    expect(
      RedeemCodeRequestSchema.parse({ code: 'K7PX-3MWD-9QRT-HB2N' }).code,
    ).toBe('K7PX-3MWD-9QRT-HB2N');

    expect(
      RedeemCodeResponseSchema.parse({
        ok: true,
        sku: 'phase1_all',
        entitled: true,
        alreadyRedeemed: false,
      }).entitled,
    ).toBe(true);

    expect(
      ApiErrorSchema.parse({
        error: 'RATE_LIMITED',
        message: '操作过于频繁',
      }).error,
    ).toBe('RATE_LIMITED');
  });
});
