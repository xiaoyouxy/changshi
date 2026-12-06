import { z } from 'zod';

const IsoDateTimeSchema = z.iso.datetime({ offset: true });

export const ApiErrorSchema = z.object({
  error: z.string().min(1),
  message: z.string().min(1),
  details: z.unknown().optional(),
});

export const BookAccessSchema = z.enum(['free', 'paid']);

export const BookSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  access: BookAccessSchema,
  sort: z.number().int().min(0),
  version: z.number().int().min(1),
  updatedAt: IsoDateTimeSchema,
});

export const QuestionRevisionKindSchema = z.enum([
  'correct',
  'law',
  'wording',
  'dispute',
  'verified',
]);

export const QuestionRevisionFieldSchema = z.enum([
  'stem',
  'answer',
  'explanation',
]);

export const QuestionRevisionValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.number().int()),
]);

export const QuestionRevisionSchema = z.object({
  id: z.string().min(1),
  questionId: z.string().min(1),
  kind: QuestionRevisionKindSchema,
  field: QuestionRevisionFieldSchema.nullable(),
  before: QuestionRevisionValueSchema,
  after: QuestionRevisionValueSchema,
  beforeText: z.string().optional(),
  afterText: z.string().optional(),
  reason: z.string().min(1),
  basis: z.string().min(1),
  basisUrl: z.url().nullable(),
  createdAt: IsoDateTimeSchema,
});

const QuestionBaseFields = {
  id: z.string().min(1),
  bookId: z.string().min(1),
  stem: z.string().min(1),
  explanation: z.string().nullable(),
  sourceRef: z.string().nullable(),
  version: z.number().int().min(1),
  revisions: z.array(QuestionRevisionSchema).default([]),
};

export const SingleQuestionSchema = z.object({
  ...QuestionBaseFields,
  type: z.literal('single'),
  options: z.array(z.string().min(1)).min(2),
  answer: z.number().int().min(0),
});

export const JudgeQuestionSchema = z.object({
  ...QuestionBaseFields,
  type: z.literal('judge'),
  options: z.tuple([z.literal('对'), z.literal('错')]),
  answer: z.boolean(),
});

export const RecallQuestionSchema = z.object({
  ...QuestionBaseFields,
  type: z.literal('recall'),
  answer: z.string().min(1),
});

export const MultiQuestionSchema = z.object({
  ...QuestionBaseFields,
  type: z.literal('multi'),
  options: z.array(z.string().min(1)).min(2),
  answer: z.array(z.number().int().min(0)).min(1),
});

export const QuestionSchema = z.discriminatedUnion('type', [
  SingleQuestionSchema,
  JudgeQuestionSchema,
  RecallQuestionSchema,
  MultiQuestionSchema,
]);

export const ReviewRatingSchema = z.union([z.literal(1), z.literal(3)]);
export const ReviewSourceSchema = z.enum(['solo', 'pk']);

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string().min(1),
  timestamp: IsoDateTimeSchema,
});

export const EmailCodePurposeSchema = z.enum(['register', 'reset']);

export const SendCodeRequestSchema = z.object({
  email: z.email(),
  purpose: EmailCodePurposeSchema,
});

export const SendCodeResponseSchema = z.object({
  ok: z.literal(true),
  cooldownSeconds: z.number().int().min(0),
  expiresInSeconds: z.number().int().min(1),
});

export const RegisterRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(8).max(128),
  code: z.string().regex(/^\d{6}$/),
});

export const LoginRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(128),
});

export const ResetPasswordRequestSchema = z.object({
  email: z.email(),
  code: z.string().regex(/^\d{6}$/),
  newPassword: z.string().min(8).max(128),
});

export const AuthUserSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  maskedEmail: z.string().min(1),
  entitled: z.boolean(),
  createdAt: IsoDateTimeSchema,
});

export const AuthMeResponseSchema = z.object({
  user: AuthUserSchema.nullable(),
});

