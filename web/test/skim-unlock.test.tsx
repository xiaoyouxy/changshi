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
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AuthUser,
  BookSummary,
  Question,
  QuestionRevision,
  RevisionSamplesResponse,
  UnlockConfigResponse,
} from '@changshi/shared/schemas';
import { db } from '../src/db/dexie';
import {
  addGuestReview,
  getCachedBooks,
  listGuestReviews,
  replaceBookQuestionsCache,
  saveCachedBooks,
} from '../src/db/repository';
import { SubPageShell } from '../src/layouts/SubPageShell';
import { OverlayProvider } from '../src/layouts/TabShell';
import SkimPage from '../src/pages/SkimPage';
import UnlockPage from '../src/pages/UnlockPage';

function makeBook(overrides: Partial<BookSummary> = {}): BookSummary {
  return {
    id: '01-trial',
    name: '01 高频体验池',
    description: '免费精选高频常识',
    access: 'free',
    sort: 0,
    version: 1,
    updatedAt: '2026-12-06T12:00:00.000Z',
    questionCount: 3,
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
    questionId: 'q-revised',
    kind: 'law',
    field: 'answer',
    before: 0,
    after: 1,
    beforeText: '3年（旧《公司法》）',
    afterText: '已取消法定锁定期（2023年修订《公司法》）',
    reason: '2023年修订《公司法》取消发起人股份转让锁定期',
    basis: '《中华人民共和国公司法》（2023修订）第157条',
    basisUrl: 'https://flk.npc.gov.cn/',
    createdAt: '2026-12-06T12:00:00.000Z',
    ...overrides,
  };
}

function makeQuestion(overrides: Partial<Question> = {}): Question {
  return {
    id: 'q-revised',
    bookId: '01-trial',
    type: 'single',
    stem: '根据2023年修订《公司法》，发起人持有的本公司股份转让锁定期为多久？',
    options: ['3年', '已取消法定锁定期', '1年', '5年'],
    answer: 1,
    explanation: '2023年修订《公司法》已取消发起人自公司成立之日起的法定锁定期。',
    sourceRef: '原题本第 1 题',
    version: 1,
    revisions: [makeRevision()],
    ...overrides,
  } as Question;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

let activeQueryClient: QueryClient | null = null;

function renderSubRoute(initialEntry: string) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  activeQueryClient = queryClient;

  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <OverlayProvider>
          <Routes>
            <Route
              element={
                <SubPageShell
                  titles={{
                    '/skim': '考前遮罩速览',
                    '/unlock': '29 元买断解锁',
                  }}
                  fallbackPath="/"
                />
              }
            >
              <Route path="/skim" element={<SkimPage />} />
              <Route path="/unlock" element={<UnlockPage />} />
            </Route>
            <Route path="/quiz" element={<div>Quiz Route</div>} />
            <Route path="/" element={<div>Home Route</div>} />
          </Routes>
        </OverlayProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  return { queryClient, ...view };
}

async function clearDexie() {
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
  document.documentElement.dataset.fontSize = 'normal';
});

afterEach(async () => {
  cleanup();
  if (activeQueryClient) {
    activeQueryClient.clear();
    activeQueryClient = null;
  }
  vi.restoreAllMocks();
  await clearDexie();
});

