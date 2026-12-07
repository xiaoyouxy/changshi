import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import type {
  BookQuestionsResponse,
  BookSummary,
  ProgressResponse,
  Question,
  QuestionRevision,
  RevisionSamplesResponse,
} from '@changshi/shared/schemas';
import { AuthModal } from '../src/components/AuthModal';
import { RevisionDiffBlock } from '../src/components/RevisionDiffBlock';
import { RevisionSamplesDrawer } from '../src/components/RevisionSamplesDrawer';
import { SearchOverlay } from '../src/components/SearchOverlay';
import { ChangshiDb, db } from '../src/db/dexie';
import {
  addGuestReview,
  clearAuthScopedCache,
  enqueuePendingReview,
  getCachedBooks,
  getCachedQuestions,
  getGuestDeferOverrides,
  getPreferences,
  listGuestReviews,
  listPendingReviews,
  replaceBookQuestionsCache,
  saveGuestDeferOverrides,
  syncBooksAndQuestions,
} from '../src/db/repository';
import { AUTH_ME_QUERY_KEY, useAuth } from '../src/hooks/useAuth';
import {
  bookQuestionsQueryKey,
  BOOKS_QUERY_KEY,
  CACHED_QUESTIONS_QUERY_KEY,
  UNLOCK_CONFIG_QUERY_KEY,
} from '../src/hooks/useBooks';
import { usePreferences } from '../src/hooks/usePreferences';
import {
  applyOptimisticReviewToProgress,
  computeGuestProgressSummary,
  computeNextCardState,
  PENDING_REVIEWS_QUERY_KEY,
  SERVER_PROGRESS_QUERY_KEY,
  useStudyProgress,
} from '../src/hooks/useStudyProgress';
import {
  ApiClientError,
  createApiClient,
  createApiMethods,
} from '../src/lib/api';
import { applyPreferencesToDom } from '../src/lib/preferences';
import {
  buildSearchIndex,
  HOT_SEARCH_TOPICS,
  searchCachedQuestions,
  searchIndexedQuestions,
  searchQuestions,
} from '../src/lib/search';
import {
  flushPendingReviews,
  mergeGuestReviewsIntoAccount,
} from '../src/lib/sync';

function makeBook(overrides: Partial<BookSummary> = {}): BookSummary {
  return {
    id: 'book-free',
    name: '01 高频体验池',
    description: '免费精选高频题',
    access: 'free',
    sort: 1,
    version: 1,
    updatedAt: '2026-12-06T00:00:00.000Z',
    questionCount: 2,
    revisedCount: 1,
    trialLimit: null,
    unlocked: true,
    ...overrides,
  };
}

function makeRevision(
  overrides: Partial<QuestionRevision> = {},
): QuestionRevision {
  return {
    id: 'rev-1',
    questionId: 'q-1',
    kind: 'law',
    field: 'answer',
    before: 0,
    after: 1,
    beforeText: '有限责任公司股东无认缴期限限制',
    afterText: '全体股东认缴的出资额自公司成立之日起五年内缴足',
    reason: '2023 年修订《公司法》新增五年实缴期限规定',
    basis: '《中华人民共和国公司法》（2023修订）第47条',
    basisUrl: 'https://flk.npc.gov.cn/',
    createdAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

function makeQuestion(overrides: Partial<Question> = {}): Question {
  return {
    id: 'q-1',
    bookId: 'book-free',
    type: 'single',
    stem: '根据现行《公司法》，有限责任公司全体股东认缴的出资额应当自公司成立之日起几年内缴足？',
    options: ['三年内', '五年内', '十年内', '无期限限制'],
    answer: 1,
    explanation: '2023 年新修订《公司法》第 47 条规定五年内缴足。',
    sourceRef: '原题本第 12 题',
    version: 1,
    revisions: [makeRevision()],
    ...overrides,
  } as Question;
}

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return {
    queryClient,
    Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(QueryClientProvider, { client: queryClient }, children);
    },
  };
}

beforeEach(() => {
  if (typeof HTMLDialogElement !== 'undefined') {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute('open', '');
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close(returnValue?: string) {
        if (returnValue !== undefined) {
          this.returnValue = returnValue;
        }
        this.removeAttribute('open');
        this.dispatchEvent(new Event('close'));
      };
    }
  }
});

afterEach(async () => {
  onlineManager.setOnline(true);
  cleanup();
  vi.restoreAllMocks();
  await db.transaction(
    'rw',
    [
      db.books,
      db.bookMeta,
      db.questions,
      db.revisions,
      db.guestReviews,
      db.preferences,
      db.pendingReviews,
    ],
    async () => {
      await db.books.clear();
      await db.bookMeta.clear();
      await db.questions.clear();
      await db.revisions.clear();
      await db.guestReviews.clear();
      await db.preferences.clear();
      await db.pendingReviews.clear();
    },
  );
});

