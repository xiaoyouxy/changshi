import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BookSchema,
  QuestionRevisionSchema,
  QuestionSchema,
} from '../src/index.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CURATED_DIR = resolve(ROOT_DIR, 'data/curated');

describe('curated dataset contract', () => {
  it('validates pipeline output shape against BookSchema, QuestionSchema, and QuestionRevisionSchema', () => {
    const sampleBook = {
      id: 'trial',
      name: '高频精选体验册',
      description: '国省考高频常识精编',
      access: 'free',
      sort: 0,
      version: 1,
      updatedAt: '2026-12-06T15:30:00Z',
    };
    expect(BookSchema.parse(sampleBook).access).toBe('free');

    const sampleRevision = {
      id: 'rev-trial-72-1',
      questionId: 'trial-72',
      kind: 'law',
      field: 'answer',
      before: '3年',
      after: '1年',
      reason: '2023年修订《公司法》调整发起人股份锁定期为1年',
      basis: '《中华人民共和国公司法》第160条',
      basisUrl: null,
      createdAt: '2026-12-06T15:30:00Z',
    };
    expect(QuestionRevisionSchema.parse(sampleRevision).kind).toBe('law');

    const sampleQuestion = {
      id: 'trial-72',
      bookId: 'trial',
      type: 'single',
      stem: '根据现行《公司法》，股份有限公司发起人持有的本公司股份自公司成立之日起几年内不得转让？',
      options: ['6个月', '1年', '2年', '3年'],
      answer: 1,
      explanation: '现行《公司法》规定发起人股份锁定期为1年，旧资料中的3年已废止。',
      sourceRef: '原题本第 72 题',
      version: 1,
      revisions: [sampleRevision],
    };
    expect(QuestionSchema.parse(sampleQuestion).type).toBe('single');
  });

  it('validates built data/curated files when present', () => {
    const booksPath = resolve(CURATED_DIR, 'books.json');
    const questionsPath = resolve(CURATED_DIR, 'questions.json');
    const revisionsPath = resolve(CURATED_DIR, 'revisions.json');
    if (!existsSync(booksPath) || !existsSync(questionsPath)) {
      return;
    }

    const books = JSON.parse(readFileSync(booksPath, 'utf-8')) as unknown[];
    const questions = JSON.parse(readFileSync(questionsPath, 'utf-8')) as unknown[];
    const revisions = existsSync(revisionsPath)
      ? (JSON.parse(readFileSync(revisionsPath, 'utf-8')) as unknown[])
      : [];

    for (const book of books) {
      BookSchema.parse(book);
    }
    for (const question of questions) {
      QuestionSchema.parse(question);
    }
    for (const revision of revisions) {
      QuestionRevisionSchema.parse(revision);
    }
    expect(books.length).toBeGreaterThan(0);
    expect(questions.length).toBeGreaterThan(0);
  });
});
