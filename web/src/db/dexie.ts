import Dexie, { type EntityTable } from 'dexie';
import type { Book, Question, QuestionRevision, ReviewRating } from '@changshi/shared';

export interface GuestReviewRecord {
  id: string;
  questionId: string;
  rating: ReviewRating;
  source: 'solo' | 'pk';
  reviewedAt: string;
}

export type PreferenceRecord =
  | { key: 'dailyNewLimit'; value: number }
  | { key: 'fontSize'; value: 'normal' | 'large' }
  | { key: 'colorScheme'; value: 'system' | 'light' | 'dark' };

export const DB_NAME = 'changshi-xiaoben';

export const DEXIE_TABLE_NAMES = [
  'books',
  'questions',
  'revisions',
  'guestReviews',
  'preferences',
] as const;

export class ChangshiDb extends Dexie {
  books!: EntityTable<Book, 'id'>;
  questions!: EntityTable<Question, 'id'>;
  revisions!: EntityTable<QuestionRevision, 'id'>;
  guestReviews!: EntityTable<GuestReviewRecord, 'id'>;
  preferences!: EntityTable<PreferenceRecord, 'key'>;

  constructor(name = DB_NAME) {
    super(name);
    this.version(1).stores({
      books: 'id, sort, access, version',
      questions: 'id, bookId, type, version',
      revisions: 'id, questionId, kind, createdAt',
      guestReviews: 'id, questionId, reviewedAt',
      preferences: 'key',
    });
  }
}

export const db = new ChangshiDb();