describe('Dexie versioned cache & logout isolation', () => {
  it('syncs books only when version or unlock state changes and clears paid books on logout', async () => {
    const testDb = new ChangshiDb(`changshi-sync-${Date.now()}`);
    try {
      const freeBook = makeBook({ id: 'book-free', access: 'free', version: 1, unlocked: true });
      const paidBookLocked = makeBook({
        id: 'book-paid',
        name: '02 法律常识',
        access: 'paid',
        sort: 2,
        version: 1,
        questionCount: 20,
        trialLimit: 10,
        unlocked: false,
      });

      const qFreeV1 = makeQuestion({ id: 'q-free-1', bookId: 'book-free' });
      const qFreeV2 = makeQuestion({
        id: 'q-free-1',
        bookId: 'book-free',
        stem: '新版题干：五年内缴足出资额',
        version: 2,
      });
      const qPaidTrial = makeQuestion({
        id: 'q-paid-1',
        bookId: 'book-paid',
        stem: '刑法修正案相关题目',
        revisions: [makeRevision({ id: 'rev-paid-1', questionId: 'q-paid-1' })],
      });
      const qPaidFull = makeQuestion({
        id: 'q-paid-11',
        bookId: 'book-paid',
        stem: '付费册第 11 题',
        revisions: [],
      });

      const fetchedBookIds: string[] = [];
      const fetcher = vi.fn(async (book: BookSummary) => {
        fetchedBookIds.push(`${book.id}@v${book.version}:${book.unlocked ? 'u' : 'l'}`);
        if (book.id === 'book-free') {
          return {
            status: 200 as const,
            etag: `"book-free-v${book.version}-full"`,
            data: {
              book,
              questions: [book.version === 1 ? qFreeV1 : qFreeV2],
              truncated: false,
              totalCount: 1,
              trialLimit: null,
            } satisfies BookQuestionsResponse,
          };
        }
        return {
          status: 200 as const,
          etag: `"book-paid-v${book.version}-${book.unlocked ? 'full' : 'trial'}"`,
          data: {
            book,
            questions: book.unlocked ? [qPaidTrial, qPaidFull] : [qPaidTrial],
            truncated: !book.unlocked,
            totalCount: 2,
            trialLimit: book.unlocked ? null : 10,
          } satisfies BookQuestionsResponse,
        };
      });

      const first = await syncBooksAndQuestions([freeBook, paidBookLocked], fetcher, testDb);
      expect(first.updatedBookIds).toEqual(['book-free', 'book-paid']);
      expect(fetcher).toHaveBeenCalledTimes(2);

      const second = await syncBooksAndQuestions([freeBook, paidBookLocked], fetcher, testDb);
      expect(second.updatedBookIds).toEqual([]);
      expect(second.skippedBookIds).toEqual(['book-free', 'book-paid']);
      expect(fetcher).toHaveBeenCalledTimes(2);

      const freeBookV2 = { ...freeBook, version: 2 };
      const paidBookUnlocked = { ...paidBookLocked, unlocked: true };
      const third = await syncBooksAndQuestions([freeBookV2, paidBookUnlocked], fetcher, testDb);
      expect(third.updatedBookIds).toEqual(['book-free', 'book-paid']);
      expect(fetcher).toHaveBeenCalledTimes(4);

      const cachedFree = await getCachedQuestions('book-free', testDb);
      expect(cachedFree[0]?.stem).toContain('新版题干');
      const cachedPaid = await getCachedQuestions('book-paid', testDb);
      expect(cachedPaid).toHaveLength(2);

      await enqueuePendingReview(
        {
          id: '11111111-1111-4111-8111-111111111111',
          questionId: 'q-paid-11',
          rating: 3,
          source: 'solo',
          reviewedAt: '2026-12-06T08:00:00.000Z',
        },
        testDb,
      );
      expect(await listPendingReviews(testDb)).toHaveLength(1);

      await clearAuthScopedCache(testDb);
      expect(await listPendingReviews(testDb)).toHaveLength(0);
      expect(await getCachedQuestions('book-paid', testDb)).toHaveLength(0);
      expect(await getCachedQuestions('book-free', testDb)).toHaveLength(1);
      const booksAfterLogout = await getCachedBooks(testDb);
      expect(booksAfterLogout.find((b) => b.id === 'book-paid')?.unlocked).toBe(false);
      expect(await testDb.revisions.get('rev-paid-1')).toBeUndefined();
    } finally {
      await testDb.delete();
    }
  });
});