export const AuthOkResponseSchema = z.object({
  ok: z.literal(true),
  user: AuthUserSchema.optional(),
});

export const BookSummarySchema = BookSchema.extend({
  questionCount: z.number().int().min(0),
  revisedCount: z.number().int().min(0),
  trialLimit: z.number().int().min(0).nullable(),
  unlocked: z.boolean(),
});

export const BooksListResponseSchema = z.object({
  books: z.array(BookSummarySchema),
});

export const BookQuestionsResponseSchema = z.object({
  book: BookSummarySchema,
  questions: z.array(QuestionSchema),
  truncated: z.boolean(),
  totalCount: z.number().int().min(0),
  trialLimit: z.number().int().min(0).nullable(),
});

export const RevisionSampleSchema = z.object({
  revision: QuestionRevisionSchema,
  questionId: z.string().min(1),
  bookId: z.string().min(1),
  bookName: z.string().min(1),
  stem: z.string().min(1),
  sourceRef: z.string().nullable(),
});

export const RevisionSamplesResponseSchema = z.object({
  samples: z.array(RevisionSampleSchema),
  verifiedCount: z.number().int().min(0),
  revisedCount: z.number().int().min(0),
  totalCount: z.number().int().min(0),
});

export const ReviewInputSchema = z.object({
  id: z.uuid(),
  questionId: z.string().min(1),
  rating: ReviewRatingSchema,
  reviewedAt: IsoDateTimeSchema,
  source: ReviewSourceSchema.default('solo'),
});

export const CardStateDtoSchema = z.object({
  questionId: z.string().min(1),
  bookId: z.string().min(1).optional(),
  fsrsState: z.record(z.string(), z.unknown()),
  dueAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  mastered: z.boolean(),
  reps: z.number().int().min(0),
  lapses: z.number().int().min(0),
});

export const ReviewSubmitResponseSchema = z.object({
  cardState: CardStateDtoSchema,
  duplicate: z.boolean(),
});

export const ImportGuestReviewsRequestSchema = z.object({
  reviews: z.array(ReviewInputSchema).max(500),
});

export const BookProgressSchema = z.object({
  bookId: z.string().min(1),
  totalCount: z.number().int().min(0),
  learnedCount: z.number().int().min(0),
  masteredCount: z.number().int().min(0),
  dueCount: z.number().int().min(0),
});

export const DailyCountSchema = z.object({
  dayKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  total: z.number().int().min(0),
  correct: z.number().int().min(0),
});

export const ProgressResponseSchema = z.object({
  cardStates: z.array(CardStateDtoSchema),
  bookProgress: z.array(BookProgressSchema),
  dueCount: z.number().int().min(0),
  masteredCount: z.number().int().min(0),
  streakDays: z.number().int().min(0),
  accuracy: z.number().min(0).max(1),
  totalReviews: z.number().int().min(0),
  dailyCounts: z.array(DailyCountSchema),
});

export const ImportGuestReviewsResponseSchema = z.object({
  importedCount: z.number().int().min(0),
  skippedCount: z.number().int().min(0),
  progress: ProgressResponseSchema,
});

export const DeferProgressResponseSchema = z.object({
  deferredCount: z.number().int().min(0),
  remainingDueCount: z.number().int().min(0),
  totalDueBefore: z.number().int().min(0),
  applied: z.boolean(),
});

export const UnlockConfigResponseSchema = z.object({
  priceCny: z.number().int().min(1),
  storeName: z.string().min(1),
  storeKeyword: z.string().min(1),
  entitled: z.boolean(),
});

export const RedeemCodeRequestSchema = z.object({
  code: z.string().min(1).max(64),
});