describe('SkimPage', () => {
  it('supports expand/collapse all, all filter modes, font-size toggle, and recording Again reviews', async () => {
    const trialBook = makeBook();
    const lawBook = makeBook({
      id: '02-law',
      name: '02 法律常识',
      access: 'paid',
      sort: 1,
      questionCount: 1,
      revisedCount: 0,
      trialLimit: 10,
      unlocked: false,
    });

    const qRevised = makeQuestion();
    const qMastered = makeQuestion({
      id: 'q-mastered',
      type: 'judge',
      stem: '我国宪法规定公民在法律面前一律平等。',
      options: ['对', '错'],
      answer: true,
      explanation: '宪法第三十三条明确规定。',
      sourceRef: '原题本第 2 题',
      revisions: [],
    });
    const qUnlearned = makeQuestion({
      id: 'q-unlearned',
      type: 'single',
      stem: '中国第一大淡水湖是哪一个？',
      options: ['鄱阳湖', '洞庭湖', '太湖', '洪泽湖'],
      answer: 0,
      explanation: '鄱阳湖位于江西省北部，是中国最大淡水湖。',
      sourceRef: '原题本第 3 题',
      revisions: [],
    });
    const qLaw = makeQuestion({
      id: 'q-law-1',
      bookId: '02-law',
      type: 'single',
      stem: '我国现行《民法典》自哪一年起施行？',
      options: ['2019年', '2020年', '2021年', '2022年'],
      answer: 2,
      explanation: '《民法典》自2021年1月1日起施行。',
      sourceRef: '原题本第 4 题',
      revisions: [],
    });

    await saveCachedBooks([trialBook, lawBook]);
    await replaceBookQuestionsCache({
      book: trialBook,
      questions: [qRevised, qMastered, qUnlearned],
      truncated: false,
      totalCount: 3,
      trialLimit: null,
    });
    await replaceBookQuestionsCache({
      book: lawBook,
      questions: [qLaw],
      truncated: true,
      totalCount: 20,
      trialLimit: 10,
    });

    await addGuestReview({
      id: '11111111-1111-4111-8111-111111111111',
      questionId: 'q-mastered',
      rating: 3,
      source: 'solo',
      reviewedAt: '2026-12-05T10:00:00.000Z',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: null });
      }
      if (url.includes('/api/books/01-trial/questions')) {
        return new Response(null, { status: 304 });
      }
      if (url.includes('/api/books/02-law/questions')) {
        return new Response(null, { status: 304 });
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [trialBook, lawBook] });
      }
      return jsonResponse({ error: 'NOT_FOUND', message: 'not found' }, 404);
    });

    renderSubRoute('/skim');

    expect(await screen.findByText(qRevised.stem)).toBeTruthy();
    expect(screen.getByText(qMastered.stem)).toBeTruthy();
    expect(screen.getByText(qUnlearned.stem)).toBeTruthy();
    expect(screen.getByText(qLaw.stem)).toBeTruthy();

    await waitFor(() => {
      const masteredCard = document.querySelector('[data-question-id="q-mastered"]');
      expect(masteredCard?.getAttribute('data-status')).toBe('mastered');
    });
    expect(
      document.querySelector('[data-question-id="q-revised"]')?.getAttribute('data-status'),
    ).toBe('revised');
    expect(
      document.querySelector('[data-question-id="q-unlearned"]')?.getAttribute('data-status'),
    ).toBe('unlearned');

    const fontToggle = screen.getByRole('button', { name: '切换为大字号' });
    fireEvent.click(fontToggle);
    await waitFor(() => {
      expect(document.documentElement.dataset.fontSize).toBe('large');
    });

    expect(screen.getAllByRole('button', { name: '点击看答案' })).toHaveLength(4);

    fireEvent.click(screen.getByRole('button', { name: '一键展开' }));
    expect(screen.getByRole('button', { name: '一键收起' })).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: '点击看答案' })).toHaveLength(0);
    expect(screen.getByText('鄱阳湖')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '一键收起' }));
    expect(screen.getAllByRole('button', { name: '点击看答案' })).toHaveLength(4);

    fireEvent.click(screen.getByRole('button', { name: /只看已修订/ }));
    expect(screen.getByText(qRevised.stem)).toBeTruthy();
    expect(screen.queryByText(qUnlearned.stem)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '点击看答案' }));
    expect(screen.getByText('已取消法定锁定期')).toBeTruthy();
    expect(
      screen.getByText('3年（旧《公司法》）'),
    ).toBeTruthy();
    expect(
      screen.getByText('已取消法定锁定期（2023年修订《公司法》）'),
    ).toBeTruthy();

    const markBtn = screen.getByRole('button', { name: '标为不会，加入复习' });
    fireEvent.click(markBtn);

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: '已加入复习队列' }),
      ).toBeTruthy();
    });

    const storedReviews = await listGuestReviews();
    const againRecord = storedReviews.find(
      (review) => review.questionId === 'q-revised',
    );
    expect(againRecord).toBeDefined();
    expect(againRecord?.rating).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: /只看不会/ }));
    expect(screen.getByText(qRevised.stem)).toBeTruthy();
    expect(screen.queryByText(qMastered.stem)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /全部/ }));
    expect(screen.getByText(qMastered.stem)).toBeTruthy();
  }, 15_000);

  it('scopes to bookId, preserves bookId on quiz link, and auto-reveals q parameter', async () => {
    const lawBook = makeBook({
      id: '02-law',
      name: '02 法律常识',
      access: 'paid',
      sort: 1,
      questionCount: 2,
      revisedCount: 0,
      trialLimit: 10,
      unlocked: false,
    });
    const q1 = makeQuestion({
      id: 'q-law-a',
      bookId: '02-law',
      stem: '法律题目 A',
      revisions: [],
    });
    const q2 = makeQuestion({
      id: 'q-law-b',
      bookId: '02-law',
      stem: '法律题目 B',
      options: ['甲', '乙', '丙', '丁'],
      answer: 2,
      revisions: [],
    });

    await saveCachedBooks([lawBook]);
    await replaceBookQuestionsCache({
      book: lawBook,
      questions: [q1, q2],
      truncated: true,
      totalCount: 20,
      trialLimit: 10,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: null });
      }
      if (url.includes('/api/books/02-law/questions')) {
        return new Response(null, { status: 304 });
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [lawBook] });
      }
      return jsonResponse({ error: 'NOT_FOUND', message: 'not found' }, 404);
    });

    renderSubRoute('/skim?bookId=02-law&q=q-law-b');

    expect(await screen.findByText('法律题目 B')).toBeTruthy();
    expect(await screen.findByText('当前题册：02 法律常识')).toBeTruthy();

    const quizLink = screen.getByRole('link', { name: '切回单选刷题' });
    expect(quizLink.getAttribute('href')).toBe('/quiz?bookId=02-law');

    const focusedCard = document.querySelector('[data-question-id="q-law-b"]');
    expect(focusedCard?.classList.contains('skim-card--focused')).toBe(true);
    expect(within(focusedCard as HTMLElement).getByText('丙')).toBeTruthy();

    const firstCard = document.querySelector('[data-question-id="q-law-a"]');
    expect(
      within(firstCard as HTMLElement).getByRole('button', {
        name: '点击看答案',
      }),
    ).toBeTruthy();
  });

  it('records at most one Again review on rapid double-click and repeat clicks', async () => {
    const trialBook = makeBook({ questionCount: 1, revisedCount: 0 });
    const q1 = makeQuestion({
      id: 'q-double-click',
      stem: '快速双击测试题',
      revisions: [],
    });

    await saveCachedBooks([trialBook]);
    await replaceBookQuestionsCache({
      book: trialBook,
      questions: [q1],
      truncated: false,
      totalCount: 1,
      trialLimit: null,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: null });
      }
      if (url.includes('/api/books/01-trial/questions')) {
        return new Response(null, { status: 304 });
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [trialBook] });
      }
      return jsonResponse({ error: 'NOT_FOUND', message: 'not found' }, 404);
    });

    renderSubRoute('/skim');

    expect(await screen.findByText('快速双击测试题')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '点击看答案' }));

    const markBtn = screen.getByRole('button', { name: '标为不会，加入复习' });
    act(() => {
      markBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      markBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: '已加入复习队列' }),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '已加入复习队列' }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const stored = (await listGuestReviews()).filter(
      (review) => review.questionId === 'q-double-click',
    );
    expect(stored).toHaveLength(1);
    expect(stored[0]?.rating).toBe(1);
  });
});

