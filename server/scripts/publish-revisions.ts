import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type Question,
  type QuestionRevision,
  QuestionRevisionSchema,
} from '@changshi/shared';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { closeDbConnection, db } from '../src/db/index.js';
import { book, question, questionRevision } from '../src/db/schema.js';
import {
  ROOT_DIR,
  resolveRepoRelativePath,
  stripLeadingDoubleDash,
} from './seed.js';

export { ROOT_DIR, resolveRepoRelativePath, stripLeadingDoubleDash };

const RevisionsInputSchema = z.union([
  z.array(QuestionRevisionSchema),
  z
    .object({ revisions: z.array(QuestionRevisionSchema) })
    .transform((obj) => obj.revisions),
  QuestionRevisionSchema.transform((item) => [item]),
]);

export interface PublishRevisionsSummary {
  revisionsInserted: number;
  revisionsSkipped: number;
  questionsUpdated: number;
  booksVersionBumped: string[];
}

export interface PatchTargetQuestion {
  id: string;
  bookId: string;
  type: Question['type'];
  options: string[] | null;
}

export type QuestionFieldPatch = Partial<
  Pick<typeof question.$inferInsert, 'stem' | 'answer' | 'explanation'>
>;

type DatabaseInstance = typeof db;

export function parseRevisionFileArg(
  argv: readonly string[],
  rootDir: string = ROOT_DIR,
  cwd: string = process.cwd(),
): string {
  const args = stripLeadingDoubleDash(argv);
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--file') {
      const value = args[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('Missing value for --file');
      }
      return resolveRepoRelativePath(value, rootDir, cwd);
    }
    if (token?.startsWith('--file=')) {
      const value = token.slice('--file='.length);
      if (!value) {
        throw new Error('Missing value for --file');
      }
      return resolveRepoRelativePath(value, rootDir, cwd);
    }
  }
  throw new Error('Usage: pnpm db:publish-revisions --file <revisions.json>');
}

export function loadRevisionsFile(filePath: string): QuestionRevision[] {
  const raw: unknown = JSON.parse(readFileSync(filePath, 'utf-8'));
  return RevisionsInputSchema.parse(raw);
}

export function applyRevisionPatch(
  target: PatchTargetQuestion,
  revision: QuestionRevision,
): QuestionFieldPatch {
  if (revision.field === null) {
    return {};
  }

  if (revision.field === 'stem') {
    if (
      typeof revision.after !== 'string' ||
      revision.after.trim().length === 0
    ) {
      throw new Error(
        `Revision ${revision.id}: stem patch requires a non-empty string`,
      );
    }
    return { stem: revision.after };
  }

  if (revision.field === 'explanation') {
    if (
      typeof revision.after !== 'string' ||
      revision.after.trim().length === 0
    ) {
      throw new Error(
        `Revision ${revision.id}: explanation patch requires a non-empty string`,
      );
    }
    return { explanation: revision.after };
  }

  const after = revision.after;
  if (target.type === 'single') {
    const optionCount = target.options?.length ?? 0;
    if (
      typeof after !== 'number' ||
      !Number.isInteger(after) ||
      after < 0 ||
      after >= optionCount
    ) {
      throw new Error(
        `Revision ${revision.id}: single-choice answer patch ${String(after)} out of range 0..${optionCount - 1}`,
      );
    }
    return { answer: after };
  }

  if (target.type === 'judge') {
    if (typeof after !== 'boolean') {
      throw new Error(
        `Revision ${revision.id}: judge answer patch must be boolean`,
      );
    }
    return { answer: after };
  }

  if (target.type === 'recall') {
    if (typeof after !== 'string' || after.trim().length === 0) {
      throw new Error(
        `Revision ${revision.id}: recall answer patch must be a non-empty string`,
      );
    }
    return { answer: after };
  }

  const optionCount = target.options?.length ?? 0;
  if (
    !Array.isArray(after) ||
    after.length === 0 ||
    new Set(after).size !== after.length ||
    after.some(
      (idx) => !Number.isInteger(idx) || idx < 0 || idx >= optionCount,
    )
  ) {
    throw new Error(
      `Revision ${revision.id}: multi-choice answer patch must be unique in-range indices`,
    );
  }
  return { answer: after };
}

export async function publishRevisions(
  revisions: readonly QuestionRevision[],
  database: DatabaseInstance = db,
): Promise<PublishRevisionsSummary> {
  return database.transaction(async (tx) => {
    let revisionsInserted = 0;
    let revisionsSkipped = 0;
    const updatedQuestionIds = new Set<string>();
    const affectedBookIds = new Set<string>();

    for (const rev of revisions) {
      const [targetQuestion] = await tx
        .select({
          id: question.id,
          bookId: question.bookId,
          type: question.type,
          options: question.options,
        })
        .from(question)
        .where(eq(question.id, rev.questionId));

      if (!targetQuestion) {
        throw new Error(
          `Revision ${rev.id} references unknown questionId ${rev.questionId}`,
        );
      }

      const patch = applyRevisionPatch(targetQuestion, rev);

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

      if (inserted.length === 0) {
        revisionsSkipped += 1;
        continue;
      }

      revisionsInserted += 1;
      await tx
        .update(question)
        .set({
          ...patch,
          version: sql`${question.version} + 1`,
        })
        .where(eq(question.id, rev.questionId));

      updatedQuestionIds.add(rev.questionId);
      affectedBookIds.add(targetQuestion.bookId);
    }

    const booksVersionBumped: string[] = [];
    for (const bid of affectedBookIds) {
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
      revisionsInserted,
      revisionsSkipped,
      questionsUpdated: updatedQuestionIds.size,
      booksVersionBumped,
    };
  });
}

async function main(): Promise<void> {
  const filePath = parseRevisionFileArg(process.argv.slice(2));
  const revisions = loadRevisionsFile(filePath);
  const summary = await publishRevisions(revisions);
  console.log(JSON.stringify({ filePath, ...summary }, null, 2));
}

const entryArg = process.argv[1];
const isEntrypoint =
  entryArg !== undefined && resolve(entryArg) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main()
    .catch((err) => {
      console.error('[db:publish-revisions] failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeDbConnection();
    });
}