export const RedeemCodeResponseSchema = z.object({
  ok: z.literal(true),
  sku: z.string().min(1),
  entitled: z.literal(true),
  alreadyRedeemed: z.boolean(),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;
export type BookAccess = z.infer<typeof BookAccessSchema>;
export type Book = z.infer<typeof BookSchema>;
export type QuestionRevisionKind = z.infer<typeof QuestionRevisionKindSchema>;
export type QuestionRevisionField = z.infer<typeof QuestionRevisionFieldSchema>;
export type QuestionRevisionValue = z.infer<typeof QuestionRevisionValueSchema>;
export type QuestionRevision = z.infer<typeof QuestionRevisionSchema>;
export type SingleQuestion = z.infer<typeof SingleQuestionSchema>;
export type JudgeQuestion = z.infer<typeof JudgeQuestionSchema>;
export type RecallQuestion = z.infer<typeof RecallQuestionSchema>;
export type MultiQuestion = z.infer<typeof MultiQuestionSchema>;
export type Question = z.infer<typeof QuestionSchema>;
export type ReviewRating = z.infer<typeof ReviewRatingSchema>;
export type ReviewSource = z.infer<typeof ReviewSourceSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type EmailCodePurpose = z.infer<typeof EmailCodePurposeSchema>;
export type SendCodeRequest = z.infer<typeof SendCodeRequestSchema>;
export type SendCodeResponse = z.infer<typeof SendCodeResponseSchema>;
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;
export type LoginRequest = z.infer<typeof LoginRequestSchema>;
export type ResetPasswordRequest = z.infer<typeof ResetPasswordRequestSchema>;
export type AuthUser = z.infer<typeof AuthUserSchema>;
export type AuthMeResponse = z.infer<typeof AuthMeResponseSchema>;
export type AuthOkResponse = z.infer<typeof AuthOkResponseSchema>;
export type BookSummary = z.infer<typeof BookSummarySchema>;
export type BooksListResponse = z.infer<typeof BooksListResponseSchema>;
export type BookQuestionsResponse = z.infer<typeof BookQuestionsResponseSchema>;
export type RevisionSample = z.infer<typeof RevisionSampleSchema>;
export type RevisionSamplesResponse = z.infer<
  typeof RevisionSamplesResponseSchema
>;
export type ReviewInput = z.infer<typeof ReviewInputSchema>;
export type CardStateDto = z.infer<typeof CardStateDtoSchema>;
export type ReviewSubmitResponse = z.infer<typeof ReviewSubmitResponseSchema>;
export type ImportGuestReviewsRequest = z.infer<
  typeof ImportGuestReviewsRequestSchema
>;
export type BookProgress = z.infer<typeof BookProgressSchema>;
export type DailyCount = z.infer<typeof DailyCountSchema>;
export type ProgressResponse = z.infer<typeof ProgressResponseSchema>;
export type ImportGuestReviewsResponse = z.infer<
  typeof ImportGuestReviewsResponseSchema
>;
export type DeferProgressResponse = z.infer<typeof DeferProgressResponseSchema>;
export type UnlockConfigResponse = z.infer<typeof UnlockConfigResponseSchema>;
export type RedeemCodeRequest = z.infer<typeof RedeemCodeRequestSchema>;
export type RedeemCodeResponse = z.infer<typeof RedeemCodeResponseSchema>;

export function formatRevisionValue(
  value: QuestionRevisionValue,
  options?: readonly string[] | null,
): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? '对' : '错';
  }
  if (typeof value === 'number') {
    const option = options?.[value];
    return option !== undefined ? option : String(value);
  }
  return value
    .map((index) => options?.[index] ?? String(index))
    .join('、');
}

export function getRevisionDisplayText(
  revision: Pick<
    QuestionRevision,
    'before' | 'after' | 'beforeText' | 'afterText'
  >,
  options?: readonly string[] | null,
): { readonly beforeText: string; readonly afterText: string } {
  return {
    beforeText:
      revision.beforeText ?? formatRevisionValue(revision.before, options),
    afterText:
      revision.afterText ?? formatRevisionValue(revision.after, options),
  };
}
