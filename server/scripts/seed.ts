import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type Book,
  BookSchema,
  type Question,
  type QuestionRevision,
  QuestionRevisionSchema,
  QuestionSchema,
} from '@changshi/shared';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { closeDbConnection, db } from '../src/db/index.js';
import { book, question, questionRevision } from '../src/db/schema.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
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

function readJsonFile(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

export function loadCuratedDataset(curatedDir: string = DEFAULT_CURATED_DIR): CuratedDataset {
  const booksPath = resolve(curatedDir, 'books.json');
  const questionsPath = resolve(curatedDir, 'questions.json');
  const revisionsPath = resolve(curatedDir, 'revisions.json');

  if (!existsSync(booksPath) || !existsSync(questionsPath)) {
    throw new Error(`Curated dataset files missing in ${curatedDir}`);
  }

  const books = BooksFileSchema.parse(readJsonFile(booksPath));
  const questions = QuestionsFileSchema.parse(readJsonFile(questionsPath));
  const revisions = existsSync(revisionsPath)
    ? RevisionsFileSchema.parse(readJsonFile(revisionsPath))
    : [];

  const bookIds = new Set(books.map((b) => b.id));
  for (const q of questions) {
    if (!bookIds.has(q.bookId)) {
      throw new Error(`Question ${q.id} references unknown bookId ${q.bookId}`);
    }
  }

  const questionIds = new Set(questions.map((q) => q.id));
  for (const rev of revisions) {
    if (!questionIds.has(rev.questionId)) {
      throw new Error(`Revision ${rev.id} references unknown questionId ${rev.questionId}`);
    }
  }

  return { books, questions, revisions };
}

function getQuestionOptions(q: Question): string[] | null {
  return q.type === 'recall' ? null : [...q.options];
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
    JSON.stringify(existing.answer) === JSON.stringify(incoming.answer)
  );
}

export async function seedCuratedDataset(dataset: CuratedDataset): Promise<SeedSummary> {
  return db.transaction(async (tx) => {
    const existingBooks = await tx.select().from(book);
    const existingBookById = new Map(existingBooks.map((b) => [b.id, b]));
    const preExistingBookIds = new Set(existingBookById.keys());

    let booksInserted = 0;
    let booksUpdated = 0;

    for (const item of dataset.books) {
      const prev = existingBookById.get(item.id);
      if (!prev) {
        await tx.insert(book).values({
          id: item.id,
          name: item.name,
          description: item.description,
          access: item.access,
          sort: item.sort,
          version: item.version,
          updatedAt: new Date(item.updatedAt),
        });
        booksInserted += 1;
      } else {
        const metaChanged =
          prev.name !== item.name ||
          prev.description !== item.description ||
          prev.access !== item.access ||
          prev.sort !== item.sort;
        if (metaChanged) {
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
          booksUpdated += 1;
        }
      }
    }

    const existingQuestions = await tx.select().from(question);
    const existingQuestionById = new Map(existingQuestions.map((q) => [q.id, q]));
    const changedBookIds = new Set<string>();

    let questionsInserted = 0;
    let questionsUpdated = 0;
    let questionsUnchanged = 0;

    for (const item of dataset.questions) {
      const options = getQuestionOptions(item);
      const prev = existingQuestionById.get(item.id);

      if (!prev) {
        await tx.insert(question).values({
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
        questionsInserted += 1;
        if (preExistingBookIds.has(item.bookId)) {
          changedBookIds.add(item.bookId);
        }
      } else if (!questionContentEquals(prev, item)) {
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
            version: prev.version + 1,
          })
          .where(eq(question.id, item.id));
        questionsUpdated += 1;
        if (preExistingBookIds.has(item.bookId)) {
          changedBookIds.add(item.bookId);
        }
        if (prev.bookId !== item.bookId && preExistingBookIds.has(prev.bookId)) {
          changedBookIds.add(prev.bookId);
        }
      } else {
        questionsUnchanged += 1;
      }
    }

    const questionBookMap = new Map(dataset.questions.map((q) => [q.id, q.bookId]));
    let revisionsInserted = 0;
    let revisionsSkipped = 0;

    for (const rev of dataset.revisions) {
      const inserted = await tx
        .insert(questionRevision)
        .values({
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
        })
        .onConflictDoNothing({ target: questionRevision.id })
        .returning({ id: questionRevision.id });

      if (inserted.length > 0) {
        revisionsInserted += 1;
        const bid = questionBookMap.get(rev.questionId);
        if (bid && preExistingBookIds.has(bid)) {
          changedBookIds.add(bid);
        }
      } else {
        revisionsSkipped += 1;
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
      booksInserted,
      booksUpdated,
      booksVersionBumped,
      questionsInserted,
      questionsUpdated,
      questionsUnchanged,
      revisionsInserted,
      revisionsSkipped,
    };
  });
}

function parseCuratedDirArg(argv: string[]): string {
  const idx = argv.indexOf('--dir');
  const dirArg = idx !== -1 ? argv[idx + 1] : undefined;
  if (dirArg) {
    return resolve(dirArg);
  }
  return DEFAULT_CURATED_DIR;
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
