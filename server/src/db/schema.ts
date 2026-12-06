import type {
  BookAccess,
  Question,
  QuestionRevisionField,
  QuestionRevisionKind,
  ReviewRating,
  ScoringReason,
} from '@changshi/shared';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const book = pgTable(
  'book',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    access: text('access').$type<BookAccess>().notNull(),
    sort: integer('sort').notNull().default(0),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check('book_access_check', sql`${table.access} IN ('free', 'paid')`),
  ],
);

export const question = pgTable(
  'question',
  {
    id: text('id').primaryKey(),
    bookId: text('book_id')
      .notNull()
      .references(() => book.id, { onDelete: 'cascade' }),
    type: text('type').$type<Question['type']>().notNull(),
    stem: text('stem').notNull(),
    options: jsonb('options').$type<string[] | null>(),
    answer: jsonb('answer')
      .$type<number | boolean | string | number[]>()
      .notNull(),
    explanation: text('explanation'),
    sourceRef: text('source_ref'),
    version: integer('version').notNull().default(1),
  },
  (table) => [
    index('question_book_id_idx').on(table.bookId),
    check(
      'question_type_check',
      sql`${table.type} IN ('single', 'judge', 'recall', 'multi')`,
    ),
  ],
);

export const questionRevision = pgTable(
  'question_revision',
  {
    id: text('id').primaryKey(),
    questionId: text('question_id')
      .notNull()
      .references(() => question.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<QuestionRevisionKind>().notNull(),
    field: text('field').$type<QuestionRevisionField | null>(),
    before: jsonb('before').notNull(),
    after: jsonb('after').notNull(),
    reason: text('reason').notNull(),
    basis: text('basis').notNull(),
    basisUrl: text('basis_url'),
    reportCount: integer('report_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('question_revision_question_id_idx').on(table.questionId),
    check(
      'question_revision_kind_check',
      sql`${table.kind} IN ('correct', 'law', 'wording', 'dispute', 'verified')`,
    ),
    check(
      'question_revision_field_check',
      sql`${table.field} IS NULL OR ${table.field} IN ('stem', 'answer', 'explanation')`,
    ),
  ],
);

export const appUser = pgTable('app_user', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  nickname: text('nickname'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const emailCode = pgTable(
  'email_code',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    purpose: text('purpose').$type<'register' | 'reset'>().notNull(),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('email_code_email_purpose_idx').on(table.email, table.purpose),
    check(
      'email_code_purpose_check',
      sql`${table.purpose} IN ('register', 'reset')`,
    ),
  ],
);

export const deviceSession = pgTable(
  'device_session',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => appUser.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index('device_session_user_id_idx').on(table.userId)],
);

export const activationCode = pgTable('activation_code', {
  id: uuid('id').defaultRandom().primaryKey(),
  codeHash: text('code_hash').notNull().unique(),
  batch: text('batch').notNull(),
  redeemedBy: uuid('redeemed_by').references(() => appUser.id, {
    onDelete: 'set null',
  }),
  redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const entitlement = pgTable(
  'entitlement',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => appUser.id, { onDelete: 'cascade' }),
    sku: text('sku').notNull(),
    activationCodeId: uuid('activation_code_id').references(
      () => activationCode.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ name: 'entitlement_pk', columns: [table.userId, table.sku] }),
  ],
);

export const reviewLog = pgTable(
  'review_log',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => appUser.id, { onDelete: 'cascade' }),
    questionId: text('question_id')
      .notNull()
      .references(() => question.id, { onDelete: 'cascade' }),
    rating: smallint('rating').$type<ReviewRating>().notNull(),
    source: text('source').$type<'solo' | 'pk'>().notNull().default('solo'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('review_log_user_question_reviewed_idx').on(
      table.userId,
      table.questionId,
      table.reviewedAt,
    ),
    check('review_log_rating_check', sql`${table.rating} IN (1, 3)`),
    check('review_log_source_check', sql`${table.source} IN ('solo', 'pk')`),
  ],
);

export const cardState = pgTable(
  'card_state',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => appUser.id, { onDelete: 'cascade' }),
    questionId: text('question_id')
      .notNull()
      .references(() => question.id, { onDelete: 'cascade' }),
    fsrsState: jsonb('fsrs_state').$type<Record<string, unknown>>().notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'card_state_pk',
      columns: [table.userId, table.questionId],
    }),
    index('card_state_user_due_idx').on(table.userId, table.dueAt),
  ],
);

export const pointsLedger = pgTable(
  'points_ledger',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => appUser.id, { onDelete: 'cascade' }),
    amount: integer('amount').notNull(),
    reason: text('reason').$type<ScoringReason>().notNull(),
    refId: text('ref_id').notNull(),
    questionId: text('question_id').references(() => question.id, {
      onDelete: 'set null',
    }),
    dayKey: text('day_key').notNull(),
    weekKey: text('week_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('points_ledger_user_reason_ref_uidx').on(
      table.userId,
      table.reason,
      table.refId,
    ),
    uniqueIndex('points_ledger_user_question_day_uidx')
      .on(table.userId, table.questionId, table.dayKey)
      .where(sql`${table.questionId} IS NOT NULL`),
  ],
);
