import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { QuestionRevision } from '@changshi/shared';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyRevisionPatch,
  loadRevisionsFile,
  parseRevisionFileArg,
  publishRevisions,
} from '../scripts/publish-revisions.js';
import {
  ROOT_DIR,
  loadCuratedDataset,
  parseCuratedDirArg,
  resolveRepoRelativePath,
  seedCuratedDataset,
  stripLeadingDoubleDash,
} from '../scripts/seed.js';
import * as schema from '../src/db/schema.js';

function buildAdminAndTestUrls(dbName: string): {
  adminUrl: string;
  testUrl: string;
} {
  const base =
    process.env.DATABASE_URL?.trim() || 'postgres://localhost:5432/postgres';
  const adminParsed = new URL(base);
  adminParsed.pathname = '/postgres';
  const testParsed = new URL(base);
  testParsed.pathname = `/${dbName}`;
  return {
    adminUrl: adminParsed.toString(),
    testUrl: testParsed.toString(),
  };
}

describe('content CLI argument parsing and path resolution', () => {
  const serverCwd = resolve(ROOT_DIR, 'server');

  it('strips leading double-dash separators forwarded by pnpm', () => {
    expect(stripLeadingDoubleDash(['--', '--dir', 'data/fixtures'])).toEqual([
      '--dir',
      'data/fixtures',
    ]);
    expect(stripLeadingDoubleDash(['--', '--', '--file', 'rev.json'])).toEqual([
      '--file',
      'rev.json',
    ]);
    expect(stripLeadingDoubleDash(['--dir', 'data/fixtures'])).toEqual([
      '--dir',
      'data/fixtures',
    ]);
  });

  it('resolves relative --dir paths against repo root even when cwd is server/', () => {
    const resolvedDir = parseCuratedDirArg(
      ['--', '--dir', 'data/fixtures'],
      ROOT_DIR,
      serverCwd,
    );
    expect(resolvedDir).toBe(resolve(ROOT_DIR, 'data/fixtures'));

    const equalsForm = parseCuratedDirArg(
      ['--dir=data/fixtures'],
      ROOT_DIR,
      serverCwd,
    );
    expect(equalsForm).toBe(resolve(ROOT_DIR, 'data/fixtures'));
  });

  it('resolves relative and absolute --file paths for publish-revisions', () => {
    const resolvedRelative = parseRevisionFileArg(
      ['--', '--file', 'data/fixtures/phase1-revisions.json'],
      ROOT_DIR,
      serverCwd,
    );
    expect(resolvedRelative).toBe(
      resolve(ROOT_DIR, 'data/fixtures/phase1-revisions.json'),
    );

    const absolutePath = '/tmp/pr02-custom-revisions.json';
    expect(
      parseRevisionFileArg(['--file', absolutePath], ROOT_DIR, serverCwd),
    ).toBe(absolutePath);

    expect(() => parseRevisionFileArg([], ROOT_DIR, serverCwd)).toThrow(
      /--file/,
    );
  });

  it('falls back to cwd when a relative path only exists under cwd', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'changshi-path-'));
    try {
      const localFile = join(tempDir, 'local-rev.json');
      writeFileSync(localFile, '[]', 'utf-8');
      expect(resolveRepoRelativePath('local-rev.json', ROOT_DIR, tempDir)).toBe(
        localFile,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('phase 1 fixture dataset loader and revision patch rules', () => {
  it('loads data/fixtures with 5 books, 110 questions, keywords, and >= 5 revisions', () => {
    const dataset = loadCuratedDataset(resolve(ROOT_DIR, 'data/fixtures'));

    expect(dataset.books).toHaveLength(5);
    expect(dataset.books.filter((b) => b.access === 'free')).toHaveLength(1);
    expect(dataset.books.filter((b) => b.access === 'paid')).toHaveLength(4);
    expect(dataset.questions).toHaveLength(110);
    expect(dataset.revisions.length).toBeGreaterThanOrEqual(5);

    const countByBook = new Map<string, number>();
    for (const q of dataset.questions) {
      countByBook.set(q.bookId, (countByBook.get(q.bookId) ?? 0) + 1);
    }
    expect(countByBook.get('01-trial')).toBe(45);
    expect(countByBook.get('02-law')).toBe(20);
    expect(countByBook.get('03-politics-economy')).toBe(15);
    expect(countByBook.get('04-history-culture')).toBe(15);
    expect(countByBook.get('05-geo-tech')).toBe(15);

    const freeQuestions = dataset.questions.filter(
      (q) => q.bookId === '01-trial',
    );
    const freeIds = new Set(freeQuestions.map((q) => q.id));
    const freeRevisions = dataset.revisions.filter((r) =>
      freeIds.has(r.questionId),
    );
    expect(freeRevisions.length).toBeGreaterThanOrEqual(2);

    for (const keyword of [
      '公司法',
      '刑法',
      '民法典',
      '宪法',
      '珠峰',
      '清明上河图',
    ]) {
      const matched = freeQuestions.some(
        (q) =>
          q.stem.includes(keyword) || (q.explanation ?? '').includes(keyword),
      );
      expect(matched, `expected free book to match keyword ${keyword}`).toBe(
        true,
      );
    }
  });

  it('loads revisions from array, object wrapper, or single revision file', () => {
    const fixturesRevPath = resolve(
      ROOT_DIR,
      'data/fixtures/phase1-revisions.json',
    );
    const list = loadRevisionsFile(fixturesRevPath);
    expect(list.length).toBeGreaterThanOrEqual(5);

    const tempDir = mkdtempSync(join(tmpdir(), 'changshi-rev-'));
    try {
      const singlePath = join(tempDir, 'single.json');
      writeFileSync(singlePath, JSON.stringify(list[0]), 'utf-8');
      expect(loadRevisionsFile(singlePath)).toHaveLength(1);

      const wrappedPath = join(tempDir, 'wrapped.json');
      writeFileSync(
        wrappedPath,
        JSON.stringify({ revisions: list.slice(0, 2) }),
        'utf-8',
      );
      expect(loadRevisionsFile(wrappedPath)).toHaveLength(2);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('validates structured revision patches against question type', () => {
    const baseRev: QuestionRevision = {
      id: 'rev-unit-1',
      questionId: 'q-1',
      kind: 'law',
      field: 'answer',
      before: 0,
      after: 2,
      reason: '现行法条更新',
      basis: '测试依据',
      basisUrl: null,
      createdAt: '2026-12-06T12:00:00Z',
    };

    expect(
      applyRevisionPatch(
        { id: 'q-1', bookId: '01-trial', type: 'single', options: ['A', 'B', 'C', 'D'] },
        baseRev,
      ),
    ).toEqual({ answer: 2 });

    expect(() =>
      applyRevisionPatch(
        { id: 'q-1', bookId: '01-trial', type: 'single', options: ['A', 'B', 'C', 'D'] },
        { ...baseRev, after: 4 },
      ),
    ).toThrow(/out of range/);

    expect(
      applyRevisionPatch(
        { id: 'q-2', bookId: '01-trial', type: 'judge', options: ['对', '错'] },
        { ...baseRev, before: true, after: false },
      ),
    ).toEqual({ answer: false });

    expect(() =>
      applyRevisionPatch(
        { id: 'q-2', bookId: '01-trial', type: 'judge', options: ['对', '错'] },
        { ...baseRev, after: 1 },
      ),
    ).toThrow(/boolean/);
  });

  it('rejects duplicate book.id or question.id in loadCuratedDataset', () => {
    const dataset = loadCuratedDataset(resolve(ROOT_DIR, 'data/fixtures'));
    const tempDir = mkdtempSync(join(tmpdir(), 'changshi-dup-seed-'));
    try {
      writeFileSync(
        join(tempDir, 'books.json'),
        JSON.stringify([dataset.books[0], dataset.books[0]]),
        'utf-8',
      );
      writeFileSync(
        join(tempDir, 'questions.json'),
        JSON.stringify(dataset.questions.slice(0, 1)),
        'utf-8',
      );
      expect(() => loadCuratedDataset(tempDir)).toThrow(/Duplicate book id/i);

      writeFileSync(
        join(tempDir, 'books.json'),
        JSON.stringify(dataset.books),
        'utf-8',
      );
      writeFileSync(
        join(tempDir, 'questions.json'),
        JSON.stringify([dataset.questions[0], dataset.questions[0]]),
        'utf-8',
      );
      expect(() => loadCuratedDataset(tempDir)).toThrow(
        /Duplicate question id/i,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('idempotent database seed and revision publishing', () => {
  const tempDbName = `changshi_test_content_${process.pid}_${randomBytes(3).toString('hex')}`;
  const { adminUrl, testUrl } = buildAdminAndTestUrls(tempDbName);
  let adminSql: ReturnType<typeof postgres>;
  let testSql: ReturnType<typeof postgres>;
  let testDb: ReturnType<typeof drizzle<typeof schema>>;

  beforeAll(async () => {
    adminSql = postgres(adminUrl, { max: 1 });
    await adminSql.unsafe(`CREATE DATABASE "${tempDbName}"`);
    testSql = postgres(testUrl, { max: 5 });
    testDb = drizzle(testSql, { schema });
    await migrate(testDb, {
      migrationsFolder: resolve(ROOT_DIR, 'server/drizzle'),
    });
  });

  afterAll(async () => {
    await testSql?.end({ timeout: 5 });
    if (adminSql) {
      await adminSql.unsafe(
        `DROP DATABASE IF EXISTS "${tempDbName}" WITH (FORCE)`,
      );
      await adminSql.end({ timeout: 5 });
    }
  });

  it('seeds fixtures idempotently without bumping book versions on repeated runs', async () => {
    const dataset = loadCuratedDataset(resolve(ROOT_DIR, 'data/fixtures'));

    const first = await seedCuratedDataset(dataset, testDb);
    expect(first.booksInserted).toBe(5);
    expect(first.questionsInserted).toBe(110);
    expect(first.revisionsInserted).toBe(dataset.revisions.length);
    expect(first.booksVersionBumped).toEqual([]);

    const second = await seedCuratedDataset(dataset, testDb);
    expect(second.booksInserted).toBe(0);
    expect(second.booksUpdated).toBe(0);
    expect(second.questionsInserted).toBe(0);
    expect(second.questionsUpdated).toBe(0);
    expect(second.questionsUnchanged).toBe(110);
    expect(second.revisionsInserted).toBe(0);
    expect(second.revisionsSkipped).toBe(dataset.revisions.length);
    expect(second.booksVersionBumped).toEqual([]);

    const books = await testDb.select().from(schema.book);
    expect(books).toHaveLength(5);
    for (const b of books) {
      expect(b.version).toBe(1);
    }
  });

  it('keeps recall questions with numeric string answers idempotent across repeated seeds', async () => {
    const dataset = loadCuratedDataset(resolve(ROOT_DIR, 'data/fixtures'));
    const isolatedBook = {
      ...dataset.books[0]!,
      id: '99-numeric-recall-test',
      sort: 99,
    };
    const numericRecallDataset = {
      books: [isolatedBook],
      questions: [
        {
          id: 'p1-numeric-recall-test-001',
          bookId: isolatedBook.id,
          type: 'recall' as const,
          stem: '《水浒传》梁山好汉共有多少位？',
          explanation: '标准答案：108。',
          sourceRef: '测试题',
          version: 1,
          revisions: [],
          answer: '108',
        },
      ],
      revisions: [],
    };

    const first = await seedCuratedDataset(numericRecallDataset, testDb);
    expect(first.questionsInserted).toBe(1);
    expect(first.booksVersionBumped).toEqual([]);

    const second = await seedCuratedDataset(numericRecallDataset, testDb);
    expect(second.questionsInserted).toBe(0);
    expect(second.questionsUpdated).toBe(0);
    expect(second.questionsUnchanged).toBe(1);
    expect(second.booksVersionBumped).toEqual([]);
  });

  it('publishes a revision once, updates target field and versions, and stays idempotent on replay', async () => {
    const targetQuestionId = 'p1-trial-004';
    const [beforeQuestion] = await testDb
      .select()
      .from(schema.question)
      .where(eq(schema.question.id, targetQuestionId));
    expect(beforeQuestion).toBeDefined();

    const originalAnswer = beforeQuestion!.answer as number;
    const patchedAnswer = (originalAnswer + 1) % 4;
    const rev: QuestionRevision = {
      id: 'rev-test-idempotent-patch-1',
      questionId: targetQuestionId,
      kind: 'correct',
      field: 'answer',
      before: originalAnswer,
      after: patchedAnswer,
      beforeText: '原选项',
      afterText: '修正选项',
      reason: '自动化幂等发布测试',
      basis: 'PR-02 测试依据',
      basisUrl: null,
      createdAt: '2026-12-06T13:00:00Z',
    };

    const firstPublish = await publishRevisions([rev], testDb);
    expect(firstPublish).toEqual({
      revisionsInserted: 1,
      revisionsSkipped: 0,
      questionsUpdated: 1,
      booksVersionBumped: ['01-trial'],
    });

    const [afterFirstQuestion] = await testDb
      .select()
      .from(schema.question)
      .where(eq(schema.question.id, targetQuestionId));
    const [afterFirstBook] = await testDb
      .select()
      .from(schema.book)
      .where(eq(schema.book.id, '01-trial'));

    expect(afterFirstQuestion?.answer).toBe(patchedAnswer);
    expect(afterFirstQuestion?.version).toBe(beforeQuestion!.version + 1);
    expect(afterFirstBook?.version).toBe(2);

    const secondPublish = await publishRevisions([rev], testDb);
    expect(secondPublish).toEqual({
      revisionsInserted: 0,
      revisionsSkipped: 1,
      questionsUpdated: 0,
      booksVersionBumped: [],
    });

    const [afterSecondQuestion] = await testDb
      .select()
      .from(schema.question)
      .where(eq(schema.question.id, targetQuestionId));
    const [afterSecondBook] = await testDb
      .select()
      .from(schema.book)
      .where(eq(schema.book.id, '01-trial'));

    expect(afterSecondQuestion?.answer).toBe(patchedAnswer);
    expect(afterSecondQuestion?.version).toBe(afterFirstQuestion?.version);
    expect(afterSecondBook?.version).toBe(2);

    const baseDataset = loadCuratedDataset(resolve(ROOT_DIR, 'data/fixtures'));
    const reseedAfterPublish = await seedCuratedDataset(baseDataset, testDb);
    expect(reseedAfterPublish.questionsUpdated).toBe(0);
    expect(reseedAfterPublish.questionsUnchanged).toBe(110);
    expect(reseedAfterPublish.booksVersionBumped).toEqual([]);

    const [afterReseedQuestion] = await testDb
      .select()
      .from(schema.question)
      .where(eq(schema.question.id, targetQuestionId));
    const [afterReseedBook] = await testDb
      .select()
      .from(schema.book)
      .where(eq(schema.book.id, '01-trial'));
    expect(afterReseedQuestion?.answer).toBe(patchedAnswer);
    expect(afterReseedQuestion?.version).toBe(afterFirstQuestion?.version);
    expect(afterReseedBook?.version).toBe(2);

    const accessChangedDataset = {
      ...baseDataset,
      books: baseDataset.books.map((b) =>
        b.id === '01-trial' ? { ...b, access: 'paid' as const } : b,
      ),
    };
    const metaChangeSeed = await seedCuratedDataset(
      accessChangedDataset,
      testDb,
    );
    expect(metaChangeSeed.booksUpdated).toBe(1);
    expect(metaChangeSeed.booksVersionBumped).toEqual(['01-trial']);

    const [afterMetaChangeBook] = await testDb
      .select()
      .from(schema.book)
      .where(eq(schema.book.id, '01-trial'));
    expect(afterMetaChangeBook?.access).toBe('paid');
    expect(afterMetaChangeBook?.version).toBe(3);

    const repeatMetaSeed = await seedCuratedDataset(
      accessChangedDataset,
      testDb,
    );
    expect(repeatMetaSeed.booksUpdated).toBe(0);
    expect(repeatMetaSeed.booksVersionBumped).toEqual([]);
  });
});
