import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type Book,
  BookSchema,
  type Question,
  type QuestionRevision,
  QuestionRevisionSchema,
  QuestionSchema,
} from '@changshi/shared';
import { eq, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { closeDbConnection, db } from '../src/db/index.js';
import { book, question, questionRevision } from '../src/db/schema.js';

export function resolveRepoRoot(fromMetaUrl: string): string {
  const startDir = dirname(fileURLToPath(fromMetaUrl));
  const twoUp = resolve(startDir, '../..');
  if (existsSync(resolve(twoUp, 'pnpm-workspace.yaml'))) {
    return twoUp;
  }
  const threeUp = resolve(startDir, '../../..');
  if (existsSync(resolve(threeUp, 'pnpm-workspace.yaml'))) {
    return threeUp;
  }
  return twoUp;
}

export const ROOT_DIR = resolveRepoRoot(import.meta.url);
const DEFAULT_CURATED_DIR = resolve(ROOT_DIR, 'data/curated');

const BooksFileSchema = z.array(BookSchema);
const QuestionsFileSchema = z.array(QuestionSchema);
const RevisionsFileSchema = z.array(QuestionRevisionSchema);

export interface CuratedDataset {
  books: Book[];
  questions: Question[];
  revisions: QuestionRevision[];
}

export interface SeedSummary {
  booksInserted: number;
  booksUpdated: number;
  booksVersionBumped: string[];
  questionsInserted: number;
  questionsUpdated: number;
  questionsUnchanged: number;
  revisionsInserted: number;
  revisionsSkipped: number;
}

type DatabaseInstance = typeof db;

export function stripLeadingDoubleDash(argv: readonly string[]): string[] {
  let start = 0;
  while (start < argv.length && argv[start] === '--') {
    start += 1;
  }
  return argv.slice(start);
}

export function resolveRepoRelativePath(
  inputPath: string,
  rootDir: string = ROOT_DIR,
  cwd: string = process.cwd(),
): string {
  if (isAbsolute(inputPath)) {
    return inputPath;
  }
  const fromRoot = resolve(rootDir, inputPath);
  if (existsSync(fromRoot)) {
    return fromRoot;
  }
  const fromCwd = resolve(cwd, inputPath);
  if (existsSync(fromCwd)) {
    return fromCwd;
  }
  return fromRoot;
}

export function parseCuratedDirArg(
  argv: readonly string[],
  rootDir: string = ROOT_DIR,
  cwd: string = process.cwd(),
): string {
  const args = stripLeadingDoubleDash(argv);
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--dir') {
      const value = args[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('Missing value for --dir');
      }
      return resolveRepoRelativePath(value, rootDir, cwd);
    }
    if (token?.startsWith('--dir=')) {
      const value = token.slice('--dir='.length);
      if (!value) {
        throw new Error('Missing value for --dir');
      }
      return resolveRepoRelativePath(value, rootDir, cwd);
    }
  }
  return resolve(rootDir, 'data/curated');
}

