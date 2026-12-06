import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AuthUser,
  BookSummary,
  DeferProgressResponse,
  ProgressResponse,
} from '@changshi/shared/schemas';
import type { StudyQueueResult } from '@changshi/shared/queue';
import type { UserPreferences } from '../src/lib/preferences';
import type { OverlayContextValue } from '../src/layouts/TabShell';

const mockUseAuth = vi.fn();
const mockUseBooks = vi.fn();
const mockUseStudyProgress = vi.fn();
const mockUsePreferences = vi.fn();
const mockUseOverlays = vi.fn();

vi.mock('../src/hooks/useAuth', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('../src/hooks/useBooks', () => ({
  useBooks: () => mockUseBooks(),
}));

vi.mock('../src/hooks/useStudyProgress', () => ({
  useStudyProgress: () => mockUseStudyProgress(),
}));

vi.mock('../src/hooks/usePreferences', () => ({
  usePreferences: () => mockUsePreferences(),
}));

vi.mock('../src/layouts/TabShell', () => ({
  useOverlays: () => mockUseOverlays(),
}));

import { HomePage } from '../src/pages/HomePage';
import { PracticePage } from '../src/pages/PracticePage';
import { MePage } from '../src/pages/MePage';

const SAMPLE_BOOKS: BookSummary[] = [
  {
    id: '01-trial',
    name: '01 高频体验池',
    description: '免费体验题册',
    access: 'free',
    sort: 0,
    version: 1,
    updatedAt: '2026-12-06T12:00:00Z',
    questionCount: 45,
    revisedCount: 2,
    trialLimit: null,
    unlocked: true,
  },
  {
    id: '02-law',
    name: '02 法律常识',
    description: '法律高频考点',
    access: 'paid',
    sort: 1,
    version: 1,
    updatedAt: '2026-12-06T12:00:00Z',
    questionCount: 20,
    revisedCount: 3,
    trialLimit: 10,
    unlocked: false,
  },
  {
    id: '03-politics-economy',
    name: '03 政治经济',
    description: '政治经济常识',
    access: 'paid',
    sort: 2,
    version: 1,
    updatedAt: '2026-12-06T12:00:00Z',
    questionCount: 15,
    revisedCount: 0,
    trialLimit: 10,
    unlocked: false,
  },
  {
    id: '04-history-culture',
    name: '04 历史人文',
    description: '历史人文常识',
    access: 'paid',
    sort: 3,
    version: 1,
    updatedAt: '2026-12-06T12:00:00Z',
    questionCount: 15,
    revisedCount: 0,
    trialLimit: 10,
    unlocked: false,
  },
  {
    id: '05-geo-tech',
    name: '05 地理科技',
    description: '地理科技常识',
    access: 'paid',
    sort: 4,
    version: 1,
    updatedAt: '2026-12-06T12:00:00Z',
    questionCount: 15,
    revisedCount: 1,
    trialLimit: 10,
    unlocked: false,
  },
];

function makeProgress(overrides: Partial<ProgressResponse> = {}): ProgressResponse {
  return {
    cardStates: [],
    bookProgress: SAMPLE_BOOKS.map((book) => ({
      bookId: book.id,
      totalCount: book.questionCount,
      learnedCount: book.id === '01-trial' ? 12 : 0,
      masteredCount: book.id === '01-trial' ? 8 : 0,
      dueCount: book.id === '01-trial' ? 4 : 0,
    })),
    dueCount: 4,
    masteredCount: 8,
    streakDays: 3,
    accuracy: 0.85,
    totalReviews: 20,
    dailyCounts: [
      { dayKey: '2026-12-01', total: 0, correct: 0 },
      { dayKey: '2026-12-02', total: 5, correct: 4 },
      { dayKey: '2026-12-03', total: 10, correct: 8 },
      { dayKey: '2026-12-04', total: 0, correct: 0 },
      { dayKey: '2026-12-05', total: 12, correct: 10 },
      { dayKey: '2026-12-06', total: 8, correct: 7 },
      { dayKey: '2026-12-07', total: 10, correct: 9 },
    ],
    ...overrides,
  };
}

function makeQueue(overrides: Partial<StudyQueueResult> = {}): StudyQueueResult {
  return {
    questionIds: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9', 'q10'],
    dueCount: 4,
    newCount: 6,
    fallbackCount: 0,
    totalDueBacklog: 4,
    shouldOfferDefer: false,
    ...overrides,
  };
}

function createOverlayMocks(): OverlayContextValue {
  return {
    openSearch: vi.fn(),
    closeSearch: vi.fn(),
    openRevisionSamples: vi.fn(),
    closeRevisionSamples: vi.fn(),
    openAuth: vi.fn(),
    closeAuth: vi.fn(),
    closeAll: vi.fn(),
  };
}

function setupDefaultMocks(overrides?: {
  user?: AuthUser | null;
  progress?: ProgressResponse;
  shouldOfferDefer?: boolean;
  guestReviewCount?: number;
  preferences?: UserPreferences;
  overlays?: OverlayContextValue;
}) {
  const user = overrides?.user ?? null;
  const progress = overrides?.progress ?? makeProgress();
  const shouldOfferDefer =
    overrides?.shouldOfferDefer ?? progress.dueCount > 30;
  const overlays = overrides?.overlays ?? createOverlayMocks();
  const deferBacklog = vi.fn<() => Promise<DeferProgressResponse>>().mockResolvedValue({
    deferredCount: 26,
    remainingDueCount: 20,
    totalDueBefore: 46,
    applied: true,
  });
  const clearGuestProgress = vi.fn<() => Promise<void>>().mockResolvedValue();
  const logout = vi.fn<() => Promise<void>>().mockResolvedValue();
  const setDailyNewLimit = vi.fn();
  const setFontSize = vi.fn();
  const setColorScheme = vi.fn();

  mockUseAuth.mockReturnValue({
    user,
    isAuthenticated: user !== null,
    isEntitled: Boolean(user?.entitled),
    isLoading: false,
    isFetching: false,
    logout,
    isLoggingOut: false,
  });

  mockUseBooks.mockReturnValue({
    books: SAMPLE_BOOKS,
    isLoading: false,
    isError: false,
    error: null,
    isSyncing: false,
    refreshBooks: vi.fn(),
    syncNow: vi.fn(),
  });

  mockUseStudyProgress.mockReturnValue({
    mode: user ? 'authenticated' : 'guest',
    isLoading: false,
    progress,
    cardStatesByQuestionId: new Map(),
    shouldOfferDefer,
    guestReviewCount: overrides?.guestReviewCount ?? 6,
    pendingReviewCount: 0,
    newDoneToday: 2,
    buildQueue: vi.fn(() =>
      makeQueue({
        dueCount: Math.min(progress.dueCount, 10),
        newCount: Math.max(0, 10 - Math.min(progress.dueCount, 10)),
        totalDueBacklog: progress.dueCount,
        shouldOfferDefer,
      }),
    ),
    recordReview: vi.fn(),
    deferBacklog,
    clearGuestProgress,
    flushPending: vi.fn(),
    refreshProgress: vi.fn(),
  });

  mockUsePreferences.mockReturnValue({
    preferences: overrides?.preferences ?? {
      dailyNewLimit: 20,
      fontSize: 'normal',
      colorScheme: 'system',
    },
    isLoading: false,
    isSaving: false,
    updatePreferences: vi.fn(),
    setDailyNewLimit,
    setFontSize,
    toggleFontSize: vi.fn(),
    setColorScheme,
  });

  mockUseOverlays.mockReturnValue(overlays);

  return {
    overlays,
    deferBacklog,
    clearGuestProgress,
    logout,
    setDailyNewLimit,
    setFontSize,
    setColorScheme,
  };
}

describe('PR-07 底部三页签 UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('HomePage renders normal 今日 10 题 CTA when due backlog <= 30 and lists all 5 books', () => {
    const { overlays } = setupDefaultMocks({
      progress: makeProgress({ dueCount: 30 }),
      shouldOfferDefer: false,
      guestReviewCount: 5,
    });

    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    const startLink = screen.getByRole('link', { name: '开始今日 10 题' });
    expect(startLink.getAttribute('href')).toBe('/quiz');
    expect(screen.queryByRole('button', { name: '先复 20 题，其余顺延' })).toBeNull();

    for (const book of SAMPLE_BOOKS) {
      expect(screen.getByText(book.name)).toBeTruthy();
    }

    fireEvent.click(screen.getByRole('button', { name: '打开全库考点速查' }));
    expect(overlays.openSearch).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /查看修订样本/ }));
    expect(overlays.openRevisionSamples).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '登录' }));
    expect(overlays.openAuth).toHaveBeenCalledWith({
      mode: 'login',
      guestReviewCount: 5,
    });
  });

  it('HomePage switches to backlog > 30 dual actions and clicking defer updates queue state', async () => {
    const deferSpy = vi.fn<() => Promise<DeferProgressResponse>>();

    function StatefulHomeHarness() {
      const [dueCount, setDueCount] = useState(46);
      const shouldOfferDefer = dueCount > 30;

      deferSpy.mockImplementation(async () => {
        setDueCount(20);
        return {
          deferredCount: 26,
          remainingDueCount: 20,
          totalDueBefore: 46,
          applied: true,
        };
      });

      mockUseStudyProgress.mockReturnValue({
        mode: 'guest',
        isLoading: false,
        progress: makeProgress({ dueCount }),
        cardStatesByQuestionId: new Map(),
        shouldOfferDefer,
        guestReviewCount: 46,
        pendingReviewCount: 0,
        newDoneToday: 0,
        buildQueue: () =>
          makeQueue({
            dueCount: 10,
            newCount: 0,
            totalDueBacklog: dueCount,
            shouldOfferDefer,
          }),
        recordReview: vi.fn(),
        deferBacklog: deferSpy,
        clearGuestProgress: vi.fn(),
        flushPending: vi.fn(),
        refreshProgress: vi.fn(),
      });

      return <HomePage />;
    }

    setupDefaultMocks();

    render(
      <MemoryRouter>
        <StatefulHomeHarness />
      </MemoryRouter>,
    );

    const deferButton = screen.getByRole('button', {
      name: '先复 20 题，其余顺延',
    });
    const directQuizLink = screen.getByRole('link', { name: '直接刷 10 题' });
    expect(directQuizLink.getAttribute('href')).toBe('/quiz');

    fireEvent.click(deferButton);

    await waitFor(() => {
      expect(deferSpy).toHaveBeenCalledTimes(1);
      expect(
        screen.getByRole('link', { name: '开始今日 10 题' }),
      ).toBeTruthy();
      expect(screen.getByText(/已顺延 26 题，今日优先复 20 题/)).toBeTruthy();
    });
  });

  it('PracticePage renders 2x2 mode grid with separated tags, book scoping, and 4 topic pills calling openSearch', () => {
    const { overlays } = setupDefaultMocks();

    const { container } = render(
      <MemoryRouter>
        <PracticePage />
      </MemoryRouter>,
    );

    const modeGrid = container.querySelector('.mode-grid');
    expect(modeGrid).toBeTruthy();
    const modeCards = modeGrid!.querySelectorAll('.mode-card');
    expect(modeCards.length).toBe(4);

    const expectedModes = [
      { title: '单选与判断刷题', href: '/quiz' },
      { title: '考前遮罩速览', href: '/skim' },
      { title: '错题重练', href: '/quiz?mode=mistakes' },
      { title: '翻卡自测', href: '/quiz?mode=recall' },
    ];

    expectedModes.forEach((mode, index) => {
      const card = modeCards[index]!;
      const tag = card.querySelector('.mode-card__tag');
      const title = card.querySelector('.mode-card__title');
      expect(tag).toBeTruthy();
      expect(title?.textContent).toBe(mode.title);
      expect(tag?.parentElement).toBe(card);
      expect(title?.parentElement).toBe(card);
      expect(tag?.contains(title!)).toBe(false);
      expect(card.getAttribute('href')).toBe(mode.href);
    });

    fireEvent.click(screen.getByRole('button', { name: '02 法律常识' }));
    expect(modeCards[0]!.getAttribute('href')).toBe('/quiz?bookId=02-law');
    expect(modeCards[1]!.getAttribute('href')).toBe('/skim?bookId=02-law');
    expect(modeCards[2]!.getAttribute('href')).toBe(
      '/quiz?mode=mistakes&bookId=02-law',
    );
    expect(modeCards[3]!.getAttribute('href')).toBe(
      '/quiz?mode=recall&bookId=02-law',
    );

    const topics = ['公司法', '刑法', '民法典', '珠峰'] as const;
    for (const topic of topics) {
      fireEvent.click(screen.getByRole('button', { name: topic }));
      expect(overlays.openSearch).toHaveBeenCalledWith({
        initialQuery: topic,
      });
    }
    expect(overlays.openSearch).toHaveBeenCalledTimes(4);
    expect(screen.queryByText(/PK/)).toBeNull();
  });

  it('MePage collapses entitlement bar for entitled users and shows logout action', () => {
    const { logout } = setupDefaultMocks({
      user: {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'tester@example.com',
        maskedEmail: 'te***@example.com',
        entitled: true,
        createdAt: '2026-12-06T12:00:00Z',
      },
    });

    render(
      <MemoryRouter>
        <MePage />
      </MemoryRouter>,
    );

    expect(screen.getByText('te***@example.com')).toBeTruthy();
    expect(screen.getByText('已买断第一期全库 · 永久有效')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '去解锁' })).toBeNull();
    expect(screen.queryByRole('button', { name: '清空游客数据' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('MePage updates preferences, opens PWA dialog, and handles 2-step guest data clear', async () => {
    const {
      clearGuestProgress,
      setDailyNewLimit,
      setFontSize,
      setColorScheme,
    } = setupDefaultMocks();

    const showModalSpy = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const closeSpy = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });
    HTMLDialogElement.prototype.showModal = showModalSpy;
    HTMLDialogElement.prototype.close = closeSpy;

    render(
      <MemoryRouter>
        <MePage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: '去解锁' }).getAttribute('href')).toBe(
      '/unlock',
    );
    expect(screen.getByText('85%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '增加每日新题上限' }));
    expect(setDailyNewLimit).toHaveBeenCalledWith(25);

    fireEvent.click(screen.getByRole('button', { name: '减少每日新题上限' }));
    expect(setDailyNewLimit).toHaveBeenCalledWith(15);

    fireEvent.click(screen.getByRole('radio', { name: '大字' }));
    expect(setFontSize).toHaveBeenCalledWith('large');

    fireEvent.click(screen.getByRole('radio', { name: '深色' }));
    expect(setColorScheme).toHaveBeenCalledWith('dark');

    fireEvent.click(screen.getByRole('button', { name: '添加到主屏幕' }));
    expect(showModalSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '清空游客数据' }));
    expect(clearGuestProgress).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '确认清空' }));
    await waitFor(() => {
      expect(clearGuestProgress).toHaveBeenCalledTimes(1);
    });
  });
});
