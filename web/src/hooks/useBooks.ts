import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BookQuestionsResponse,
  BookSummary,
  Question,
  RedeemCodeRequest,
  RedeemCodeResponse,
  RevisionSamplesResponse,
  UnlockConfigResponse,
} from '@changshi/shared/schemas';
import {
  fetchBookQuestions,
  fetchBooks,
  fetchRevisionSamples,
  fetchUnlockConfig,
  redeemActivationCode,
} from '../lib/api';
import { AUTH_ME_QUERY_KEY } from './useAuth';

export const BOOKS_QUERY_KEY = ['books'] as const;
export const CACHED_QUESTIONS_QUERY_KEY = ['cached-questions'] as const;
export const REVISION_SAMPLES_QUERY_KEY = ['revisions', 'samples'] as const;
export const UNLOCK_CONFIG_QUERY_KEY = ['unlock', 'config'] as const;

export function bookQuestionsQueryKey(bookId: string) {
  return ['book-questions', bookId] as const;
}

export function useBooks() {
  const queryClient = useQueryClient();
  const [isSyncing, setIsSyncing] = useState(false);
  const lastSyncSignatureRef = useRef<string>('');

  const query = useQuery<BookSummary[]>({
    queryKey: BOOKS_QUERY_KEY,
    networkMode: 'always',
    queryFn: async () => {
      const repo = await import('../db/repository');
      try {
        const response = await fetchBooks();
        await repo.saveCachedBooks(response.books);
        return response.books;
      } catch (error) {
        const cached = await repo.getCachedBooks();
        if (cached.length > 0) {
          return cached;
        }
        throw error;
      }
    },
    staleTime: 60_000,
  });

  const books = query.data ?? [];

  const syncNow = useCallback(
    async (targetBooks: readonly BookSummary[] = books) => {
      if (targetBooks.length === 0) {
        return;
      }
      setIsSyncing(true);
      try {
        const repo = await import('../db/repository');
        const result = await repo.syncBooksAndQuestions(
          targetBooks,
          (book, meta) =>
            fetchBookQuestions(book.id, {
              version: meta?.version,
              etag: meta?.etag,
            }),
        );
        if (result.updatedBookIds.length > 0) {
          await Promise.all([
            queryClient.invalidateQueries({
              queryKey: CACHED_QUESTIONS_QUERY_KEY,
            }),
            ...result.updatedBookIds.map((bookId) =>
              queryClient.invalidateQueries({
                queryKey: bookQuestionsQueryKey(bookId),
              }),
            ),
          ]);
        }
      } finally {
        setIsSyncing(false);
      }
    },
    [books, queryClient],
  );

  useEffect(() => {
    if (books.length === 0) {
      return;
    }
    const signature = books
      .map((book) => `${book.id}:${book.version}:${book.unlocked ? 1 : 0}`)
      .join('|');
    if (signature === lastSyncSignatureRef.current) {
      return;
    }
    lastSyncSignatureRef.current = signature;
    void syncNow(books);
  }, [books, syncNow]);

  const refreshBooks = useCallback(async () => {
    lastSyncSignatureRef.current = '';
    await queryClient.invalidateQueries({ queryKey: BOOKS_QUERY_KEY });
  }, [queryClient]);

  return {
    books,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    isSyncing,
    refreshBooks,
    syncNow,
  };
}

export function useBookQuestions(bookId: string | undefined) {
  const query = useQuery<BookQuestionsResponse>({
    queryKey: bookQuestionsQueryKey(bookId ?? ''),
    enabled: Boolean(bookId),
    networkMode: 'always',
    queryFn: async () => {
      if (!bookId) {
        throw new Error('bookId is required');
      }
      const repo = await import('../db/repository');
      const [cachedBooks, meta] = await Promise.all([
        repo.getCachedBooks(),
        repo.getBookCacheMeta(bookId),
      ]);
      const cachedBook = cachedBooks.find((item) => item.id === bookId);

      try {
        const result = await fetchBookQuestions(bookId, {
          version: meta?.version,
          etag: meta?.etag,
        });
        if (result.status === 200) {
          await repo.replaceBookQuestionsCache(result.data, result.etag);
          return result.data;
        }
        const cachedQuestions = await repo.getCachedQuestions(bookId);
        if (cachedBook && meta) {
          return {
            book: cachedBook,
            questions: cachedQuestions,
            truncated: meta.truncated,
            totalCount: meta.totalCount,
            trialLimit: cachedBook.trialLimit,
          };
        }
        const fresh = await fetchBookQuestions(bookId);
        if (fresh.status === 200) {
          await repo.replaceBookQuestionsCache(fresh.data, fresh.etag);
          return fresh.data;
        }
        throw new Error('题册缓存为空且服务端返回 304');
      } catch (error) {
        const cachedQuestions = await repo.getCachedQuestions(bookId);
        if (cachedBook && cachedQuestions.length > 0) {
          return {
            book: cachedBook,
            questions: cachedQuestions,
            truncated: meta?.truncated ?? false,
            totalCount: meta?.totalCount ?? cachedBook.questionCount,
            trialLimit: cachedBook.trialLimit,
          };
        }
        throw error;
      }
    },
    staleTime: 60_000,
  });

  return {
    book: query.data?.book ?? null,
    questions: query.data?.questions ?? [],
    truncated: query.data?.truncated ?? false,
    totalCount: query.data?.totalCount ?? 0,
    trialLimit: query.data?.trialLimit ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
  };
}

export function useAllCachedQuestions() {
  const query = useQuery<Question[]>({
    queryKey: CACHED_QUESTIONS_QUERY_KEY,
    networkMode: 'always',
    queryFn: async () => {
      const repo = await import('../db/repository');
      return repo.getAllCachedQuestionsWithRevisions();
    },
    staleTime: 10_000,
  });

  return {
    questions: query.data ?? [],
    isLoading: query.isLoading,
    refetch: query.refetch,
  };
}

export function useRevisionSamples(enabled = true) {
  const query = useQuery<RevisionSamplesResponse>({
    queryKey: REVISION_SAMPLES_QUERY_KEY,
    enabled,
    queryFn: () => fetchRevisionSamples(),
    staleTime: 5 * 60_000,
  });

  return {
    samples: query.data?.samples ?? [],
    verifiedCount: query.data?.verifiedCount ?? 0,
    revisedCount: query.data?.revisedCount ?? 0,
    totalCount: query.data?.totalCount ?? 0,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
  };
}

export function useUnlockConfig() {
  const query = useQuery<UnlockConfigResponse>({
    queryKey: UNLOCK_CONFIG_QUERY_KEY,
    queryFn: () => fetchUnlockConfig(),
    staleTime: 60_000,
  });

  return {
    config: query.data ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
  };
}

export function useRedeemActivationCode() {
  const queryClient = useQueryClient();

  return useMutation<RedeemCodeResponse, Error, RedeemCodeRequest>({
    mutationFn: (input) => redeemActivationCode(input),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: UNLOCK_CONFIG_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: BOOKS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ['book-questions'] }),
        queryClient.invalidateQueries({ queryKey: CACHED_QUESTIONS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ['progress'] }),
      ]);
    },
  });
}