describe('Local search across stem, options, answer, explanation, sourceRef, and revisions', () => {
  it('matches all searchable fields and surfaces hasRevision metadata', async () => {
    const testDb = new ChangshiDb(`changshi-search-${Date.now()}`);
    try {
      const book = makeBook();
      const qLaw = makeQuestion({
        id: 'q-law',
        stem: '有限责任公司的认缴出资期限规则是什么？',
        options: ['三年', '五年', '十年', '无期限'],
        answer: 1,
        explanation: '依据现行公司法规定。',
        sourceRef: '原题本第 101 题',
        revisions: [
          makeRevision({
            id: 'rev-law',
            questionId: 'q-law',
            basis: '《中华人民共和国公司法》第47条',
          }),
        ],
      });
      const qArt = {
        id: 'q-art',
        bookId: book.id,
        type: 'judge' as const,
        stem: '《清明上河图》描绘的是北宋汴京风貌。',
        options: ['对', '错'] as ['对', '错'],
        answer: true,
        explanation: '张择端绘于北宋时期，展现汴京清明时节繁华景象。',
        sourceRef: '历史高频第 8 题',
        version: 1,
        revisions: [],
      };
      const qGeo = {
        id: 'q-geo',
        bookId: book.id,
        type: 'recall' as const,
        stem: '世界最高峰的最新官方高程是多少？',
        answer: '珠峰 8848.86 米',
        explanation: '2020 年中尼共同宣布珠穆朗玛峰新高程。',
        sourceRef: '地理考点第 3 题',
        version: 1,
        revisions: [],
      };

      await replaceBookQuestionsCache(
        {
          book,
          questions: [qLaw, qArt, qGeo],
          truncated: false,
          totalCount: 3,
          trialLimit: null,
        },
        null,
        testDb,
      );

      const byRevisionBasis = await searchCachedQuestions('公司法', { database: testDb });
      expect(byRevisionBasis).toHaveLength(1);
      expect(byRevisionBasis[0]?.question.id).toBe('q-law');
      expect(byRevisionBasis[0]?.hasRevision).toBe(true);
      expect(byRevisionBasis[0]?.matchedFields).toContain('revision');

      const byAnswer = await searchCachedQuestions('8848.86', { database: testDb });
      expect(byAnswer).toHaveLength(1);
      expect(byAnswer[0]?.question.id).toBe('q-geo');
      expect(byAnswer[0]?.matchedFields).toContain('answer');

      const byExplanation = await searchCachedQuestions('张择端', { database: testDb });
      expect(byExplanation).toHaveLength(1);
      expect(byExplanation[0]?.question.id).toBe('q-art');

      const bySourceRef = await searchCachedQuestions('历史高频第 8 题', { database: testDb });
      expect(bySourceRef).toHaveLength(1);
      expect(bySourceRef[0]?.question.id).toBe('q-art');

      const byOption = searchQuestions([qLaw, qArt, qGeo], '无期限');
      expect(byOption[0]?.matchedFields).toContain('options');
    } finally {
      await testDb.delete();
    }
  });

  it('searches 1000 questions across 50 Chinese queries under p95 <= 30 ms', () => {
    const keywords = [
      '公司法', '刑法', '民法典', '宪法', '珠峰', '清明上河图', '行政法', '诉讼法',
      '劳动合同', '消费者', '物权', '侵权', '选举权', '国徽', '黄河', '长江',
      '丝绸之路', '科举', '唐诗', '宋词', '青藏高原', '量子', '卫星', '芯片',
      '宏观调控', '财政政策', '货币政策', '通货膨胀', '乡村振兴', '碳达峰',
      '故宫', '兵马俑', '敦煌', '甲骨文', '造纸术', '印刷术', '指南针', '火药',
      '二十四节气', '端午', '中秋', '春节', '中医', '本草纲目', '史记', '资治通鉴',
      '南水北调', '西气东输', '港珠澳大桥', '空间站',
    ];
    const questions: Question[] = Array.from({ length: 1000 }, (_, i) => {
      const kw = keywords[i % keywords.length]!;
      return makeQuestion({
        id: `q-bench-${String(i).padStart(4, '0')}`,
        stem: `第 ${i + 1} 题：关于「${kw}」在公考常识中的核心考点表述正确的是？`,
        options: [`${kw}基础原则`, `${kw}例外情形`, '无关干扰项一', '无关干扰项二'],
        answer: 0,
        explanation: `考查${kw}相关高频常识知识点与易错辨析。`,
        revisions:
          i % 10 === 0
            ? [
                makeRevision({
                  id: `rev-bench-${i}`,
                  questionId: `q-bench-${String(i).padStart(4, '0')}`,
                  reason: `${kw}最新规范更新`,
                }),
              ]
            : [],
      });
    });

    const index = buildSearchIndex(questions);
    const durations: number[] = [];
    for (const kw of keywords) {
      const t0 = performance.now();
      const hits = searchIndexedQuestions(index, kw, 50);
      const dt = performance.now() - t0;
      durations.push(dt);
      expect(hits.length).toBeGreaterThan(0);
    }

    const sorted = [...durations].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
    expect(p95).toBeLessThanOrEqual(30);
  });
});

describe('Typed hc<AppType> API client', () => {
  it('sends credentials include, parses ApiClientError with Retry-After, and handles 304', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, init });

      if (url.includes('/api/auth/send-code')) {
        return new Response(
          JSON.stringify({ error: 'RATE_LIMITED', message: '发送过于频繁' }),
          {
            status: 429,
            headers: {
              'Content-Type': 'application/json',
              'Retry-After': '45',
            },
          },
        );
      }

      if (url.includes('/api/books/book-free/questions')) {
        return new Response(null, {
          status: 304,
          headers: { ETag: '"book-free-v1-full"' },
        });
      }

      return new Response(
        JSON.stringify({
          status: 'ok',
          service: 'changshi-server',
          timestamp: '2026-12-06T00:00:00.000Z',
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    };

    const client = createApiClient({
      baseUrl: 'http://localhost:3001',
      fetch: mockFetch,
    });
    const api = createApiMethods(client);

    const health = await api.fetchHealth();
    expect(health.status).toBe('ok');
    expect(calls[0]?.init?.credentials).toBe('include');

    await expect(
      api.authSendCode({ email: 'a@example.com', purpose: 'register' }),
    ).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      message: '发送过于频繁',
      retryAfter: 45,
    } satisfies Partial<ApiClientError>);

    const cachedResp = await api.fetchBookQuestions('book-free', {
      version: 1,
      etag: '"book-free-v1-full"',
    });
    expect(cachedResp).toEqual({
      status: 304,
      etag: '"book-free-v1-full"',
    });
  });
});

