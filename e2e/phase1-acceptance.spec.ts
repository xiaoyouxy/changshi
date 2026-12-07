import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect,
  test,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { startE2eHarness, type E2eHarness } from './harness';

interface FixtureQuestion {
  readonly id: string;
  readonly bookId: string;
  readonly type: 'single' | 'judge' | 'recall' | 'multi';
  readonly stem: string;
  readonly options?: readonly string[];
  readonly answer: number | boolean | string | readonly number[];
}

interface ProgressPayload {
  readonly cardStates: ReadonlyArray<{
    readonly questionId: string;
    readonly dueAt: string;
    readonly mastered: boolean;
    readonly reps: number;
    readonly lapses: number;
  }>;
  readonly dueCount: number;
  readonly masteredCount: number;
  readonly streakDays: number;
  readonly accuracy: number;
  readonly totalReviews: number;
  readonly dailyCounts: ReadonlyArray<{
    readonly dayKey: string;
    readonly total: number;
    readonly correct: number;
  }>;
}

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_QUESTIONS: readonly FixtureQuestion[] = JSON.parse(
  readFileSync(resolve(ROOT_DIR, 'data/fixtures/phase1-questions.json'), 'utf-8'),
) as FixtureQuestion[];

const QUESTION_BY_STEM = new Map<string, FixtureQuestion>(
  FIXTURE_QUESTIONS.map((q) => [q.stem, q]),
);

async function answerCurrentQuizQuestion(
  page: Page,
  options: { readonly forceWrong?: boolean } = {},
): Promise<string> {
  const stemLocator = page.locator('.quiz-stem');
  await expect(stemLocator).toBeVisible();
  const stem = (await stemLocator.innerText()).trim();
  const fixture = QUESTION_BY_STEM.get(stem);

  const singleOptions = page.locator('.quiz-options .quiz-option');
  const judgeButtons = page.locator('.quiz-judge-grid .quiz-judge-btn');
  const revealButton = page.locator('.quiz-reveal-btn');

  if ((await singleOptions.count()) > 0) {
    let targetIndex = 0;
    if (fixture && typeof fixture.answer === 'number') {
      targetIndex = options.forceWrong
        ? (fixture.answer + 1) % (await singleOptions.count())
        : fixture.answer;
    }
    await singleOptions.nth(targetIndex).click();
  } else if ((await judgeButtons.count()) > 0) {
    const answerBool =
      fixture && typeof fixture.answer === 'boolean' ? fixture.answer : true;
    const chooseBool = options.forceWrong ? !answerBool : answerBool;
    await judgeButtons.nth(chooseBool ? 0 : 1).click();
  } else {
    if (await revealButton.isVisible()) {
      await revealButton.click();
    }
    const rateBtn = options.forceWrong
      ? page.getByRole('button', { name: '没记住' })
      : page.getByRole('button', { name: '记住了' });
    await rateBtn.click();
  }

  await expect(page.locator('.quiz-feedback')).toBeVisible();
  return stem;
}

async function waitForDexieBookVersion(
  page: Page,
  bookId: string,
  minVersion: number,
  minQuestionsCount: number,
): Promise<void> {
  await expect
    .poll(
      async () =>
        page.evaluate(
          async ({ targetBookId, targetVersion, targetCount }) => {
            const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
              const req = indexedDB.open('changshi-xiaoben');
              req.onsuccess = () => resolveDb(req.result);
              req.onerror = () => rejectDb(req.error);
            });
            try {
              if (
                !db.objectStoreNames.contains('bookMeta') ||
                !db.objectStoreNames.contains('questions')
              ) {
                return false;
              }
              const tx = db.transaction(['bookMeta', 'questions'], 'readonly');
              const meta = await new Promise<{ version?: number } | undefined>(
                (resolveMeta, rejectMeta) => {
                  const getReq = tx.objectStore('bookMeta').get(targetBookId);
                  getReq.onsuccess = () =>
                    resolveMeta(getReq.result as { version?: number } | undefined);
                  getReq.onerror = () => rejectMeta(getReq.error);
                },
              );
              const questionsCount = await new Promise<number>(
                (resolveCount, rejectCount) => {
                  const idx = tx.objectStore('questions').index('bookId');
                  const countReq = idx.count(targetBookId);
                  countReq.onsuccess = () => resolveCount(countReq.result);
                  countReq.onerror = () => rejectCount(countReq.error);
                },
              );
              return (
                (meta?.version ?? 0) >= targetVersion &&
                questionsCount >= targetCount
              );
            } finally {
              db.close();
            }
          },
          {
            targetBookId: bookId,
            targetVersion: minVersion,
            targetCount: minQuestionsCount,
          },
        ),
      { timeout: 15_000 },
    )
    .toBe(true);
}

