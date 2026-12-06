import type {
  BookQuestionsResponse,
  BookSummary,
  Question,
  QuestionRevision,
  ReviewRating,
  ReviewSource,
} from '@changshi/shared/schemas';
import {
  type BookCacheMeta,
  type ChangshiDb,
  db,
  type GuestDeferOverridesMap,
  type GuestReviewRecord,
  type PendingReviewRecord,
} from './dexie';
import type { FetchBookQuestionsResult } from '../lib/api';
import {
  DEFAULT_PREFERENCES,
  normalizeColorScheme,
  normalizeDailyNewLimit,
  normalizeFontSize,
  type UserPreferences,
} from '../lib/preferences';

export type BookQuestionsFetcher = (
  book: BookSummary,
  meta: BookCacheMeta | undefined,
) => Promise<FetchBookQuestionsResult>;

export interface SyncBooksResult {
  readonly updatedBookIds: readonly string[];
  readonly skippedBookIds: readonly string[];
  readonly failedBookIds: readonly string[];
}

function sortRevisions(
  revisions: readonly QuestionRevision[],
): QuestionRevision[] {
  return [...revisions].sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      return a.createdAt < b.createdAt ? -1 : 1;
    }
    if (a.id < b.id) {
      return -1;
    }
    if (a.id > b.id) {
      return 1;
    }
    return 0;
  });
}

function hydrateQuestionsWithRevisions(
  questions: readonly Question[],
  revisions: readonly QuestionRevision[],
): Question[] {
  const revisionsByQuestionId = new Map<string, QuestionRevision[]>();
  for (const rev of revisions) {
    const list = revisionsByQuestionId.get(rev.questionId);
    if (list) {
      list.push(rev);
    } else {
      revisionsByQuestionId.set(rev.questionId, [rev]);
    }
  }

  return [...questions]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((q) => {
      const fromTable = revisionsByQuestionId.get(q.id);
      const merged =
        fromTable && fromTable.length > 0 ? fromTable : q.revisions ?? [];
      return {
        ...q,
        revisions: sortRevisions(merged),
      };
    });
}

