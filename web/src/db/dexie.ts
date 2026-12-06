import Dexie, { type EntityTable } from 'dexie';
import type {
  BookSummary,
  Question,
  QuestionRevision,
  ReviewRating,
  ReviewSource,
} from '@changshi/shared/schemas';

export type FontSize = 'normal' | 'large';
export type ColorScheme = 'system' | 'light' | 'dark';

export interface GuestReviewRecord {
  id: string;
  questionId: string;
  rating: ReviewRating;
  source: ReviewSource;
  reviewedAt: string;
}

export interface PendingReviewRecord {
  id: string;
  questionId: string;
  rating: ReviewRating;
  source: ReviewSource;
  reviewedAt: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

export interface BookCacheMeta {
  bookId: string;
  version: number;
  etag: string | null;
  unlocked: boolean;
  truncated: boolean;
  totalCount: number;
  syncedAt: string;
}

export interface GuestDeferOverride {
  dueAt: string;
  deferredAt: string;
}

export type GuestDeferOverridesMap = Record<string, GuestDeferOverride>;

export type PreferenceRecord =
  | { key: 'dailyNewLimit'; value: number }
  | { key: 'fontSize'; value: FontSize }
  | { key: 'colorScheme'; value: ColorScheme }
  | { key: 'guestDeferOverrides'; value: GuestDeferOverridesMap };

export const DB_NAME = 'changshi-xiaoben';

export const DEXIE_TABLE_NAMES = [
  'books',
  'questions',
  'revisions',
  'guestReviews',
  'preferences',
  'bookMeta',
  'pendingReviews',
] as const;

export class ChangshiDb extends Dexie {
  books!: EntityTable<BookSummary, 'id'>;
  questions!: EntityTable<Question, 'id'>;
  revisions!: EntityTable<QuestionRevision, 'id'>;
  guestReviews!: EntityTable<GuestReviewRecord, 'id'>;
  preferences!: EntityTable<PreferenceRecord, 'key'>;
  bookMeta!: EntityTable<BookCacheMeta, 'bookId'>;
  pendingReviews!: EntityTable<PendingReviewRecord, 'id'>;

  constructor(name = DB_NAME) {
    super(name);
    this.version(1).stores({
      books: 'id, sort, access, version',
      questions: 'id, bookId, type, version',
      revisions: 'id, questionId, kind, createdAt',
      guestReviews: 'id, questionId, reviewedAt',
      preferences: 'key',
    });
    this.version(2).stores({
      books: 'id, sort, access, version',
      questions: 'id, bookId, type, version',
      revisions: 'id, questionId, kind, createdAt',
      guestReviews: 'id, questionId, reviewedAt',
      preferences: 'key',
      bookMeta: 'bookId, version, unlocked, syncedAt',
      pendingReviews: 'id, questionId, reviewedAt',
    });
  }
}

export const db = new ChangshiDb();
