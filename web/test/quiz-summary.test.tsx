import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react';
import { createElement, type ReactNode } from 'react';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
} from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BookQuestionsResponse,
  BookSummary,
  ProgressResponse,
  Question,
  QuestionRevision,
} from '@changshi/shared/schemas';
import { db } from '../src/db/dexie';
import {
  addGuestReview,
  listGuestReviews,
  replaceBookQuestionsCache,
  saveCachedBooks,
} from '../src/db/repository';
import { SubPageShell } from '../src/layouts/SubPageShell';
import QuizPage from '../src/pages/QuizPage';
import SummaryPage, { type QuizSessionSummary } from '../src/pages/SummaryPage';

function makeBook(overrides: Partial<BookSummary> = {}): BookSummary {
  return {
    id: '01-trial',
    name: '01 高频体验池',
    description: '免费精选高频常识',
    access: 'free',
    sort: 0,
    version: 1,
    updatedAt: '2026-12-06T12:00:00.000Z',
    questionCount: 10,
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
    id: 'rev-company-law',
    questionId: 'q-1',
    kind: 'law',
    field: 'answer',
    before: 3,
    after: 0,
    beforeText: '3年（1993年旧《公司法》）',
    afterText: '已取消公司成立后的法定锁定期（2023年修订《公司法》）',
    reason: '2023年修订现行《公司法》已取消发起人自公司成立之日起的法定转让锁定期。',
    basis: '《中华人民共和国公司法》（2023年修订）第一百六十条',
    basisUrl: 'https://flk.npc.gov.cn/',
    createdAt: '2026-12-06T12:00:00.000Z',
    ...overrides,
  };
}

function makeSingleQuestion(
  id: string,
  overrides: Partial<Extract<Question, { type: 'single' }>> = {},
): Extract<Question, { type: 'single' }> {
  return {
    id,
    bookId: '01-trial',
    type: 'single',
    stem: `单选测试题 ${id}：现行《公司法》发起人股份法定锁定期为？`,
    options: ['已取消法定锁定期', '1年', '2年', '3年'],
    answer: 0,
    explanation: '2023年修订《公司法》已删除公司成立后的法定锁定期。',
    sourceRef: null,
    version: 1,
    revisions: [],
    ...overrides,
  };
}

function makeJudgeQuestion(
  id: string,
  overrides: Partial<Extract<Question, { type: 'judge' }>> = {},
): Extract<Question, { type: 'judge' }> {
  return {
    id,
    bookId: '01-trial',
    type: 'judge',
    stem: `判断测试题 ${id}：债权转让原则上仅需通知债务人即可生效。`,
    options: ['对', '错'],
    answer: true,
    explanation: '《民法典》第五百四十六条规定债权转让通知债务人即发生效力。',
    sourceRef: null,
    version: 1,
    revisions: [],
    ...overrides,
  };
}

function makeRecallQuestion(
  id: string,
  overrides: Partial<Extract<Question, { type: 'recall' }>> = {},
): Extract<Question, { type: 'recall' }> {
  return {
    id,
    bookId: '01-trial',
    type: 'recall',
    stem: `翻卡测试题 ${id}：2020年中尼联合公布的珠峰最新雪面高程是多少？`,
    answer: '8848.86米',
    explanation: '2020年12月8日中尼联合宣布珠峰最新雪面高程为8848.86米。',
    sourceRef: null,
    version: 1,
    revisions: [],
    ...overrides,
  };
}

function LocationProbe() {
  const location = useLocation();
  return createElement(
    'div',
    { 'data-testid': 'location-probe' },
    `${location.pathname}${location.search}`,
  );
}

