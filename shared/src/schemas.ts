import { z } from 'zod';

export const BookAccessSchema = z.enum(['free', 'paid']);

export const BookSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  access: BookAccessSchema,
  sort: z.number().int().min(0),
  version: z.number().int().min(1),
  updatedAt: z.iso.datetime(),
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

export const QuestionRevisionSchema = z.object({
  id: z.string().min(1),
  questionId: z.string().min(1),
  kind: QuestionRevisionKindSchema,
  field: QuestionRevisionFieldSchema.nullable(),
  before: z.string(),
  after: z.string(),
  reason: z.string().min(1),
  basis: z.string().min(1),
  basisUrl: z.url().nullable(),
  createdAt: z.iso.datetime(),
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

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string().min(1),
  timestamp: z.iso.datetime(),
});

export type BookAccess = z.infer<typeof BookAccessSchema>;
export type Book = z.infer<typeof BookSchema>;
export type QuestionRevisionKind = z.infer<typeof QuestionRevisionKindSchema>;
export type QuestionRevisionField = z.infer<typeof QuestionRevisionFieldSchema>;
export type QuestionRevision = z.infer<typeof QuestionRevisionSchema>;
export type SingleQuestion = z.infer<typeof SingleQuestionSchema>;
export type JudgeQuestion = z.infer<typeof JudgeQuestionSchema>;
export type RecallQuestion = z.infer<typeof RecallQuestionSchema>;
export type MultiQuestion = z.infer<typeof MultiQuestionSchema>;
export type Question = z.infer<typeof QuestionSchema>;
export type ReviewRating = z.infer<typeof ReviewRatingSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