function readJsonFile(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

function findDatasetFile(
  curatedDir: string,
  candidates: readonly string[],
): string | undefined {
  for (const filename of candidates) {
    const fullPath = resolve(curatedDir, filename);
    if (existsSync(fullPath)) {
      return fullPath;
    }
  }
  return undefined;
}

export function loadCuratedDataset(
  curatedDir: string = DEFAULT_CURATED_DIR,
): CuratedDataset {
  const booksPath = findDatasetFile(curatedDir, [
    'books.json',
    'phase1-books.json',
  ]);
  const questionsPath = findDatasetFile(curatedDir, [
    'questions.json',
    'phase1-questions.json',
  ]);
  const revisionsPath = findDatasetFile(curatedDir, [
    'revisions.json',
    'phase1-revisions.json',
  ]);

  if (!booksPath || !questionsPath) {
    throw new Error(`Curated dataset files missing in ${curatedDir}`);
  }

  const books = BooksFileSchema.parse(readJsonFile(booksPath));
  const questions = QuestionsFileSchema.parse(readJsonFile(questionsPath));
  const topLevelRevisions = revisionsPath
    ? RevisionsFileSchema.parse(readJsonFile(revisionsPath))
    : [];

  const bookIds = new Set<string>();
  for (const b of books) {
    if (bookIds.has(b.id)) {
      throw new Error(`Duplicate book id "${b.id}" in ${booksPath}`);
    }
    bookIds.add(b.id);
  }

  const questionIds = new Set<string>();
  for (const q of questions) {
    if (questionIds.has(q.id)) {
      throw new Error(`Duplicate question id "${q.id}" in ${questionsPath}`);
    }
    if (!bookIds.has(q.bookId)) {
      throw new Error(`Question ${q.id} references unknown bookId ${q.bookId}`);
    }
    questionIds.add(q.id);
  }
  const revisionById = new Map<string, QuestionRevision>();

  const registerRevision = (rev: QuestionRevision): void => {
    if (!questionIds.has(rev.questionId)) {
      throw new Error(
        `Revision ${rev.id} references unknown questionId ${rev.questionId}`,
      );
    }
    const existing = revisionById.get(rev.id);
    if (existing && existing.questionId !== rev.questionId) {
      throw new Error(
        `Revision ${rev.id} has conflicting questionId (${existing.questionId} vs ${rev.questionId})`,
      );
    }
    if (!existing) {
      revisionById.set(rev.id, rev);
    }
  };

  for (const rev of topLevelRevisions) {
    registerRevision(rev);
  }
  for (const q of questions) {
    for (const rev of q.revisions) {
      registerRevision(rev);
    }
  }

  return {
    books,
    questions,
    revisions: Array.from(revisionById.values()),
  };
}

function getQuestionOptions(q: Question): string[] | null {
  return q.type === 'recall' ? null : [...q.options];
}

function normalizeStoredAnswer(
  type: Question['type'],
  answer: unknown,
): unknown {
  if (type === 'recall') {
    return String(answer);
  }
  if (type === 'judge') {
    return Boolean(answer);
  }
  return answer;
}

function questionContentEquals(
  existing: typeof question.$inferSelect,
  incoming: Question,
): boolean {
  const incomingOptions = getQuestionOptions(incoming);
  return (
    existing.bookId === incoming.bookId &&
    existing.type === incoming.type &&
    existing.stem === incoming.stem &&
    existing.explanation === incoming.explanation &&
    existing.sourceRef === incoming.sourceRef &&
    JSON.stringify(existing.options) === JSON.stringify(incomingOptions) &&
    JSON.stringify(normalizeStoredAnswer(existing.type, existing.answer)) ===
      JSON.stringify(incoming.answer)
  );
}

export async function seedCuratedDataset(
  dataset: CuratedDataset,
  database: DatabaseInstance = db,
): Promise<SeedSummary> {
  return database.transaction(async (tx) => {
    const existingBooks = await tx.select().from(book);
    const existingBookById = new Map(existingBooks.map((b) => [b.id, b]));
    const preExistingBookIds = new Set(existingBookById.keys());

    const booksToInsert: Array<typeof book.$inferInsert> = [];
    const booksToUpdate: Book[] = [];
    const changedBookIds = new Set<string>();

    for (const item of dataset.books) {
      const prev = existingBookById.get(item.id);
      if (!prev) {
        booksToInsert.push({
          id: item.id,
          name: item.name,
          description: item.description,
          access: item.access,
          sort: item.sort,
          version: item.version,
          updatedAt: new Date(item.updatedAt),
        });
      } else {
        const metaChanged =
          prev.name !== item.name ||
          prev.description !== item.description ||
          prev.access !== item.access ||
          prev.sort !== item.sort;
        if (metaChanged) {
          booksToUpdate.push(item);
          changedBookIds.add(item.id);
        }
      }
    }

    if (booksToInsert.length > 0) {
      await tx
        .insert(book)
        .values(booksToInsert)
        .onConflictDoUpdate({
          target: book.id,
          set: {
            name: sql`excluded.name`,
            description: sql`excluded.description`,
            access: sql`excluded.access`,
            sort: sql`excluded.sort`,
          },
        });
    }

    for (const item of booksToUpdate) {
      await tx
        .update(book)
        .set({
          name: item.name,
          description: item.description,
          access: item.access,
          sort: item.sort,
          updatedAt: new Date(),
        })
        .where(eq(book.id, item.id));
    }

    const [existingQuestions, existingPatchedRows] = await Promise.all([
      tx.select().from(question),
      tx
        .selectDistinct({ questionId: questionRevision.questionId })
        .from(questionRevision)
        .where(isNotNull(questionRevision.field)),
    ]);
    const existingQuestionById = new Map(
      existingQuestions.map((q) => [q.id, q]),
    );
    const patchedQuestionIds = new Set(
      existingPatchedRows.map((row) => row.questionId),
    );

    const questionsToInsert: Array<typeof question.$inferInsert> = [];
    const questionsToUpdate: Array<{
      item: Question;
      options: string[] | null;
      prev: typeof question.$inferSelect;
    }> = [];
    let questionsUnchanged = 0;

    for (const item of dataset.questions) {
      const options = getQuestionOptions(item);
      const prev = existingQuestionById.get(item.id);

      if (!prev) {
        questionsToInsert.push({
          id: item.id,
          bookId: item.bookId,
          type: item.type,
          stem: item.stem,
          options,
          answer: item.answer,
          explanation: item.explanation,
          sourceRef: item.sourceRef,
          version: item.version,
        });
        if (preExistingBookIds.has(item.bookId)) {
          changedBookIds.add(item.bookId);
        }
      } else if (!questionContentEquals(prev, item)) {
        const isProtectedByRevision =
          prev.version > item.version ||
          (item.version <= prev.version && patchedQuestionIds.has(item.id));
        if (isProtectedByRevision) {
          questionsUnchanged += 1;
        } else {
          questionsToUpdate.push({ item, options, prev });
          if (preExistingBookIds.has(item.bookId)) {
            changedBookIds.add(item.bookId);
          }
          if (
            prev.bookId !== item.bookId &&
            preExistingBookIds.has(prev.bookId)
          ) {
            changedBookIds.add(prev.bookId);
          }
        }
      } else {
        questionsUnchanged += 1;
      }
    }

    let questionsInserted = 0;
    if (questionsToInsert.length > 0) {
      const insertedQuestions = await tx
        .insert(question)
        .values(questionsToInsert)
        .onConflictDoNothing({ target: question.id })
        .returning({ id: question.id });
      questionsInserted = insertedQuestions.length;
    }

    for (const { item, options, prev } of questionsToUpdate) {
      await tx
        .update(question)
        .set({
          bookId: item.bookId,
          type: item.type,
          stem: item.stem,
          options,
          answer: item.answer,
          explanation: item.explanation,
          sourceRef: item.sourceRef,
          version: Math.max(prev.version + 1, item.version),
        })
        .where(eq(question.id, item.id));
    }

    const questionBookMap = new Map(
      dataset.questions.map((q) => [q.id, q.bookId]),
    );
    let revisionsInserted = 0;
    let revisionsSkipped = 0;

    if (dataset.revisions.length > 0) {
      const insertedRows = await tx
        .insert(questionRevision)
        .values(
          dataset.revisions.map((rev) => ({
            id: rev.id,
            questionId: rev.questionId,
            kind: rev.kind,
            field: rev.field,
            before: rev.before,
            after: rev.after,
            reason: rev.reason,
            basis: rev.basis,
            basisUrl: rev.basisUrl,
            createdAt: new Date(rev.createdAt),
          })),
        )
        .onConflictDoNothing({ target: questionRevision.id })
        .returning({
          id: questionRevision.id,
          questionId: questionRevision.questionId,
        });

      revisionsInserted = insertedRows.length;
      revisionsSkipped = dataset.revisions.length - insertedRows.length;

      for (const row of insertedRows) {
        const bid = questionBookMap.get(row.questionId);
        if (bid && preExistingBookIds.has(bid)) {
          changedBookIds.add(bid);
        }
      }
    }

    const booksVersionBumped: string[] = [];
    for (const bid of changedBookIds) {
      await tx
        .update(book)
        .set({
          version: sql`${book.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(book.id, bid));
      booksVersionBumped.push(bid);
    }

    return {
      booksInserted: booksToInsert.length,
      booksUpdated: booksToUpdate.length,
      booksVersionBumped,
      questionsInserted,
      questionsUpdated: questionsToUpdate.length,
      questionsUnchanged,
      revisionsInserted,
      revisionsSkipped,
    };
  });
}

async function main(): Promise<void> {
  const curatedDir = parseCuratedDirArg(process.argv.slice(2));
  const dataset = loadCuratedDataset(curatedDir);
  const summary = await seedCuratedDataset(dataset);
  console.log(JSON.stringify({ curatedDir, ...summary }, null, 2));
}

const entryArg = process.argv[1];
const isEntrypoint =
  entryArg !== undefined && resolve(entryArg) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main()
    .catch((err) => {
      console.error('[db:seed] failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeDbConnection();
    });
}