function renderAppRoute(
  initialEntries: readonly (string | { pathname: string; state?: unknown })[],
  queryClient?: QueryClient,
) {
  const client =
    queryClient ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

  const ui: ReactNode = createElement(
    MotionConfig,
    { reducedMotion: 'always' },
    createElement(
      LazyMotion,
      { features: domAnimation, strict: true },
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          MemoryRouter,
          { initialEntries: [...initialEntries] },
          createElement(
            Routes,
            null,
            createElement(
              Route,
              {
                element: createElement(SubPageShell, {
                  titles: { '/quiz': '答题', '/summary': '首组结算' },
                  fallbackPath: '/',
                }),
              },
              createElement(Route, {
                path: '/quiz',
                element: createElement(QuizPage),
              }),
              createElement(Route, {
                path: '/summary',
                element: createElement(SummaryPage),
              }),
            ),
            createElement(Route, {
              path: '/unlock',
              element: createElement(LocationProbe),
            }),
            createElement(Route, {
              path: '/',
              element: createElement(LocationProbe),
            }),
          ),
        ),
      ),
    ),
  );

  return {
    client,
    ...render(ui),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('PR-08 QuizPage and SummaryPage', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    sessionStorage.clear();
    localStorage.clear();
    delete document.documentElement.dataset.fontSize;
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('auto-grades single and judge questions into Good(3) and Again(1) and toggles font size', async () => {
    const book = makeBook({ questionCount: 2 });
    const q1 = makeSingleQuestion('q-01');
    const q2 = makeJudgeQuestion('q-02', { answer: true });
    await saveCachedBooks([book]);
    await replaceBookQuestionsCache({
      book,
      questions: [q1, q2],
      truncated: false,
      totalCount: 2,
      trialLimit: null,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: null });
      }
      if (url.includes('/api/books/01-trial/questions')) {
        return jsonResponse({
          book,
          questions: [q1, q2],
          truncated: false,
          totalCount: 2,
          trialLimit: null,
        } satisfies BookQuestionsResponse);
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [book] });
      }
      return jsonResponse({}, 404);
    });

    renderAppRoute(['/quiz']);

    expect(await screen.findByText(q1.stem)).toBeTruthy();
    expect(screen.getByText('1/2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '切换字号' }));
    await waitFor(() => {
      expect(document.documentElement.dataset.fontSize).toBe('large');
    });

    fireEvent.click(screen.getByRole('button', { name: /已取消法定锁定期/ }));
    expect(screen.getByText('答对了')).toBeTruthy();
    expect(screen.getByText(q1.explanation!)).toBeTruthy();

    await waitFor(async () => {
      const reviews = await listGuestReviews();
      expect(reviews).toHaveLength(1);
      expect(reviews[0]).toMatchObject({ questionId: 'q-01', rating: 3 });
    });

    fireEvent.click(screen.getByRole('button', { name: '下一题' }));
    expect(await screen.findByText(q2.stem)).toBeTruthy();
    expect(screen.getByText('2/2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '错' }));
    expect(screen.getByText('答错了')).toBeTruthy();

    await waitFor(async () => {
      const reviews = await listGuestReviews();
      expect(reviews).toHaveLength(2);
      const q2Review = reviews.find((item) => item.questionId === 'q-02');
      expect(q2Review?.rating).toBe(1);
    });
  });

  it('supports recall flip-card reveal and self-rating Again(1) and Good(3)', async () => {
    const book = makeBook({ questionCount: 2 });
    const r1 = makeRecallQuestion('r-01');
    const r2 = makeRecallQuestion('r-02', {
      stem: '翻卡测试题 r-02：我国现行宪法颁布年份？',
      answer: '1982年',
    });
    await saveCachedBooks([book]);
    await replaceBookQuestionsCache({
      book,
      questions: [r1, r2],
      truncated: false,
      totalCount: 2,
      trialLimit: null,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: null });
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [book] });
      }
      return jsonResponse({}, 404);
    });

    renderAppRoute(['/quiz?mode=recall']);

    expect(await screen.findByText(r1.stem)).toBeTruthy();
    expect(screen.queryByText('8848.86米')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '查看参考答案' }));
    expect(screen.getByText('8848.86米')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '没记住' }));
    expect(screen.getByText('答错了')).toBeTruthy();

    await waitFor(async () => {
      const reviews = await listGuestReviews();
      expect(reviews.find((item) => item.questionId === 'r-01')?.rating).toBe(1);
    });

    fireEvent.click(screen.getByRole('button', { name: '下一题' }));
    expect(await screen.findByText(r2.stem)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '查看参考答案' }));
    fireEvent.click(screen.getByRole('button', { name: '记住了' }));
    expect(screen.getByText('答对了')).toBeTruthy();

    await waitFor(async () => {
      const reviews = await listGuestReviews();
      expect(reviews.find((item) => item.questionId === 'r-02')?.rating).toBe(3);
    });
  });

  it('renders RevisionDiffBlock on wrong answer and opens full-revision dialog', async () => {
    const rev = makeRevision({ questionId: 'q-rev-1' });
    const book = makeBook({ questionCount: 1, revisedCount: 1 });
    const q1 = makeSingleQuestion('q-rev-1', {
      revisions: [rev],
    });
    await saveCachedBooks([book]);
    await replaceBookQuestionsCache({
      book,
      questions: [q1],
      truncated: false,
      totalCount: 1,
      trialLimit: null,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: null });
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [book] });
      }
      return jsonResponse({}, 404);
    });

    const showModalSpy = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const closeSpy = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });
    HTMLDialogElement.prototype.showModal = showModalSpy;
    HTMLDialogElement.prototype.close = closeSpy;

    renderAppRoute(['/quiz']);
    expect(await screen.findByText(q1.stem)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /3年/ }));

    expect(screen.getByText('答错了')).toBeTruthy();
    const diffSection = screen.getByLabelText('法条修订对照');
    expect(within(diffSection).getByText(rev.beforeText!)).toBeTruthy();
    expect(within(diffSection).getByText(rev.afterText!)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '查看完整修订与出处' }));
    expect(showModalSpy).toHaveBeenCalledTimes(1);

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('完整修订与出处')).toBeTruthy();
    expect(within(dialog).getByText(rev.reason)).toBeTruthy();
    const link = within(dialog).getByRole('link', { name: '查看原文' });
    expect(link.getAttribute('href')).toBe('https://flk.npc.gov.cn/');

    fireEvent.click(within(dialog).getByRole('button', { name: '关闭完整修订抽屉' }));
    expect(closeSpy).toHaveBeenCalled();
  });

  it('navigates directly to /unlock?from=trial&bookId=... after Q10 on a locked paid book', async () => {
    const paidBook = makeBook({
      id: '02-law',
      name: '02 法律常识',
      access: 'paid',
      unlocked: false,
      questionCount: 20,
      trialLimit: 10,
    });
    const trialQuestions = Array.from({ length: 10 }, (_, idx) =>
      makeSingleQuestion(`p-law-${String(idx + 1).padStart(2, '0')}`, {
        bookId: '02-law',
      }),
    );
    await saveCachedBooks([paidBook]);
    await replaceBookQuestionsCache({
      book: paidBook,
      questions: trialQuestions,
      truncated: true,
      totalCount: 20,
      trialLimit: 10,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: null });
      }
      if (url.includes('/api/books/02-law/questions')) {
        return jsonResponse({
          book: paidBook,
          questions: trialQuestions,
          truncated: true,
          totalCount: 20,
          trialLimit: 10,
        } satisfies BookQuestionsResponse);
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [paidBook] });
      }
      return jsonResponse({}, 404);
    });

    renderAppRoute(['/quiz?bookId=02-law']);

    for (let i = 0; i < 10; i += 1) {
      expect(await screen.findByText(`${i + 1}/10`)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /已取消法定锁定期/ }));
      const nextLabel = i === 9 ? '完成本组' : '下一题';
      fireEvent.click(screen.getByRole('button', { name: nextLabel }));
    }

    const probe = await screen.findByTestId('location-probe');
    expect(probe.textContent).toBe('/unlock?from=trial&bookId=02-law');
  });

  it('registers guest inline on SummaryPage, calls import-guest merge, and switches to cloud-synced strip', async () => {
    for (let i = 1; i <= 10; i += 1) {
      await addGuestReview({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        questionId: `p1-trial-${String(i).padStart(3, '0')}`,
        rating: i === 1 ? 1 : 3,
        source: 'solo',
        reviewedAt: new Date(Date.now() - (11 - i) * 1000).toISOString(),
      });
    }

    const summaryState: QuizSessionSummary = {
      totalCount: 10,
      correctCount: 9,
      maxStreak: 9,
      elapsedMs: 65_000,
      bookId: '01-trial',
      bookName: '01 高频体验池',
      mode: 'quiz',
      completedAt: new Date().toISOString(),
      reviewSchedule: {
        todayCount: 1,
        shortTermCount: 5,
        longTermCount: 4,
      },
      nextDueLabels: ['稍后重练'],
    };

    let registered = false;
    let sendCodePayload: unknown = null;
    let registerPayload: unknown = null;
    let importGuestPayload: unknown = null;

    const mergedProgress: ProgressResponse = {
      cardStates: [],
      bookProgress: [],
      dueCount: 1,
      masteredCount: 9,
      streakDays: 1,
      accuracy: 0.9,
      totalReviews: 10,
      dailyCounts: [],
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) {
        return jsonResponse({
          user: registered
            ? {
                id: '11111111-1111-4111-8111-111111111111',
                email: 'learner@example.com',
                maskedEmail: 'le***@example.com',
                entitled: false,
                createdAt: '2026-12-06T12:00:00.000Z',
              }
            : null,
        });
      }
      if (url.includes('/api/auth/send-code')) {
        sendCodePayload = JSON.parse(String(init?.body ?? '{}'));
        return jsonResponse({
          ok: true,
          cooldownSeconds: 60,
          expiresInSeconds: 600,
        });
      }
      if (url.includes('/api/auth/register')) {
        registerPayload = JSON.parse(String(init?.body ?? '{}'));
        registered = true;
        return jsonResponse(
          {
            ok: true,
            user: {
              id: '11111111-1111-4111-8111-111111111111',
              email: 'learner@example.com',
              maskedEmail: 'le***@example.com',
              entitled: false,
              createdAt: '2026-12-06T12:00:00.000Z',
            },
          },
          201,
        );
      }
      if (url.includes('/api/reviews/import-guest')) {
        importGuestPayload = JSON.parse(String(init?.body ?? '{}'));
        return jsonResponse({
          importedCount: 10,
          skippedCount: 0,
          progress: mergedProgress,
        });
      }
      if (url.includes('/api/progress')) {
        return jsonResponse(mergedProgress);
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [] });
      }
      return jsonResponse({}, 404);
    });

    renderAppRoute([{ pathname: '/summary', state: summaryState }]);

    expect(await screen.findByText('9/10')).toBeTruthy();
    expect(screen.getByText('90%')).toBeTruthy();
    expect(screen.getByText('1分05秒')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '完成注册并合并 10 条记录' }),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText('邮箱地址'), {
      target: { value: 'learner@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: '发送验证码' }));

    await waitFor(() => {
      expect(sendCodePayload).toEqual({
        email: 'learner@example.com',
        purpose: 'register',
      });
    });
    expect(await screen.findByText(/60s 后重发/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('密码（至少 8 位）'), {
      target: { value: 'Passw0rd123!' },
    });
    fireEvent.change(screen.getByLabelText('6 位邮箱验证码'), {
      target: { value: '123456' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: '完成注册并合并 10 条记录' }),
    );

    expect(
      await screen.findByText('已同步至云端账号 · 换设备进度不丢'),
    ).toBeTruthy();

    expect(registerPayload).toEqual({
      email: 'learner@example.com',
      password: 'Passw0rd123!',
      code: '123456',
    });
    expect(
      (importGuestPayload as { reviews?: unknown[] } | null)?.reviews,
    ).toHaveLength(10);
    expect(await listGuestReviews()).toHaveLength(0);
  });

  it('exits loading state and offers retry/home actions for unknown or offline uncached bookId', async () => {
    const cachedBook = makeBook({ id: '01-trial', questionCount: 1 });
    const q1 = makeSingleQuestion('q-cached-1', { bookId: '01-trial' });
    await saveCachedBooks([cachedBook]);
    await replaceBookQuestionsCache({
      book: cachedBook,
      questions: [q1],
      truncated: false,
      totalCount: 1,
      trialLimit: null,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: null });
      }
      if (url.includes('/api/books/missing-book/questions')) {
        return jsonResponse({ error: 'Not Found' }, 404);
      }
      if (url.includes('/api/books/empty-book/questions')) {
        const emptyBook = makeBook({ id: 'empty-book', name: '空题册', questionCount: 0 });
        return jsonResponse({
          book: emptyBook,
          questions: [],
          truncated: false,
          totalCount: 0,
          trialLimit: null,
        } satisfies BookQuestionsResponse);
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [cachedBook] });
      }
      return jsonResponse({}, 404);
    });

    const firstRender = renderAppRoute(['/quiz?bookId=missing-book']);

    expect(
      await screen.findByText('未找到该题册或题目加载失败'),
    ).toBeTruthy();
    expect(screen.queryByText('正在准备今日题目…')).toBeNull();
    expect(screen.getByRole('button', { name: '重新加载' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '回首页' }));
    expect((await screen.findByTestId('location-probe')).textContent).toBe('/');
    firstRender.unmount();

    renderAppRoute(['/quiz?bookId=empty-book']);
    expect(await screen.findByText('当前范围暂无可练题目')).toBeTruthy();
    expect(screen.queryByText('正在准备今日题目…')).toBeNull();
    expect(screen.getByRole('button', { name: '重新加载' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '回首页' })).toBeTruthy();
  });

  it('guards rapid double-clicks so each question records one review and advances one step', async () => {
    const book = makeBook({ questionCount: 3 });
    const q1 = makeSingleQuestion('q-dbl-01');
    const q2 = makeSingleQuestion('q-dbl-02');
    const q3 = makeSingleQuestion('q-dbl-03');
    await saveCachedBooks([book]);
    await replaceBookQuestionsCache({
      book,
      questions: [q1, q2, q3],
      truncated: false,
      totalCount: 3,
      trialLimit: null,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: null });
      }
      if (url.includes('/api/books/01-trial/questions')) {
        return jsonResponse({
          book,
          questions: [q1, q2, q3],
          truncated: false,
          totalCount: 3,
          trialLimit: null,
        } satisfies BookQuestionsResponse);
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [book] });
      }
      return jsonResponse({}, 404);
    });

    renderAppRoute(['/quiz']);
    expect(await screen.findByText(q1.stem)).toBeTruthy();
    expect(screen.getByText('1/3')).toBeTruthy();

    const optionButton = screen.getByRole('button', { name: /已取消法定锁定期/ });
    act(() => {
      optionButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      optionButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    await waitFor(async () => {
      const reviews = await listGuestReviews();
      expect(reviews).toHaveLength(1);
      expect(reviews[0]?.questionId).toBe('q-dbl-01');
    });

    const nextButton = screen.getByRole('button', { name: '下一题' });
    act(() => {
      nextButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      nextButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(await screen.findByText(q2.stem)).toBeTruthy();
    expect(screen.getByText('2/3')).toBeTruthy();
    expect(screen.queryByText(q3.stem)).toBeNull();
  });

  it('displays the newest non-verified revision (or last verified fallback) on wrong answer', async () => {
    const revOld = makeRevision({
      id: 'rev-1-old',
      questionId: 'q-multi-rev',
      kind: 'law',
      beforeText: '旧修订前文本',
      afterText: '旧修订后文本',
      reason: '早期修订说明',
      createdAt: '2025-01-01T00:00:00.000Z',
    });
    const revNewest = makeRevision({
      id: 'rev-2-newest',
      questionId: 'q-multi-rev',
      kind: 'correct',
      beforeText: '最新修订前文本',
      afterText: '最新修订后文本',
      reason: '最新热更新修订说明',
      createdAt: '2026-06-01T00:00:00.000Z',
    });
    const revVerified = makeRevision({
      id: 'rev-3-verified',
      questionId: 'q-multi-rev',
      kind: 'verified',
      beforeText: '核验前文本',
      afterText: '核验后文本',
      reason: '人工复核通过',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    const revVerifiedOld = makeRevision({
      id: 'rev-v1',
      questionId: 'q-verified-only',
      kind: 'verified',
      beforeText: '初核前',
      afterText: '初核后',
      reason: '首次核验',
      createdAt: '2025-05-01T00:00:00.000Z',
    });
    const revVerifiedNew = makeRevision({
      id: 'rev-v2',
      questionId: 'q-verified-only',
      kind: 'verified',
      beforeText: '复核前',
      afterText: '复核后',
      reason: '二次复核',
      createdAt: '2026-11-01T00:00:00.000Z',
    });

    const book = makeBook({ questionCount: 2, revisedCount: 2 });
    const q1 = makeSingleQuestion('q-multi-rev', {
      revisions: [revOld, revNewest, revVerified],
    });
    const q2 = makeSingleQuestion('q-verified-only', {
      revisions: [revVerifiedOld, revVerifiedNew],
    });
    await saveCachedBooks([book]);
    await replaceBookQuestionsCache({
      book,
      questions: [q1, q2],
      truncated: false,
      totalCount: 2,
      trialLimit: null,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: null });
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [book] });
      }
      return jsonResponse({}, 404);
    });

    renderAppRoute(['/quiz']);
    expect(await screen.findByText(q1.stem)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /3年/ }));
    const diff1 = screen.getByLabelText('法条修订对照');
    expect(within(diff1).getByText('最新修订前文本')).toBeTruthy();
    expect(within(diff1).getByText('最新修订后文本')).toBeTruthy();
    expect(within(diff1).getByText('最新热更新修订说明')).toBeTruthy();
    expect(within(diff1).queryByText('早期修订说明')).toBeNull();
    expect(within(diff1).queryByText('人工复核通过')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '下一题' }));
    expect(await screen.findByText(q2.stem)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /3年/ }));
    const diff2 = screen.getByLabelText('法条修订对照');
    expect(within(diff2).getByText('二次复核')).toBeTruthy();
    expect(within(diff2).queryByText('首次核验')).toBeNull();
  });
});