describe('Guest progress, optimistic updates, offline retry & merge idempotency', () => {
  it('flushes pending reviews idempotently, keeps transient failures, and drops permanent 403/404', async () => {
    const testDb = new ChangshiDb(`changshi-pending-${Date.now()}`);
    try {
      await enqueuePendingReview(
        {
          id: '11111111-1111-4111-8111-111111111111',
          questionId: 'q-ok',
          rating: 3,
          source: 'solo',
          reviewedAt: '2026-12-06T08:00:00.000Z',
        },
        testDb,
      );
      await enqueuePendingReview(
        {
          id: '22222222-2222-4222-8222-222222222222',
          questionId: 'q-forbidden',
          rating: 3,
          source: 'solo',
          reviewedAt: '2026-12-06T08:01:00.000Z',
        },
        testDb,
      );
      await enqueuePendingReview(
        {
          id: '33333333-3333-4333-8333-333333333333',
          questionId: 'q-flaky',
          rating: 1,
          source: 'solo',
          reviewedAt: '2026-12-06T08:02:00.000Z',
        },
        testDb,
      );

      let flakyAttempts = 0;
      const submitter = vi.fn(async (input) => {
        if (input.questionId === 'q-forbidden') {
          throw new ApiClientError({
            status: 403,
            code: 'QUESTION_FORBIDDEN',
            message: '付费题未解锁',
          });
        }
        if (input.questionId === 'q-flaky' && flakyAttempts === 0) {
          flakyAttempts += 1;
          throw new ApiClientError({
            status: 0,
            code: 'NETWORK_ERROR',
            message: '网络中断',
            isNetworkError: true,
          });
        }
        return {
          duplicate: false,
          cardState: {
            questionId: input.questionId,
            fsrsState: { state: 2, reps: 1, lapses: 0 },
            dueAt: '2026-12-08T08:00:00.000Z',
            updatedAt: input.reviewedAt,
            mastered: true,
            reps: 1,
            lapses: 0,
          },
        };
      });

      const firstRun = await flushPendingReviews({ database: testDb, submitter });
      expect(firstRun.flushedCount).toBe(1);
      expect(firstRun.droppedCount).toBe(1);
      expect(firstRun.failedCount).toBe(1);
      expect(firstRun.remainingCount).toBe(1);

      const secondRun = await flushPendingReviews({ database: testDb, submitter });
      expect(secondRun.flushedCount).toBe(1);
      expect(secondRun.remainingCount).toBe(0);
    } finally {
      await testDb.delete();
    }
  });

  it('keeps guest reviews intact when import-guest fails and clears only on success', async () => {
    const testDb = new ChangshiDb(`changshi-merge-${Date.now()}`);
    try {
      await addGuestReview(
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          questionId: 'q-1',
          rating: 3,
          source: 'solo',
          reviewedAt: '2026-12-06T09:00:00.000Z',
        },
        testDb,
      );

      await expect(
        mergeGuestReviewsIntoAccount({
          database: testDb,
          importer: async () => {
            throw new ApiClientError({
              status: 500,
              code: 'SERVER_ERROR',
              message: '服务暂不可用',
            });
          },
        }),
      ).rejects.toThrow('服务暂不可用');
      expect(await listGuestReviews(testDb)).toHaveLength(1);

      const emptyProgress: ProgressResponse = {
        cardStates: [],
        bookProgress: [],
        dueCount: 0,
        masteredCount: 1,
        streakDays: 1,
        accuracy: 1,
        totalReviews: 1,
        dailyCounts: [],
      };
      const merged = await mergeGuestReviewsIntoAccount({
        database: testDb,
        importer: async ({ reviews }) => ({
          importedCount: reviews.length,
          skippedCount: 0,
          progress: emptyProgress,
        }),
      });
      expect(merged.importedCount).toBe(1);
      expect(await listGuestReviews(testDb)).toHaveLength(0);
    } finally {
      await testDb.delete();
    }
  });

  it('computes guest FSRS summary and applies optimistic review updates', async () => {
    const book = makeBook();
    const q1 = makeQuestion({ id: 'q-1', bookId: book.id });
    const q2 = makeQuestion({ id: 'q-2', bookId: book.id });

    const { progress } = await computeGuestProgressSummary({
      books: [book],
      questions: [q1, q2],
      guestReviews: [
        {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          questionId: 'q-1',
          rating: 3,
          source: 'solo',
          reviewedAt: '2026-12-06T09:00:00.000Z',
        },
      ],
      now: new Date('2026-12-06T10:00:00.000Z'),
    });

    expect(progress.totalReviews).toBe(1);
    expect(progress.accuracy).toBe(1);
    expect(progress.streakDays).toBe(1);
    expect(progress.cardStates).toHaveLength(1);

    const nextCard = await computeNextCardState({
      questionId: 'q-2',
      bookId: book.id,
      rating: 1,
      reviewedAt: new Date('2026-12-06T10:05:00.000Z'),
    });
    const optimistic = applyOptimisticReviewToProgress({
      progress,
      nextCardState: nextCard,
      rating: 1,
      reviewedAt: new Date('2026-12-06T10:05:00.000Z'),
      now: new Date('2026-12-06T10:05:00.000Z'),
    });
    expect(optimistic.totalReviews).toBe(2);
    expect(optimistic.accuracy).toBeCloseTo(0.5);
    expect(optimistic.cardStates).toHaveLength(2);
  });

  it('handles authenticated optimistic review + offline queue fallback via useStudyProgress', async () => {
    const book = makeBook();
    const q1 = makeQuestion({ id: 'q-1', bookId: book.id });
    await replaceBookQuestionsCache({
      book,
      questions: [q1],
      truncated: false,
      totalCount: 1,
      trialLimit: null,
    });

    const initialProgress: ProgressResponse = {
      cardStates: [],
      bookProgress: [
        {
          bookId: book.id,
          totalCount: 1,
          learnedCount: 0,
          masteredCount: 0,
          dueCount: 0,
        },
      ],
      dueCount: 0,
      masteredCount: 0,
      streakDays: 0,
      accuracy: 0,
      totalReviews: 0,
      dailyCounts: [
        { dayKey: '2026-12-06', total: 0, correct: 0 },
      ],
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/auth/me')) {
        return new Response(
          JSON.stringify({
            user: {
              id: '99999999-9999-4999-8999-999999999999',
              email: 'tester@example.com',
              maskedEmail: 'te***@example.com',
              entitled: false,
              createdAt: '2026-12-06T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/books')) {
        return new Response(JSON.stringify({ books: [book] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/progress')) {
        return new Response(JSON.stringify(initialProgress), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/reviews')) {
        throw new TypeError('Failed to fetch');
      }
      return new Response(null, { status: 304 });
    });

    const { Wrapper } = createWrapper();
    let latestHook!: ReturnType<typeof useStudyProgress>;

    function Probe() {
      latestHook = useStudyProgress();
      return createElement(
        'div',
        null,
        createElement('span', { 'data-testid': 'mode' }, latestHook.mode),
        createElement(
          'span',
          { 'data-testid': 'total-reviews' },
          String(latestHook.progress.totalReviews),
        ),
        createElement(
          'span',
          { 'data-testid': 'pending-count' },
          String(latestHook.pendingReviewCount),
        ),
      );
    }

    render(createElement(Wrapper, null, createElement(Probe)));

    await waitFor(() => {
      expect(screen.getByTestId('mode').textContent).toBe('authenticated');
    });

    let outcome!: Awaited<ReturnType<typeof latestHook.recordReview>>;
    await act(async () => {
      outcome = await latestHook.recordReview({
        questionId: 'q-1',
        rating: 3,
      });
    });

    expect(outcome.queuedOffline).toBe(true);
    await waitFor(() => {
      expect(screen.getByTestId('total-reviews').textContent).toBe('1');
      expect(screen.getByTestId('pending-count').textContent).toBe('1');
    });
    expect(await listPendingReviews()).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalled();
  });
});

describe('usePreferences DOM sync & persistence', () => {
  it('updates meta[name="color-scheme"], data-font-size, and clamps dailyNewLimit', async () => {
    const { Wrapper } = createWrapper();

    function PrefsProbe() {
      const { preferences, setColorScheme, setFontSize, setDailyNewLimit } =
        usePreferences();
      return createElement(
        'div',
        null,
        createElement(
          'span',
          { 'data-testid': 'limit' },
          String(preferences.dailyNewLimit),
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => void setColorScheme('dark') },
          '切深色',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => void setFontSize('large') },
          '切大字',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => void setDailyNewLimit(99) },
          '设上限',
        ),
      );
    }

    render(createElement(Wrapper, null, createElement(PrefsProbe)));

    fireEvent.click(screen.getByText('切深色'));
    fireEvent.click(screen.getByText('切大字'));
    fireEvent.click(screen.getByText('设上限'));

    await waitFor(() => {
      const meta = document.querySelector<HTMLMetaElement>(
        'meta[name="color-scheme"]',
      );
      expect(meta?.content).toBe('dark');
      expect(document.documentElement.dataset.colorScheme).toBe('dark');
      expect(document.documentElement.dataset.fontSize).toBe('large');
      expect(screen.getByTestId('limit').textContent).toBe('50');
    });

    const persisted = await getPreferences();
    expect(persisted).toEqual({
      dailyNewLimit: 50,
      fontSize: 'large',
      colorScheme: 'dark',
    });

    applyPreferencesToDom({ fontSize: 'normal', colorScheme: 'system' });
    expect(
      document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
        ?.content,
    ).toBe('light dark');
  });
});

describe('Accessible native <dialog> components & RevisionDiffBlock', () => {
  it('renders RevisionDiffBlock with red/green diff and external basis link', () => {
    render(createElement(RevisionDiffBlock, { revision: makeRevision() }));
    expect(screen.getByText('法条修订')).toBeTruthy();
    expect(screen.getByText('旧答案')).toBeTruthy();
    expect(screen.getByText('现答案')).toBeTruthy();
    const link = screen.getByText('查看原文') as HTMLAnchorElement;
    expect(link.href).toBe('https://flk.npc.gov.cn/');
  });

  it('opens SearchOverlay, shows 6 hot topics, searches Dexie, and closes on backdrop click', async () => {
    const book = makeBook();
    await replaceBookQuestionsCache({
      book,
      questions: [makeQuestion()],
      truncated: false,
      totalCount: 1,
      trialLimit: null,
    });

    const onClose = vi.fn();
    render(createElement(SearchOverlay, { open: true, onClose }));

    for (const topic of HOT_SEARCH_TOPICS) {
      expect(screen.getByRole('button', { name: topic })).toBeTruthy();
    }

    fireEvent.click(screen.getByRole('button', { name: '公司法' }));
    await waitFor(() => {
      expect(screen.getByText(/共 1 条匹配/)).toBeTruthy();
      expect(screen.getByText('已修订')).toBeTruthy();
    });

    const dialog = document.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('opens RevisionSamplesDrawer, displays samples, and closes on dialog close event', async () => {
    const samplesPayload: RevisionSamplesResponse = {
      samples: [
        {
          revision: makeRevision(),
          questionId: 'q-1',
          bookId: 'book-free',
          bookName: '01 高频体验池',
          stem: '新公司法认缴期限是多少年？',
          sourceRef: '原题本第 12 题',
        },
      ],
      verifiedCount: 110,
      revisedCount: 5,
      totalCount: 110,
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(samplesPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const { Wrapper } = createWrapper();
    const onClose = vi.fn();

    render(
      createElement(
        Wrapper,
        null,
        createElement(RevisionSamplesDrawer, { open: true, onClose }),
      ),
    );

    await waitFor(() => {
      expect(screen.getByText(/已核对 110 题 · 已修订 5 题/)).toBeTruthy();
      expect(screen.getByText('新公司法认缴期限是多少年？')).toBeTruthy();
    });

    const dialog = document.querySelector('dialog')!;
    dialog.close();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('validates AuthModal register flow, shows 60s countdown, and closes on backdrop', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/auth/me')) {
        return new Response(JSON.stringify({ user: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/auth/send-code')) {
        return new Response(
          JSON.stringify({ ok: true, cooldownSeconds: 60, expiresInSeconds: 600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const { Wrapper } = createWrapper();
    const onClose = vi.fn();

    render(
      createElement(
        Wrapper,
        null,
        createElement(AuthModal, {
          open: true,
          initialMode: 'register',
          guestReviewCount: 10,
          onClose,
        }),
      ),
    );

    expect(screen.getByText(/合并本机 10 条游客复习记录/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('邮箱地址'), {
      target: { value: 'student@example.com' },
    });
    fireEvent.change(screen.getByLabelText('密码'), {
      target: { value: 'short' },
    });
    fireEvent.click(screen.getByRole('button', { name: /完成注册并合并 10 条记录/ }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('密码长度至少为 8 位');

    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
    await waitFor(() => {
      const btn = screen.getByRole('button', { name: /60s 后重发/ }) as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
    });

    const dialog = document.querySelector('dialog')!;
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('displays the newest non-verified revision in SearchOverlay when multiple revisions exist', async () => {
    const book = makeBook();
    const qMulti = makeQuestion({
      id: 'q-multi-rev',
      revisions: [
        makeRevision({
          id: 'rev-old',
          questionId: 'q-multi-rev',
          kind: 'law',
          reason: '旧版法条修订原因',
          createdAt: '2026-01-01T00:00:00.000Z',
        }),
        makeRevision({
          id: 'rev-latest',
          questionId: 'q-multi-rev',
          kind: 'correct',
          reason: '最新权威勘误修订原因',
          createdAt: '2026-06-01T00:00:00.000Z',
        }),
        makeRevision({
          id: 'rev-verified',
          questionId: 'q-multi-rev',
          kind: 'verified',
          reason: '二次核验通过记录',
          createdAt: '2026-12-01T00:00:00.000Z',
        }),
      ],
    });
    await replaceBookQuestionsCache({
      book,
      questions: [qMulti],
      truncated: false,
      totalCount: 1,
      trialLimit: null,
    });

    render(
      createElement(SearchOverlay, {
        open: true,
        initialQuery: '公司法',
        onClose: vi.fn(),
      }),
    );

    await waitFor(() => {
      expect(screen.getByText('最新权威勘误修订原因')).toBeTruthy();
    });
    expect(screen.queryByText('旧版法条修订原因')).toBeNull();
    expect(screen.queryByText('二次核验通过记录')).toBeNull();
  });
});

describe('Offline networkMode, logout cache eviction, auto-merge, and guest re-defer regressions', () => {
  it('evicts paid book questions from QueryClient memory and Dexie on offline logout', async () => {
    const freeBook = makeBook({
      id: 'book-free',
      access: 'free',
      unlocked: true,
    });
    const paidBook = makeBook({
      id: 'book-paid',
      name: '02 法律常识',
      access: 'paid',
      sort: 2,
      questionCount: 20,
      trialLimit: 10,
      unlocked: true,
    });
    const qFree = makeQuestion({ id: 'q-free-1', bookId: 'book-free' });
    const qPaid11 = makeQuestion({
      id: 'q-paid-11',
      bookId: 'book-paid',
      stem: '付费册第 11 题核心考点',
      revisions: [],
    });

    await replaceBookQuestionsCache({
      book: freeBook,
      questions: [qFree],
      truncated: false,
      totalCount: 1,
      trialLimit: null,
    });
    await replaceBookQuestionsCache({
      book: paidBook,
      questions: [qPaid11],
      truncated: false,
      totalCount: 1,
      trialLimit: null,
    });
    await enqueuePendingReview({
      id: '11111111-1111-4111-8111-111111111112',
      questionId: 'q-paid-11',
      rating: 3,
      source: 'solo',
      reviewedAt: '2026-12-06T08:00:00.000Z',
    });

    vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      new TypeError('Failed to fetch'),
    );

    const { queryClient, Wrapper } = createWrapper();
    queryClient.setQueryData(AUTH_ME_QUERY_KEY, {
      user: {
        id: 'user-paid-1',
        email: 'paid@example.com',
        maskedEmail: 'pa***@example.com',
        entitled: true,
        createdAt: '2026-12-06T00:00:00.000Z',
      },
    });
    queryClient.setQueryData(bookQuestionsQueryKey('book-paid'), {
      book: paidBook,
      questions: [qPaid11],
      truncated: false,
      totalCount: 1,
      trialLimit: null,
    } satisfies BookQuestionsResponse);
    queryClient.setQueryData(CACHED_QUESTIONS_QUERY_KEY, [qFree, qPaid11]);
    queryClient.setQueryData(BOOKS_QUERY_KEY, [freeBook, paidBook]);
    queryClient.setQueryData(SERVER_PROGRESS_QUERY_KEY, {
      cardStates: [],
      bookProgress: [],
      dueCount: 0,
      masteredCount: 1,
      streakDays: 1,
      accuracy: 1,
      totalReviews: 1,
      dailyCounts: [],
    } satisfies ProgressResponse);
    queryClient.setQueryData(PENDING_REVIEWS_QUERY_KEY, []);
    queryClient.setQueryData(UNLOCK_CONFIG_QUERY_KEY, {
      trialLimit: 10,
      priceYuan: 19.9,
      purchaseUrl: 'https://example.com',
      purchaseTip: '提示',
    });

    let latestAuth!: ReturnType<typeof useAuth>;
    function AuthProbe() {
      latestAuth = useAuth();
      return createElement(
        'div',
        null,
        createElement(
          'span',
          { 'data-testid': 'auth-state' },
          latestAuth.isAuthenticated ? 'in' : 'out',
        ),
        createElement(
          'span',
          { 'data-testid': 'logging-out' },
          latestAuth.isLoggingOut ? 'yes' : 'no',
        ),
      );
    }

    onlineManager.setOnline(false);
    render(createElement(Wrapper, null, createElement(AuthProbe)));
    expect(screen.getByTestId('auth-state').textContent).toBe('in');

    await act(async () => {
      await latestAuth.logout();
    });

    await waitFor(() => {
      expect(screen.getByTestId('auth-state').textContent).toBe('out');
      expect(screen.getByTestId('logging-out').textContent).toBe('no');
    });

    expect(
      queryClient.getQueryData(bookQuestionsQueryKey('book-paid')),
    ).toBeUndefined();
    expect(
      queryClient.getQueryCache().findAll({ queryKey: ['book-questions'] }),
    ).toHaveLength(0);
    expect(queryClient.getQueryData(CACHED_QUESTIONS_QUERY_KEY)).toBeUndefined();
    expect(queryClient.getQueryData(BOOKS_QUERY_KEY)).toBeUndefined();
    expect(queryClient.getQueryData(SERVER_PROGRESS_QUERY_KEY)).toBeUndefined();
    expect(queryClient.getQueryData(PENDING_REVIEWS_QUERY_KEY)).toBeUndefined();
    expect(queryClient.getQueryData(UNLOCK_CONFIG_QUERY_KEY)).toBeUndefined();

    expect(await getCachedQuestions('book-paid')).toHaveLength(0);
    expect(await getCachedQuestions('book-free')).toHaveLength(1);
    expect(await listPendingReviews()).toHaveLength(0);
    const booksAfter = await getCachedBooks();
    expect(booksAfter.find((b) => b.id === 'book-paid')?.unlocked).toBe(false);
  });

  it('persists and reloads usePreferences in Dexie while offline', async () => {
    onlineManager.setOnline(false);

    const first = createWrapper();
    function PrefsOfflineProbe() {
      const { preferences, isSaving, setDailyNewLimit, setFontSize, setColorScheme } =
        usePreferences();
      return createElement(
        'div',
        null,
        createElement('span', { 'data-testid': 'offline-limit' }, String(preferences.dailyNewLimit)),
        createElement('span', { 'data-testid': 'offline-font' }, preferences.fontSize),
        createElement('span', { 'data-testid': 'offline-scheme' }, preferences.colorScheme),
        createElement('span', { 'data-testid': 'offline-saving' }, isSaving ? 'yes' : 'no'),
        createElement(
          'button',
          {
            type: 'button',
            onClick: () => {
              void setDailyNewLimit(35);
              void setFontSize('large');
              void setColorScheme('dark');
            },
          },
          '离线保存',
        ),
      );
    }

    const view = render(
      createElement(first.Wrapper, null, createElement(PrefsOfflineProbe)),
    );
    fireEvent.click(screen.getByText('离线保存'));

    await waitFor(async () => {
      expect(screen.getByTestId('offline-saving').textContent).toBe('no');
      expect(screen.getByTestId('offline-limit').textContent).toBe('35');
      expect(await getPreferences()).toEqual({
        dailyNewLimit: 35,
        fontSize: 'large',
        colorScheme: 'dark',
      });
    });

    view.unmount();

    const reloaded = createWrapper();
    render(
      createElement(reloaded.Wrapper, null, createElement(PrefsOfflineProbe)),
    );
    await waitFor(() => {
      expect(screen.getByTestId('offline-limit').textContent).toBe('35');
      expect(screen.getByTestId('offline-font').textContent).toBe('large');
      expect(screen.getByTestId('offline-scheme').textContent).toBe('dark');
    });
  });

  it('recomputes guestComputedQuery when re-deferring the exact same question keys offline', async () => {
    const book = makeBook({
      id: 'book-free',
      questionCount: 35,
    });
    const questions = Array.from({ length: 35 }, (_, i) =>
      makeQuestion({
        id: `q-defer-${String(i + 1).padStart(2, '0')}`,
        bookId: book.id,
        revisions: [],
      }),
    );
    await replaceBookQuestionsCache({
      book,
      questions,
      truncated: false,
      totalCount: 35,
      trialLimit: null,
    });

    const oldReviewedAt = new Date(
      Date.now() - 30 * 24 * 60 * 60 * 1000,
    ).toISOString();
    for (let i = 0; i < questions.length; i += 1) {
      await addGuestReview({
        id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        questionId: questions[i]!.id,
        rating: 1,
        source: 'solo',
        reviewedAt: oldReviewedAt,
      });
    }

    const expiredDueAt = new Date(
      Date.now() - 2 * 60 * 60 * 1000,
    ).toISOString();
    const previousDeferredAt = new Date(
      Date.now() - 5 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const initialOverrides: Record<
      string,
      { readonly dueAt: string; readonly deferredAt: string }
    > = {};
    for (let i = 20; i < 35; i += 1) {
      initialOverrides[questions[i]!.id] = {
        dueAt: expiredDueAt,
        deferredAt: previousDeferredAt,
      };
    }
    await saveGuestDeferOverrides(initialOverrides);

    vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      new TypeError('Failed to fetch'),
    );
    onlineManager.setOnline(false);

    const { Wrapper } = createWrapper();
    let latestProgress!: ReturnType<typeof useStudyProgress>;

    function DeferProbe() {
      latestProgress = useStudyProgress();
      return createElement(
        'div',
        null,
        createElement(
          'span',
          { 'data-testid': 'guest-due' },
          String(latestProgress.progress.dueCount),
        ),
        createElement(
          'span',
          { 'data-testid': 'offer-defer' },
          latestProgress.shouldOfferDefer ? 'yes' : 'no',
        ),
      );
    }

    render(createElement(Wrapper, null, createElement(DeferProbe)));

    await waitFor(() => {
      expect(screen.getByTestId('guest-due').textContent).toBe('35');
      expect(screen.getByTestId('offer-defer').textContent).toBe('yes');
    });

    let deferOutcome!: Awaited<ReturnType<typeof latestProgress.deferBacklog>>;
    await act(async () => {
      deferOutcome = await latestProgress.deferBacklog();
    });

    expect(deferOutcome.applied).toBe(true);
    expect(deferOutcome.deferredCount).toBe(15);

    const updatedOverrides = await getGuestDeferOverrides();
    expect(Object.keys(updatedOverrides).sort()).toEqual(
      Object.keys(initialOverrides).sort(),
    );

    await waitFor(() => {
      expect(screen.getByTestId('guest-due').textContent).toBe('20');
      expect(screen.getByTestId('offer-defer').textContent).toBe('no');
    });
  });

  it('auto-merges stranded guestReviews once when an active authenticated session restores', async () => {
    await addGuestReview({
      id: 'cccccccc-cccc-4ccc-8ccc-000000000001',
      questionId: 'q-1',
      rating: 3,
      source: 'solo',
      reviewedAt: '2026-12-06T09:00:00.000Z',
    });
    await addGuestReview({
      id: 'cccccccc-cccc-4ccc-8ccc-000000000002',
      questionId: 'q-2',
      rating: 1,
      source: 'solo',
      reviewedAt: '2026-12-06T09:01:00.000Z',
    });

    const mergedProgress: ProgressResponse = {
      cardStates: [],
      bookProgress: [],
      dueCount: 0,
      masteredCount: 1,
      streakDays: 1,
      accuracy: 0.5,
      totalReviews: 2,
      dailyCounts: [{ dayKey: '2026-12-06', total: 2, correct: 1 }],
    };

    let importCalls = 0;
    let importedIds: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.endsWith('/api/auth/me')) {
        return new Response(
          JSON.stringify({
            user: {
              id: 'user-restored-1',
              email: 'restored@example.com',
              maskedEmail: 're***@example.com',
              entitled: false,
              createdAt: '2026-12-06T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/reviews/import-guest')) {
        importCalls += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          reviews?: Array<{ id: string }>;
        };
        importedIds = (body.reviews ?? []).map((r) => r.id);
        return new Response(
          JSON.stringify({
            importedCount: importedIds.length,
            skippedCount: 0,
            progress: mergedProgress,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/progress')) {
        return new Response(
          JSON.stringify(
            importCalls > 0
              ? mergedProgress
              : {
                  ...mergedProgress,
                  totalReviews: 0,
                  masteredCount: 0,
                },
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/books')) {
        return new Response(JSON.stringify({ books: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(null, { status: 304 });
    });

    const { Wrapper } = createWrapper();
    function RestoreProbe() {
      const study = useStudyProgress();
      return createElement(
        'div',
        null,
        createElement('span', { 'data-testid': 'restore-mode' }, study.mode),
        createElement(
          'span',
          { 'data-testid': 'restore-total' },
          String(study.progress.totalReviews),
        ),
        createElement(
          'span',
          { 'data-testid': 'restore-guest-count' },
          String(study.guestReviewCount),
        ),
      );
    }

    render(createElement(Wrapper, null, createElement(RestoreProbe)));

    await waitFor(() => {
      expect(screen.getByTestId('restore-mode').textContent).toBe(
        'authenticated',
      );
      expect(screen.getByTestId('restore-total').textContent).toBe('2');
      expect(screen.getByTestId('restore-guest-count').textContent).toBe('0');
    });

    expect(importCalls).toBe(1);
    expect(importedIds).toEqual([
      'cccccccc-cccc-4ccc-8ccc-000000000001',
      'cccccccc-cccc-4ccc-8ccc-000000000002',
    ]);
    expect(await listGuestReviews()).toHaveLength(0);
  });
});
