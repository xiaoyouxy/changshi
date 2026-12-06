import type {
  CardStateDto,
  ImportGuestReviewsRequest,
  ImportGuestReviewsResponse,
  ProgressResponse,
  ReviewInput,
  ReviewSubmitResponse,
} from '@changshi/shared/schemas';
import type { ChangshiDb } from '../db/dexie';
import {
  type ApiClient,
  apiClient,
  importGuestReviews,
  isApiClientError,
  submitReview,
} from './api';

export const MAX_GUEST_IMPORT_BATCH = 500;

export interface FlushPendingReviewsOptions {
  readonly client?: ApiClient;
  readonly database?: ChangshiDb;
  readonly submitter?: (input: ReviewInput) => Promise<ReviewSubmitResponse>;
}

export interface FlushPendingReviewsResult {
  readonly flushedCount: number;
  readonly droppedCount: number;
  readonly failedCount: number;
  readonly remainingCount: number;
  readonly stoppedUnauthorized: boolean;
  readonly lastCardState: CardStateDto | null;
}

export interface MergeGuestReviewsOptions {
  readonly client?: ApiClient;
  readonly database?: ChangshiDb;
  readonly importer?: (
    input: ImportGuestReviewsRequest,
  ) => Promise<ImportGuestReviewsResponse>;
}

export interface MergeGuestReviewsResult {
  readonly importedCount: number;
  readonly skippedCount: number;
  readonly totalAttempted: number;
  readonly progress: ProgressResponse | null;
}

export function isPermanentReviewError(error: unknown): boolean {
  if (!isApiClientError(error) || error.isNetworkError) {
    return false;
  }
  return (
    error.status === 400 ||
    error.status === 403 ||
    error.status === 404 ||
    error.status === 409
  );
}

const activeFlushes = new WeakMap<object, Promise<FlushPendingReviewsResult>>();
const DEFAULT_FLUSH_KEY = {};

async function runFlushPendingReviews(
  options: FlushPendingReviewsOptions,
): Promise<FlushPendingReviewsResult> {
  const repo = await import('../db/repository');
  const pending = await repo.listPendingReviews(options.database);
  if (pending.length === 0) {
    return {
      flushedCount: 0,
      droppedCount: 0,
      failedCount: 0,
      remainingCount: 0,
      stoppedUnauthorized: false,
      lastCardState: null,
    };
  }

  const submit =
    options.submitter ??
    ((input: ReviewInput) => submitReview(input, options.client ?? apiClient));

  let flushedCount = 0;
  let droppedCount = 0;
  let failedCount = 0;
  let stoppedUnauthorized = false;
  let lastCardState: CardStateDto | null = null;

  for (const item of pending) {
    try {
      const response = await submit({
        id: item.id,
        questionId: item.questionId,
        rating: item.rating,
        reviewedAt: item.reviewedAt,
        source: item.source,
      });
      await repo.removePendingReview(item.id, options.database);
      flushedCount += 1;
      lastCardState = response.cardState;
    } catch (error) {
      if (isApiClientError(error) && error.status === 401) {
        stoppedUnauthorized = true;
        break;
      }
      if (isPermanentReviewError(error)) {
        await repo.removePendingReview(item.id, options.database);
        droppedCount += 1;
        continue;
      }
      const message =
        error instanceof Error ? error.message : '复习记录同步失败';
      await repo.markPendingReviewAttempt(item.id, message, options.database);
      failedCount += 1;
    }
  }

  const remaining = await repo.listPendingReviews(options.database);
  return {
    flushedCount,
    droppedCount,
    failedCount,
    remainingCount: remaining.length,
    stoppedUnauthorized,
    lastCardState,
  };
}

export function flushPendingReviews(
  options: FlushPendingReviewsOptions = {},
): Promise<FlushPendingReviewsResult> {
  const key = options.database ?? DEFAULT_FLUSH_KEY;
  const existing = activeFlushes.get(key);
  if (existing) {
    return existing;
  }

  const promise = runFlushPendingReviews(options).finally(() => {
    activeFlushes.delete(key);
  });
  activeFlushes.set(key, promise);
  return promise;
}

export async function mergeGuestReviewsIntoAccount(
  options: MergeGuestReviewsOptions = {},
): Promise<MergeGuestReviewsResult> {
  const repo = await import('../db/repository');
  const guestReviews = await repo.listGuestReviews(options.database);
  if (guestReviews.length === 0) {
    return {
      importedCount: 0,
      skippedCount: 0,
      totalAttempted: 0,
      progress: null,
    };
  }

  const importer =
    options.importer ??
    ((input: ImportGuestReviewsRequest) =>
      importGuestReviews(input, options.client ?? apiClient));

  let importedCount = 0;
  let skippedCount = 0;
  let lastProgress: ProgressResponse | null = null;

  for (
    let offset = 0;
    offset < guestReviews.length;
    offset += MAX_GUEST_IMPORT_BATCH
  ) {
    const batch = guestReviews.slice(offset, offset + MAX_GUEST_IMPORT_BATCH);
    const response = await importer({
      reviews: batch.map((item) => ({
        id: item.id,
        questionId: item.questionId,
        rating: item.rating,
        reviewedAt: item.reviewedAt,
        source: item.source,
      })),
    });

    importedCount += response.importedCount;
    skippedCount += response.skippedCount;
    lastProgress = response.progress;

    await repo.removeGuestReviewsByIds(
      batch.map((item) => item.id),
      options.database,
    );
  }

  await repo.clearGuestDeferOverrides(options.database);

  return {
    importedCount,
    skippedCount,
    totalAttempted: guestReviews.length,
    progress: lastProgress,
  };
}