describe('UnlockPage', () => {
  const paidBookLocked = makeBook({
    id: '02-law',
    name: '02 法律常识',
    access: 'paid',
    sort: 1,
    questionCount: 20,
    revisedCount: 2,
    trialLimit: 10,
    unlocked: false,
  });

  const sampleConfig: UnlockConfigResponse = {
    priceCny: 29,
    storeName: '常识校本小红书店',
    storeKeyword: '小红书搜「常识校本」领29元永久码',
    entitled: false,
  };

  const sampleRevisions: RevisionSamplesResponse = {
    samples: [
      {
        revision: makeRevision(),
        questionId: 'q-revised',
        bookId: '01-trial',
        bookName: '01 高频体验池',
        stem: '公司法发起人股份转让锁定期',
        sourceRef: '原题本第 1 题',
      },
    ],
    verifiedCount: 110,
    revisedCount: 6,
    totalCount: 110,
  };

  it('shows from=trial strip, guest login prompt, revision samples drawer, and clipboard fallback copy', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: null });
      }
      if (url.includes('/api/unlock/config')) {
        return jsonResponse(sampleConfig);
      }
      if (url.includes('/api/books/02-law/questions')) {
        return jsonResponse({
          book: paidBookLocked,
          questions: [],
          truncated: true,
          totalCount: 20,
          trialLimit: 10,
        });
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [paidBookLocked] });
      }
      if (url.includes('/api/revisions/samples')) {
        return jsonResponse(sampleRevisions);
      }
      return jsonResponse({ error: 'NOT_FOUND', message: 'not found' }, 404);
    });

    const execCommandMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommandMock,
    });
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockRejectedValue(new Error('WeChat blocked')),
      },
    });

    try {
      renderSubRoute('/unlock?from=trial&bookId=02-law');

      expect(
        await screen.findByText(/试做 10 题已完成.*02 法律常识/),
      ).toBeTruthy();
      expect(await screen.findByText('常识校本小红书店')).toBeTruthy();
      expect(
        screen.getByText('小红书搜「常识校本」领29元永久码'),
      ).toBeTruthy();
      expect(
        screen.getByRole('button', { name: '去登录 / 注册以绑定激活码' }),
      ).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: '复制口令' }));
      await waitFor(() => {
        expect(execCommandMock).toHaveBeenCalledWith('copy');
        expect(screen.getByRole('button', { name: '已复制' })).toBeTruthy();
      });

      fireEvent.click(screen.getByRole('button', { name: '看 3 条修订样本' }));
      expect(await screen.findByText('2027 考情法条修订样本')).toBeTruthy();
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  it('auto-segments 16-char code, rejects 0/O/1/I/L, redeems validly, and refreshes book cache', async () => {
    let entitled = false;
    let redeemCalls = 0;
    let lastRedeemedCode = '';

    const mockUser = (): AuthUser => ({
      id: '22222222-2222-4222-8222-222222222222',
      email: 'tester@example.com',
      maskedEmail: 'te***@example.com',
      entitled,
      createdAt: '2026-12-06T12:00:00.000Z',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: mockUser() });
      }
      if (url.includes('/api/unlock/config')) {
        return jsonResponse({ ...sampleConfig, entitled });
      }
      if (url.includes('/api/unlock/redeem')) {
        redeemCalls += 1;
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          code: string;
        };
        lastRedeemedCode = parsed.code;
        entitled = true;
        return jsonResponse({
          ok: true,
          sku: 'phase1_all',
          entitled: true,
          alreadyRedeemed: false,
        });
      }
      if (url.includes('/api/books/02-law/questions')) {
        return jsonResponse({
          book: { ...paidBookLocked, unlocked: entitled },
          questions: [],
          truncated: !entitled,
          totalCount: 20,
          trialLimit: 10,
        });
      }
      if (url.includes('/api/books')) {
        return jsonResponse({
          books: [{ ...paidBookLocked, unlocked: entitled }],
        });
      }
      return jsonResponse({ error: 'NOT_FOUND', message: 'not found' }, 404);
    });

    renderSubRoute('/unlock');

    expect(screen.queryByText(/试做 10 题已完成/)).toBeNull();
    const input = (await screen.findByPlaceholderText(
      'XXXX-XXXX-XXXX-XXXX',
    )) as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'k7px01oIl' } });
    expect(input.value).toBe('K7PX');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').textContent).toContain('0/O/1/I/L');

    fireEvent.click(screen.getByRole('button', { name: '立即兑换并解锁' }));
    expect(redeemCalls).toBe(0);

    fireEvent.change(input, { target: { value: 'k7px3mwd9qrthb2n' } });
    expect(input.value).toBe('K7PX-3MWD-9QRT-HB2N');
    expect(input.getAttribute('aria-invalid')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: '立即兑换并解锁' }));

    await waitFor(() => {
      expect(redeemCalls).toBe(1);
      expect(lastRedeemedCode).toBe('K7PX3MWD9QRTHB2N');
      expect(screen.getByText('已永久解锁全库题册')).toBeTruthy();
      expect(screen.getByRole('link', { name: '返回首页刷题' })).toBeTruthy();
    });

    await waitFor(async () => {
      const cached = await getCachedBooks();
      const law = cached.find((book) => book.id === '02-law');
      expect(law?.unlocked).toBe(true);
    });
  });

  it('preserves all 16 chars when pasting a code with leading or extra spaces', async () => {
    const mockUser: AuthUser = {
      id: '22222222-2222-4222-8222-222222222222',
      email: 'tester@example.com',
      maskedEmail: 'te***@example.com',
      entitled: false,
      createdAt: '2026-12-06T12:00:00.000Z',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/me')) {
        return jsonResponse({ user: mockUser });
      }
      if (url.includes('/api/unlock/config')) {
        return jsonResponse(sampleConfig);
      }
      if (url.includes('/api/books')) {
        return jsonResponse({ books: [paidBookLocked] });
      }
      return jsonResponse({ error: 'NOT_FOUND', message: 'not found' }, 404);
    });

    renderSubRoute('/unlock');

    const input = (await screen.findByPlaceholderText(
      'XXXX-XXXX-XXXX-XXXX',
    )) as HTMLInputElement;

    expect(input.getAttribute('maxlength')).toBeNull();

    const pasted = ' NY5V-GJCH-3JFD-T5GE';
    const browserDelivered =
      input.maxLength >= 0 ? pasted.slice(0, input.maxLength) : pasted;
    fireEvent.change(input, { target: { value: browserDelivered } });

    expect(input.value).toBe('NY5V-GJCH-3JFD-T5GE');
    expect(input.getAttribute('aria-invalid')).toBe('false');
  });
});