test.describe.serial('Phase 1 §9.1 Full-Link Acceptance', () => {
  const userEmail = 'e2e-phase1@example.com';
  const userPassword = 'Phase1Pass!2026';

  let harness: E2eHarness;
  let primaryContext: BrowserContext;
  let primaryPage: Page;
  let mergedProgressSnapshot: ProgressPayload;

  test.beforeAll(async ({ browser }) => {
    harness = await startE2eHarness();
    primaryContext = await browser.newContext({
      baseURL: harness.webBaseUrl,
      viewport: { width: 390, height: 844 },
    });
    primaryPage = await primaryContext.newPage();
  });

  test.afterAll(async () => {
    await primaryContext?.close().catch(() => {});
    await harness?.stop();
  });

  test('1. Guest 10-question session -> zero-scroll Summary inline register & merge', async () => {
    await primaryPage.goto('/');
    await expect(
      primaryPage.getByRole('link', { name: '开始今日 10 题' }),
    ).toBeVisible();
    await expect(primaryPage.locator('.book-row[data-book-id="01-trial"]')).toBeVisible();
    await waitForDexieBookVersion(primaryPage, '01-trial', 1, 45);

    await primaryPage.getByRole('link', { name: '开始今日 10 题' }).click();
    await expect(primaryPage).toHaveURL(/\/quiz/);
    await expect(primaryPage.locator('.quiz-topbar__counter')).toHaveText('1/10');

    for (let idx = 0; idx < 10; idx += 1) {
      await expect(primaryPage.locator('.quiz-topbar__counter')).toHaveText(
        `${idx + 1}/10`,
      );
      await answerCurrentQuizQuestion(primaryPage, { forceWrong: idx === 0 });
      await primaryPage.locator('.quiz-next-btn').click();
    }

    await expect(primaryPage).toHaveURL(/\/summary/);
    await expect(
      primaryPage.getByRole('heading', { name: '保存学习曲线，防清缓存丢失' }),
    ).toBeVisible();

    const layoutMetrics = await primaryPage.evaluate(() => {
      const submitBtn = document.querySelector('button.summary-submit-btn');
      const rect = submitBtn?.getBoundingClientRect();
      return {
        scrollHeight: document.documentElement.scrollHeight,
        scrollWidth: document.documentElement.scrollWidth,
        submitBottom: rect ? Math.ceil(rect.bottom) : 9999,
      };
    });
    expect(layoutMetrics.scrollWidth).toBe(390);
    expect(layoutMetrics.scrollHeight).toBeLessThanOrEqual(860);
    expect(layoutMetrics.submitBottom).toBeLessThanOrEqual(844);

    await primaryPage.fill('#summary-email', userEmail);
    await primaryPage.fill('#summary-password', userPassword);
    await primaryPage.getByRole('button', { name: '发送验证码' }).click();
    await expect(primaryPage.locator('.summary-feedback--ok')).toContainText(
      '验证码已发送',
    );

    const registerCode = await harness.waitForEmailCode(userEmail, 'register');
    await primaryPage.fill('#summary-code', registerCode);
    await primaryPage.locator('button.summary-submit-btn').click();

    await expect(primaryPage.locator('.summary-synced-strip')).toContainText(
      '已同步至云端账号',
    );
    await expect(primaryPage.locator('.summary-synced-strip')).toContainText(
      '已合并 10 条',
    );

    const progressRes = await primaryPage.request.get(
      `${harness.webBaseUrl}/api/progress`,
    );
    expect(progressRes.status()).toBe(200);
    const progress = (await progressRes.json()) as ProgressPayload;
    expect(progress.totalReviews).toBe(10);
    expect(progress.cardStates).toHaveLength(10);
    expect(progress.accuracy).toBeCloseTo(0.9, 5);
    expect(progress.streakDays).toBe(1);
    mergedProgressSnapshot = progress;
  });

  test('2. Cross-device sync on isolated browser context shows identical queue & stats', async ({
    browser,
  }) => {
    const secondContext = await browser.newContext({
      baseURL: harness.webBaseUrl,
      viewport: { width: 390, height: 844 },
    });
    const secondPage = await secondContext.newPage();

    try {
      await secondPage.goto('/');
      await secondPage
        .locator('header.topbar')
        .getByRole('button', { name: '登录' })
        .click();

      const modal = secondPage.locator('dialog.app-dialog--modal[open]');
      await expect(modal).toBeVisible();
      await modal.locator('input[type="email"]').fill(userEmail);
      await modal.locator('input[type="password"]').fill(userPassword);
      await modal.getByRole('button', { name: '立即登录' }).click();
      await expect(modal).toBeHidden();

      await expect(
        secondPage.locator('header.topbar .topbar-pill--account'),
      ).toContainText('@');

      const progressRes = await secondPage.request.get(
        `${harness.webBaseUrl}/api/progress`,
      );
      expect(progressRes.status()).toBe(200);
      const secondProgress = (await progressRes.json()) as ProgressPayload;

      expect(secondProgress.totalReviews).toBe(
        mergedProgressSnapshot.totalReviews,
      );
      expect(secondProgress.masteredCount).toBe(
        mergedProgressSnapshot.masteredCount,
      );
      expect(secondProgress.streakDays).toBe(mergedProgressSnapshot.streakDays);
      expect(secondProgress.accuracy).toBeCloseTo(
        mergedProgressSnapshot.accuracy,
        5,
      );
      expect(secondProgress.dueCount).toBe(mergedProgressSnapshot.dueCount);

      const normalizeCards = (cards: ProgressPayload['cardStates']) =>
        [...cards]
          .sort((a, b) => a.questionId.localeCompare(b.questionId))
          .map((c) => ({
            questionId: c.questionId,
            dueAt: c.dueAt,
            reps: c.reps,
            lapses: c.lapses,
          }));

      expect(normalizeCards(secondProgress.cardStates)).toEqual(
        normalizeCards(mergedProgressSnapshot.cardStates),
      );

      await secondPage.goto('/me');
      await expect(secondPage.locator('.week-chart__total')).toContainText(
        '近 7 日共 10 题',
      );
      await expect(secondPage.locator('.stats-strip')).toContainText('90%');
    } finally {
      await secondContext.close();
    }
  });

  test('3. Offline SearchOverlay searches Dexie cache with revision badge', async () => {
    await primaryPage.goto('/');
    await waitForDexieBookVersion(primaryPage, '01-trial', 1, 45);

    await primaryContext.setOffline(true);
    try {
      await primaryPage
        .getByRole('button', { name: '打开全库考点速查' })
        .click();

      const searchDialog = primaryPage.locator(
        'dialog.app-dialog--fullscreen[open]',
      );
      await expect(searchDialog).toBeVisible();
      await expect(searchDialog.locator('.search-overlay__hint')).toContainText(
        '已索引本地缓存',
      );

      await searchDialog.getByRole('searchbox').fill('公司法');
      await expect(searchDialog.locator('.search-result-card').first()).toBeVisible();
      await expect(
        searchDialog.locator('.search-result-card__stem').first(),
      ).toContainText('公司法');
      await expect(
        searchDialog.locator('.search-result-card__rev-badge').first(),
      ).toHaveText('已修订');
      await expect(
        searchDialog.locator('.revision-diff').first(),
      ).toBeVisible();

      await primaryPage.keyboard.press('Escape');
      await expect(searchDialog).toBeHidden();
    } finally {
      await primaryContext.setOffline(false);
    }
  });

  test('4. SkimPage revised filter -> reveal answer -> mark unknown (Again)', async () => {
    await primaryPage.goto('/skim');
    await expect(primaryPage.locator('.skim-card').first()).toBeVisible();

    await primaryPage.getByRole('button', { name: /只看已修订/ }).click();
    const revisedCards = primaryPage.locator('.skim-card');
    const revisedCount = await revisedCards.count();
    expect(revisedCount).toBeGreaterThan(0);

    const firstCard = revisedCards.first();
    const targetQuestionId = await firstCard.getAttribute('data-question-id');
    expect(targetQuestionId).toBeTruthy();
    await expect(firstCard.locator('.skim-tag--revised')).toHaveText('已修订');

    await firstCard.getByRole('button', { name: '点击看答案' }).click();
    await expect(firstCard.locator('.revision-diff')).toBeVisible();
    await expect(firstCard.locator('.revision-diff')).toContainText('旧答案');
    await expect(firstCard.locator('.revision-diff')).toContainText('现答案');

    const markBtn = firstCard.getByRole('button', {
      name: '标为不会，加入复习',
    });
    await markBtn.click();
    await expect(
      firstCard.getByRole('button', { name: '已加入复习队列' }),
    ).toHaveAttribute('aria-pressed', 'true');

    await primaryPage.getByRole('button', { name: /只看不会/ }).click();
    await expect(
      primaryPage.locator(`.skim-card[data-question-id="${targetQuestionId}"]`),
    ).toBeVisible();

    await expect
      .poll(async () => {
        const res = await primaryPage.request.get(
          `${harness.webBaseUrl}/api/progress`,
        );
        const data = (await res.json()) as ProgressPayload;
        return data.totalReviews;
      })
      .toBeGreaterThanOrEqual(11);
  });

  test('5. Live db:publish-revisions hot update -> version bump -> wrong answer renders new diff', async () => {
    const targetQuestion = FIXTURE_QUESTIONS.find(
      (q) => q.id === 'p1-trial-011',
    );
    expect(targetQuestion).toBeDefined();

    const newBasis = '《E2E动态法条核校依据（2027版）》';
    const newReason = 'E2E热更新验证：版本号递增并客户端刷新后展示最新依据';

    harness.publishRevisions([
      {
        id: 'rev-e2e-live-hot-update-011',
        questionId: 'p1-trial-011',
        kind: 'law',
        field: 'answer',
        before: 2,
        after: 0,
        reason: newReason,
        basis: newBasis,
        basisUrl: 'https://flk.npc.gov.cn/',
        createdAt: new Date().toISOString(),
      },
    ]);

    const booksRes = await primaryPage.request.get(
      `${harness.webBaseUrl}/api/books`,
    );
    expect(booksRes.status()).toBe(200);
    const booksPayload = (await booksRes.json()) as {
      books: Array<{ id: string; version: number }>;
    };
    const trialBook = booksPayload.books.find((b) => b.id === '01-trial');
    expect(trialBook?.version).toBe(2);

    await primaryPage.goto('/');
    await waitForDexieBookVersion(primaryPage, '01-trial', 2, 45);

    await primaryPage.goto('/quiz?bookId=01-trial');
    await expect(primaryPage.locator('.quiz-stem')).toBeVisible();

    let foundTarget = false;
    for (let step = 0; step < 10; step += 1) {
      const currentStem = (
        await primaryPage.locator('.quiz-stem').innerText()
      ).trim();
      if (currentStem === targetQuestion!.stem) {
        foundTarget = true;
        await primaryPage.locator('.quiz-options .quiz-option').nth(2).click();
        await expect(primaryPage.locator('.quiz-verdict--wrong')).toHaveText(
          '答错了',
        );
        const diffBlock = primaryPage.locator('.quiz-feedback .revision-diff');
        await expect(diffBlock).toBeVisible();
        await expect(
          diffBlock.locator('.revision-diff__row--before'),
        ).toContainText('白露、寒露');
        await expect(
          diffBlock.locator('.revision-diff__row--after'),
        ).toContainText('清明、谷雨');
        await expect(diffBlock).toContainText(newReason);
        await expect(diffBlock).toContainText(newBasis);
        break;
      }
      await answerCurrentQuizQuestion(primaryPage);
      await primaryPage.locator('.quiz-next-btn').click();
    }

    expect(foundTarget).toBe(true);
  });

  test('6. Paid book paywall + Q10 trial jump + 16-char activation code unlock', async () => {
    const lockedRes = await primaryPage.request.get(
      `${harness.webBaseUrl}/api/books/02-law/questions`,
    );
    expect(lockedRes.status()).toBe(200);
    const lockedPayload = (await lockedRes.json()) as {
      questions: Array<{ id: string }>;
      truncated: boolean;
      totalCount: number;
    };
    expect(lockedPayload.truncated).toBe(true);
    expect(lockedPayload.totalCount).toBe(20);
    expect(lockedPayload.questions).toHaveLength(10);
    for (const q of lockedPayload.questions) {
      expect(q.id).not.toMatch(/p1-law-0(1[1-9]|20)/);
    }

    await primaryPage.goto('/me');
    const incBtn = primaryPage.getByRole('button', { name: '增加每日新题上限' });
    await expect(incBtn).toBeVisible();
    for (let i = 0; i < 3; i += 1) {
      await incBtn.click();
    }
    await expect(primaryPage.locator('.stepper__val')).toHaveText('35 题');

    await primaryPage.goto('/quiz?bookId=02-law');
    await expect(primaryPage.locator('.quiz-topbar__counter')).toHaveText('1/10');

    for (let idx = 0; idx < 10; idx += 1) {
      await expect(primaryPage.locator('.quiz-topbar__counter')).toHaveText(
        `${idx + 1}/10`,
      );
      await answerCurrentQuizQuestion(primaryPage);
      await primaryPage.locator('.quiz-next-btn').click();
    }

    await expect(primaryPage).toHaveURL(/\/unlock\?from=trial&bookId=02-law/);
    await expect(primaryPage.locator('.unlock-trial-strip')).toContainText(
      '试做 10 题已完成',
    );

    const code = harness.generateActivationCode('e2e-phase1');
    await primaryPage.locator('input.unlock-code-input').fill(code);
    await primaryPage.getByRole('button', { name: '立即兑换并解锁' }).click();

    await expect(
      primaryPage.getByRole('heading', { name: '已永久解锁全库题册' }),
    ).toBeVisible();

    const unlockedRes = await primaryPage.request.get(
      `${harness.webBaseUrl}/api/books/02-law/questions`,
    );
    expect(unlockedRes.status()).toBe(200);
    const unlockedPayload = (await unlockedRes.json()) as {
      questions: Array<{ id: string }>;
      truncated: boolean;
      totalCount: number;
    };
    expect(unlockedPayload.truncated).toBe(false);
    expect(unlockedPayload.totalCount).toBe(20);
    expect(unlockedPayload.questions).toHaveLength(20);

    await primaryPage.getByRole('link', { name: '返回首页刷题' }).click();
    await expect(primaryPage).toHaveURL(/\/$/);

    for (const paidId of [
      '02-law',
      '03-politics-economy',
      '04-history-culture',
      '05-geo-tech',
    ]) {
      await expect(
        primaryPage.locator(`.book-row[data-book-id="${paidId}"] .book-badge`),
      ).toHaveText('已解锁');
    }

    const screenshotPath = process.env.E2E_UNLOCKED_HOME_SCREENSHOT;
    if (screenshotPath) {
      mkdirSync(dirname(screenshotPath), { recursive: true });
      await primaryPage.screenshot({ path: screenshotPath, fullPage: true });
    }

    await primaryPage.goto('/skim?bookId=02-law');
    await expect(primaryPage.locator('.skim-card')).toHaveCount(20);
    await expect(
      primaryPage.locator('.skim-card[data-question-id="p1-law-011"]'),
    ).toBeVisible();
    await expect(
      primaryPage.locator('.skim-card[data-question-id="p1-law-020"]'),
    ).toBeVisible();

    await primaryPage.goto('/me');
    await primaryPage.getByRole('button', { name: '退出登录' }).click();
    await expect(
      primaryPage.getByRole('heading', { name: '游客模式' }),
    ).toBeVisible();

    await expect
      .poll(() =>
        primaryPage.evaluate(async () => {
          if (!('serviceWorker' in navigator)) {
            return false;
          }
          await navigator.serviceWorker.ready;
          return Boolean(navigator.serviceWorker.controller);
        }),
      )
      .toBe(true);

    await primaryContext.setOffline(true);
    try {
      await primaryPage.goto('/skim?bookId=02-law');
      await expect(primaryPage.locator('.skim-toolbar')).toBeVisible();
      await expect(
        primaryPage.locator('.skim-state-card[role="status"]'),
      ).toBeHidden();

      for (let num = 11; num <= 20; num += 1) {
        const paidId = `p1-law-${String(num).padStart(3, '0')}`;
        await expect(
          primaryPage.locator(`.skim-card[data-question-id="${paidId}"]`),
        ).toHaveCount(0);
      }

      const renderedQuestionIds = await primaryPage
        .locator('.skim-card')
        .evaluateAll((nodes) =>
          nodes
            .map((node) => node.getAttribute('data-question-id') ?? '')
            .filter(Boolean),
        );
      expect(
        renderedQuestionIds.filter((id) => /^p1-law-0(1[1-9]|20)$/.test(id)),
      ).toEqual([]);
    } finally {
      await primaryContext.setOffline(false);
    }
  });

  test('7. 390 x 844 zero horizontal overflow sweep across 7 pages and primary overlays', async ({
    browser,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    const onConsole = (msg: { type(): string; text(): string }) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    };
    const onPageError = (err: Error) => {
      pageErrors.push(err.message);
    };

    primaryPage.on('console', onConsole);
    primaryPage.on('pageerror', onPageError);

    try {
      const routes = [
        '/',
        '/practice',
        '/me',
        '/quiz',
        '/summary',
        '/skim',
        '/unlock?from=trial&bookId=02-law',
      ];

      for (const route of routes) {
        await primaryPage.goto(route);
        await primaryPage.waitForLoadState('networkidle');
        const scrollWidth = await primaryPage.evaluate(
          () => document.documentElement.scrollWidth,
        );
        expect(scrollWidth, `overflow on ${route}`).toBe(390);
      }

      await primaryPage.goto('/');
      await primaryPage
        .getByRole('button', { name: '打开全库考点速查' })
        .click();
      await expect(
        primaryPage.locator('dialog.app-dialog--fullscreen[open]'),
      ).toBeVisible();
      expect(
        await primaryPage.evaluate(() => document.documentElement.scrollWidth),
        'overflow on SearchOverlay',
      ).toBe(390);
      await primaryPage.keyboard.press('Escape');
      await expect(
        primaryPage.locator('dialog.app-dialog--fullscreen[open]'),
      ).toBeHidden();

      await primaryPage.locator('button.trust-bar').click();
      await expect(
        primaryPage.locator('dialog.app-dialog--sheet[open]'),
      ).toBeVisible();
      expect(
        await primaryPage.evaluate(() => document.documentElement.scrollWidth),
        'overflow on RevisionSamplesDrawer',
      ).toBe(390);
      await primaryPage.keyboard.press('Escape');
      await expect(
        primaryPage.locator('dialog.app-dialog--sheet[open]'),
      ).toBeHidden();

      const guestContext = await browser.newContext({
        baseURL: harness.webBaseUrl,
        viewport: { width: 390, height: 844 },
      });
      const guestPage = await guestContext.newPage();
      guestPage.on('console', onConsole);
      guestPage.on('pageerror', onPageError);
      try {
        await guestPage.goto('/');
        await guestPage
          .locator('header.topbar')
          .getByRole('button', { name: '登录' })
          .click();
        await expect(
          guestPage.locator('dialog.app-dialog--modal[open]'),
        ).toBeVisible();
        expect(
          await guestPage.evaluate(() => document.documentElement.scrollWidth),
          'overflow on AuthModal',
        ).toBe(390);
        await guestPage.keyboard.press('Escape');
        await expect(
          guestPage.locator('dialog.app-dialog--modal[open]'),
        ).toBeHidden();
      } finally {
        await guestContext.close();
      }
    } finally {
      primaryPage.off('console', onConsole);
      primaryPage.off('pageerror', onPageError);
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