export async function getCachedBooks(
  database: ChangshiDb = db,
): Promise<BookSummary[]> {
  const rows = await database.books.toArray();
  return rows.sort((a, b) => {
    if (a.sort !== b.sort) {
      return a.sort - b.sort;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export async function saveCachedBooks(
  books: readonly BookSummary[],
  database: ChangshiDb = db,
): Promise<void> {
  const incomingIds = new Set(books.map((book) => book.id));
  await database.transaction(
    'rw',
    [database.books, database.bookMeta, database.questions, database.revisions],
    async () => {
      const existingBooks = await database.books.toArray();
      const removedBookIds = existingBooks
        .map((book) => book.id)
        .filter((id) => !incomingIds.has(id));

      if (removedBookIds.length > 0) {
        for (const removedId of removedBookIds) {
          const oldQuestions = await database.questions
            .where('bookId')
            .equals(removedId)
            .primaryKeys();
          if (oldQuestions.length > 0) {
            await database.revisions
              .where('questionId')
              .anyOf(oldQuestions)
              .delete();
          }
          await database.questions.where('bookId').equals(removedId).delete();
          await database.bookMeta.delete(removedId);
          await database.books.delete(removedId);
        }
      }

      if (books.length > 0) {
        await database.books.bulkPut([...books]);
      }
    },
  );
}

export function getBookCacheMeta(
  bookId: string,
  database: ChangshiDb = db,
): Promise<BookCacheMeta | undefined> {
  return database.bookMeta.get(bookId);
}

export function listBookCacheMeta(
  database: ChangshiDb = db,
): Promise<BookCacheMeta[]> {
  return database.bookMeta.toArray();
}

export async function replaceBookQuestionsCache(
  payload: BookQuestionsResponse,
  etag: string | null = null,
  database: ChangshiDb = db,
  now: Date = new Date(),
): Promise<void> {
  const normalizedQuestions = payload.questions.map((question) => ({
    ...question,
    revisions: sortRevisions(question.revisions ?? []),
  }));
  const allRevisions: QuestionRevision[] = [];
  for (const question of normalizedQuestions) {
    for (const revision of question.revisions) {
      allRevisions.push(revision);
    }
  }

  const meta: BookCacheMeta = {
    bookId: payload.book.id,
    version: payload.book.version,
    etag,
    unlocked: payload.book.unlocked,
    truncated: payload.truncated,
    totalCount: payload.totalCount,
    syncedAt: now.toISOString(),
  };

  await database.transaction(
    'rw',
    [database.books, database.bookMeta, database.questions, database.revisions],
    async () => {
      const existingQuestionIds = await database.questions
        .where('bookId')
        .equals(payload.book.id)
        .primaryKeys();
      if (existingQuestionIds.length > 0) {
        await database.revisions
          .where('questionId')
          .anyOf(existingQuestionIds)
          .delete();
      }
      await database.questions
        .where('bookId')
        .equals(payload.book.id)
        .delete();

      if (normalizedQuestions.length > 0) {
        await database.questions.bulkPut(normalizedQuestions);
      }
      if (allRevisions.length > 0) {
        await database.revisions.bulkPut(allRevisions);
      }

      await database.books.put(payload.book);
      await database.bookMeta.put(meta);
    },
  );
}

export function needsBookSync(
  book: BookSummary,
  meta: BookCacheMeta | undefined,
): boolean {
  if (!meta) {
    return true;
  }
  return meta.version !== book.version || meta.unlocked !== book.unlocked;
}

export async function syncBooksAndQuestions(
  books: readonly BookSummary[],
  fetcher: BookQuestionsFetcher,
  database: ChangshiDb = db,
): Promise<SyncBooksResult> {
  await saveCachedBooks(books, database);

  const metas = await listBookCacheMeta(database);
  const metaByBookId = new Map<string, BookCacheMeta>();
  for (const meta of metas) {
    metaByBookId.set(meta.bookId, meta);
  }

  const updatedBookIds: string[] = [];
  const skippedBookIds: string[] = [];
  const failedBookIds: string[] = [];

  for (const book of books) {
    const existingMeta = metaByBookId.get(book.id);
    if (!needsBookSync(book, existingMeta)) {
      skippedBookIds.push(book.id);
      continue;
    }

    try {
      const result = await fetcher(book, existingMeta);
      if (result.status === 304) {
        if (existingMeta) {
          await database.bookMeta.put({
            ...existingMeta,
            version: book.version,
            unlocked: book.unlocked,
            etag: result.etag ?? existingMeta.etag,
            syncedAt: new Date().toISOString(),
          });
        }
        skippedBookIds.push(book.id);
        continue;
      }

      await replaceBookQuestionsCache(result.data, result.etag, database);
      updatedBookIds.push(book.id);
    } catch {
      failedBookIds.push(book.id);
    }
  }

  return {
    updatedBookIds,
    skippedBookIds,
    failedBookIds,
  };
}

export async function getCachedQuestions(
  bookId?: string,
  database: ChangshiDb = db,
): Promise<Question[]> {
  if (!bookId) {
    return getAllCachedQuestionsWithRevisions(database);
  }
  const questions = await database.questions
    .where('bookId')
    .equals(bookId)
    .toArray();
  if (questions.length === 0) {
    return [];
  }
  const questionIds = questions.map((q) => q.id);
  const revisions = await database.revisions
    .where('questionId')
    .anyOf(questionIds)
    .toArray();
  return hydrateQuestionsWithRevisions(questions, revisions);
}

export async function getCachedQuestionWithRevisions(
  questionId: string,
  database: ChangshiDb = db,
): Promise<Question | undefined> {
  const question = await database.questions.get(questionId);
  if (!question) {
    return undefined;
  }
  const revisions = await database.revisions
    .where('questionId')
    .equals(questionId)
    .toArray();
  const merged =
    revisions.length > 0 ? revisions : question.revisions ?? [];
  return {
    ...question,
    revisions: sortRevisions(merged),
  };
}

export async function getAllCachedQuestionsWithRevisions(
  database: ChangshiDb = db,
): Promise<Question[]> {
  const [questions, revisions] = await Promise.all([
    database.questions.toArray(),
    database.revisions.toArray(),
  ]);
  return hydrateQuestionsWithRevisions(questions, revisions);
}

export async function addGuestReview(
  record: GuestReviewRecord,
  database: ChangshiDb = db,
): Promise<void> {
  await database.guestReviews.put(record);
}

export async function listGuestReviews(
  database: ChangshiDb = db,
): Promise<GuestReviewRecord[]> {
  const rows = await database.guestReviews.toArray();
  return rows.sort((a, b) => {
    if (a.reviewedAt !== b.reviewedAt) {
      return a.reviewedAt < b.reviewedAt ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export async function removeGuestReviewsByIds(
  ids: readonly string[],
  database: ChangshiDb = db,
): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  await database.guestReviews.bulkDelete([...ids]);
}

export async function clearGuestReviews(
  database: ChangshiDb = db,
): Promise<void> {
  await database.guestReviews.clear();
}

export async function getGuestDeferOverrides(
  database: ChangshiDb = db,
): Promise<GuestDeferOverridesMap> {
  const record = await database.preferences.get('guestDeferOverrides');
  if (
    record &&
    record.key === 'guestDeferOverrides' &&
    typeof record.value === 'object' &&
    record.value !== null
  ) {
    return { ...record.value };
  }
  return {};
}

export async function saveGuestDeferOverrides(
  overrides: GuestDeferOverridesMap,
  database: ChangshiDb = db,
): Promise<void> {
  await database.preferences.put({
    key: 'guestDeferOverrides',
    value: overrides,
  });
}

export async function clearGuestDeferOverrides(
  database: ChangshiDb = db,
): Promise<void> {
  await database.preferences.delete('guestDeferOverrides');
}

export async function clearGuestData(
  database: ChangshiDb = db,
): Promise<void> {
  await database.transaction(
    'rw',
    [database.guestReviews, database.preferences],
    async () => {
      await database.guestReviews.clear();
      await database.preferences.delete('guestDeferOverrides');
    },
  );
}

export interface EnqueuePendingReviewInput {
  readonly id: string;
  readonly questionId: string;
  readonly rating: ReviewRating;
  readonly source: ReviewSource;
  readonly reviewedAt: string;
  readonly lastError?: string | null;
}

export async function enqueuePendingReview(
  input: EnqueuePendingReviewInput,
  database: ChangshiDb = db,
  now: Date = new Date(),
): Promise<void> {
  const existing = await database.pendingReviews.get(input.id);
  const record: PendingReviewRecord = existing
    ? {
        ...existing,
        lastError: input.lastError ?? existing.lastError,
      }
    : {
        id: input.id,
        questionId: input.questionId,
        rating: input.rating,
        source: input.source,
        reviewedAt: input.reviewedAt,
        attempts: 0,
        lastError: input.lastError ?? null,
        createdAt: now.toISOString(),
      };
  await database.pendingReviews.put(record);
}

export async function listPendingReviews(
  database: ChangshiDb = db,
): Promise<PendingReviewRecord[]> {
  const rows = await database.pendingReviews.toArray();
  return rows.sort((a, b) => {
    if (a.reviewedAt !== b.reviewedAt) {
      return a.reviewedAt < b.reviewedAt ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export async function markPendingReviewAttempt(
  id: string,
  lastError: string,
  database: ChangshiDb = db,
): Promise<void> {
  const existing = await database.pendingReviews.get(id);
  if (!existing) {
    return;
  }
  await database.pendingReviews.put({
    ...existing,
    attempts: existing.attempts + 1,
    lastError,
  });
}

export async function removePendingReview(
  id: string,
  database: ChangshiDb = db,
): Promise<void> {
  await database.pendingReviews.delete(id);
}

export async function clearPendingReviews(
  database: ChangshiDb = db,
): Promise<void> {
  await database.pendingReviews.clear();
}

export async function clearAuthScopedCache(
  database: ChangshiDb = db,
): Promise<void> {
  await database.transaction(
    'rw',
    [
      database.books,
      database.bookMeta,
      database.questions,
      database.revisions,
      database.pendingReviews,
    ],
    async () => {
      await database.pendingReviews.clear();

      const allBooks = await database.books.toArray();
      const paidBooks = allBooks.filter((book) => book.access === 'paid');
      const paidBookIds = paidBooks.map((book) => book.id);

      for (const paidBookId of paidBookIds) {
        const questionIds = await database.questions
          .where('bookId')
          .equals(paidBookId)
          .primaryKeys();
        if (questionIds.length > 0) {
          await database.revisions
            .where('questionId')
            .anyOf(questionIds)
            .delete();
        }
        await database.questions.where('bookId').equals(paidBookId).delete();
        await database.bookMeta.delete(paidBookId);
      }

      if (paidBooks.length > 0) {
        await database.books.bulkPut(
          paidBooks.map((book) => ({
            ...book,
            unlocked: false,
          })),
        );
      }
    },
  );
}

export async function getPreferences(
  database: ChangshiDb = db,
): Promise<UserPreferences> {
  const rows = await database.preferences.toArray();
  let dailyNewLimit = DEFAULT_PREFERENCES.dailyNewLimit;
  let fontSize = DEFAULT_PREFERENCES.fontSize;
  let colorScheme = DEFAULT_PREFERENCES.colorScheme;

  for (const row of rows) {
    if (row.key === 'dailyNewLimit') {
      dailyNewLimit = normalizeDailyNewLimit(row.value);
    } else if (row.key === 'fontSize') {
      fontSize = normalizeFontSize(row.value);
    } else if (row.key === 'colorScheme') {
      colorScheme = normalizeColorScheme(row.value);
    }
  }

  return {
    dailyNewLimit,
    fontSize,
    colorScheme,
  };
}

export async function updatePreferences(
  patch: Partial<UserPreferences>,
  database: ChangshiDb = db,
): Promise<UserPreferences> {
  return database.transaction('rw', database.preferences, async () => {
    const writes: Array<
      | { key: 'dailyNewLimit'; value: number }
      | { key: 'fontSize'; value: 'normal' | 'large' }
      | { key: 'colorScheme'; value: 'system' | 'light' | 'dark' }
    > = [];

    if (patch.dailyNewLimit !== undefined) {
      writes.push({
        key: 'dailyNewLimit',
        value: normalizeDailyNewLimit(patch.dailyNewLimit),
      });
    }
    if (patch.fontSize !== undefined) {
      writes.push({
        key: 'fontSize',
        value: normalizeFontSize(patch.fontSize),
      });
    }
    if (patch.colorScheme !== undefined) {
      writes.push({
        key: 'colorScheme',
        value: normalizeColorScheme(patch.colorScheme),
      });
    }

    if (writes.length > 0) {
      await database.preferences.bulkPut(writes);
    }

    return getPreferences(database);
  });
}
