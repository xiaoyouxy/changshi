import { PAID_TRIAL_LIMIT } from '@changshi/shared/queue';
import {
  ApiErrorSchema,
  BookQuestionsResponseSchema,
  BooksListResponseSchema,
  type BookSummary,
  getRevisionDisplayText,
  type Question,
  type QuestionRevision,
  type QuestionRevisionValue,
  type RevisionSample,
  RevisionSamplesResponseSchema,
} from '@changshi/shared/schemas';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { and, asc, desc, eq, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { book, question, questionRevision } from '../db/schema.js';
import { type Env, env } from '../env.js';
import {
  type AppEnv,
  createOptionalSessionMiddleware,
  type Database,
} from '../middleware/session.js';

const REVISION_SAMPLES_LIMIT = 3;

export interface BooksRoutesDeps {
  readonly db?: Database;
  readonly config?: Env;
  readonly now?: () => Date;
}

export interface RevisionsRoutesDeps {
  readonly db?: Database;
}

type BookRowWithCounts = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly access: 'free' | 'paid';
  readonly sort: number;
  readonly version: number;
  readonly updatedAt: Date;
  readonly questionCount: number;
  readonly revisedCount: number;
};

type QuestionRow = typeof question.$inferSelect;
type QuestionRevisionRow = typeof questionRevision.$inferSelect;

const listBooksRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Books'],
  responses: {
    200: {
      description: 'List all curated books with question counts and access status',
      content: {
        'application/json': {
          schema: BooksListResponseSchema,
        },
      },
    },
  },
});

const getBookQuestionsRoute = createRoute({
  method: 'get',
  path: '/{bookId}/questions',
  tags: ['Books'],
  request: {
    params: z.object({
      bookId: z.string().min(1),
    }),
    query: z.object({
      version: z.string().regex(/^[1-9]\d*$/).optional(),
    }),
  },
  responses: {
    200: {
      description: 'Book metadata and questions (capped at 10 for locked paid books)',
      content: {
        'application/json': {
          schema: BookQuestionsResponseSchema,
        },
      },
    },
    304: {
      description: 'Not Modified',
    },
    400: {
      description: 'Invalid request parameters',
      content: {
        'application/json': {
          schema: ApiErrorSchema,
        },
      },
    },
    404: {
      description: 'Book not found',
      content: {
        'application/json': {
          schema: ApiErrorSchema,
        },
      },
    },
  },
});

const getRevisionSamplesRoute = createRoute({
  method: 'get',
  path: '/samples',
  tags: ['Revisions'],
  responses: {
    200: {
      description: 'Representative revision samples and verification statistics',
      content: {
        'application/json': {
          schema: RevisionSamplesResponseSchema,
        },
      },
    },
  },
});

export function buildBookQuestionsEtag(
  bookId: string,
  version: number,
  scope: 'full' | 'trial',
): string {
  return `"book-${bookId}-v${version}-${scope}"`;
}

export function ifNoneMatchMatches(
  headerValue: string | undefined,
  etag: string,
): boolean {
  if (!headerValue) {
    return false;
  }
  const candidates = headerValue.split(',');
  for (const raw of candidates) {
    const token = raw.trim();
    if (token === '*') {
      return true;
    }
    const normalized = token.startsWith('W/') ? token.slice(2).trim() : token;
    if (normalized === etag) {
      return true;
    }
  }
  return false;
}

function toBookSummary(row: BookRowWithCounts, entitled: boolean): BookSummary {
  const isPaid = row.access === 'paid';
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    access: row.access,
    sort: row.sort,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
    questionCount: Number(row.questionCount),
    revisedCount: Number(row.revisedCount),
    trialLimit: isPaid ? PAID_TRIAL_LIMIT : null,
    unlocked: !isPaid || entitled,
  };
}

function toQuestionRevisionDto(
  row: QuestionRevisionRow,
  options: readonly string[] | null,
): QuestionRevision {
  const before = row.before as QuestionRevisionValue;
  const after = row.after as QuestionRevisionValue;
  const { beforeText, afterText } = getRevisionDisplayText(
    { before, after },
    options,
  );
  return {
    id: row.id,
    questionId: row.questionId,
    kind: row.kind,
    field: row.field,
    before,
    after,
    beforeText,
    afterText,
    reason: row.reason,
    basis: row.basis,
    basisUrl: row.basisUrl,
    createdAt: row.createdAt.toISOString(),
  };
}

function toQuestionDto(
  row: QuestionRow,
  revisions: QuestionRevision[],
): Question {
  const base = {
    id: row.id,
    bookId: row.bookId,
    stem: row.stem,
    explanation: row.explanation,
    sourceRef: row.sourceRef,
    version: row.version,
    revisions,
  };

  if (row.type === 'single') {
    return {
      ...base,
      type: 'single',
      options: row.options ?? [],
      answer: row.answer as number,
    };
  }
  if (row.type === 'judge') {
    return {
      ...base,
      type: 'judge',
      options: ['对', '错'],
      answer: Boolean(row.answer),
    };
  }
  if (row.type === 'recall') {
    return {
      ...base,
      type: 'recall',
      answer: String(row.answer),
    };
  }
  return {
    ...base,
    type: 'multi',
    options: row.options ?? [],
    answer: row.answer as number[],
  };
}

function createBooksWithCountsQuery(database: Database) {
  const questionCounts = database
    .select({
      bookId: question.bookId,
      questionCount: sql<number>`count(*)::int`.as('question_count'),
    })
    .from(question)
    .groupBy(question.bookId)
    .as('qc');

  const revisedCounts = database
    .select({
      bookId: question.bookId,
      revisedCount: sql<number>`count(distinct ${questionRevision.questionId})::int`.as(
        'revised_count',
      ),
    })
    .from(questionRevision)
    .innerJoin(question, eq(questionRevision.questionId, question.id))
    .where(ne(questionRevision.kind, 'verified'))
    .groupBy(question.bookId)
    .as('rc');

  return database
    .select({
      id: book.id,
      name: book.name,
      description: book.description,
      access: book.access,
      sort: book.sort,
      version: book.version,
      updatedAt: book.updatedAt,
      questionCount: sql<number>`coalesce(${questionCounts.questionCount}, 0)::int`,
      revisedCount: sql<number>`coalesce(${revisedCounts.revisedCount}, 0)::int`,
    })
    .from(book)
    .leftJoin(questionCounts, eq(questionCounts.bookId, book.id))
    .leftJoin(revisedCounts, eq(revisedCounts.bookId, book.id));
}

export function createBooksRoutes(deps: BooksRoutesDeps = {}) {
  const database = deps.db ?? db;
  const config = deps.config ?? env;
  const getNow = deps.now ?? (() => new Date());
  const sessionMiddleware = createOptionalSessionMiddleware({
    db: database,
    config,
    now: getNow,
  });

  const router = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          {
            error: 'VALIDATION_ERROR',
            message: '请求参数不合法',
            details: result.error.issues,
          },
          400,
        );
      }
      return undefined;
    },
  });

  router.use('*', sessionMiddleware);

  return router
    .openapi(listBooksRoute, async (c) => {
      const entitled = Boolean(c.get('sessionUser')?.entitled);
      const rows = await createBooksWithCountsQuery(database).orderBy(
        asc(book.sort),
        asc(book.id),
      );

      return c.json(
        {
          books: rows.map((row) => toBookSummary(row, entitled)),
        },
        200,
      );
    })
    .openapi(getBookQuestionsRoute, async (c) => {
      const { bookId } = c.req.valid('param');
      const { version: rawVersion } = c.req.valid('query');
      const queryVersion =
        rawVersion !== undefined ? Number(rawVersion) : undefined;
      const entitled = Boolean(c.get('sessionUser')?.entitled);

      const bookRows = await createBooksWithCountsQuery(database)
        .where(eq(book.id, bookId))
        .limit(1);

      const bookRow = bookRows[0];
      if (!bookRow) {
        return c.json(
          {
            error: 'BOOK_NOT_FOUND',
            message: '未找到指定题册',
          },
          404,
        );
      }

      const bookSummary = toBookSummary(bookRow, entitled);
      const isRestricted = bookRow.access === 'paid' && !bookSummary.unlocked;
      const scope = isRestricted ? 'trial' : 'full';
      const etag = buildBookQuestionsEtag(bookRow.id, bookRow.version, scope);

      c.header('ETag', etag);
      c.header('Cache-Control', 'private, no-cache');
      c.header('Vary', 'Cookie');

      const ifNoneMatch = c.req.header('if-none-match');
      const notModifiedByEtag =
        ifNoneMatch !== undefined &&
        ifNoneMatchMatches(ifNoneMatch, etag) &&
        (queryVersion === undefined || queryVersion === bookRow.version);
      const notModifiedByVersion =
        ifNoneMatch === undefined &&
        queryVersion !== undefined &&
        queryVersion === bookRow.version &&
        bookRow.access === 'free';

      if (notModifiedByEtag || notModifiedByVersion) {
        return c.body(null, 304);
      }

      const baseQuestionsQuery = database
        .select()
        .from(question)
        .where(eq(question.bookId, bookRow.id))
        .orderBy(asc(question.id));

      const questionRows = isRestricted
        ? await baseQuestionsQuery.limit(PAID_TRIAL_LIMIT)
        : await baseQuestionsQuery;

      const questionIds = questionRows.map((row) => row.id);
      const revisionsByQuestionId = new Map<string, QuestionRevisionRow[]>();

      if (questionIds.length > 0) {
        const revisionRows = await database
          .select()
          .from(questionRevision)
          .where(inArray(questionRevision.questionId, questionIds))
          .orderBy(asc(questionRevision.createdAt), asc(questionRevision.id));

        for (const rev of revisionRows) {
          const list = revisionsByQuestionId.get(rev.questionId);
          if (list) {
            list.push(rev);
          } else {
            revisionsByQuestionId.set(rev.questionId, [rev]);
          }
        }
      }

      const questions = questionRows.map((row) => {
        const revs = (revisionsByQuestionId.get(row.id) ?? []).map((rev) =>
          toQuestionRevisionDto(rev, row.options),
        );
        return toQuestionDto(row, revs);
      });

      const totalCount = bookSummary.questionCount;
      return c.json(
        {
          book: bookSummary,
          questions,
          truncated: isRestricted && totalCount > PAID_TRIAL_LIMIT,
          totalCount,
          trialLimit: isRestricted ? PAID_TRIAL_LIMIT : null,
        },
        200,
      );
    });
}

export function createRevisionsRoutes(deps: RevisionsRoutesDeps = {}) {
  const database = deps.db ?? db;
  const router = new OpenAPIHono<AppEnv>();

  return router.openapi(getRevisionSamplesRoute, async (c) => {
    const kindPriority = sql<number>`CASE
      WHEN ${questionRevision.kind} = 'law' THEN 0
      WHEN ${questionRevision.kind} = 'correct' THEN 1
      WHEN ${questionRevision.kind} = 'wording' THEN 2
      WHEN ${questionRevision.kind} = 'dispute' THEN 3
      ELSE 4
    END`;
    const accessPriority = sql<number>`CASE
      WHEN ${book.access} = 'free' THEN 0
      ELSE 1
    END`;

    const rankedQuestions = database
      .select({
        id: question.id,
        bookId: question.bookId,
        stem: question.stem,
        options: question.options,
        sourceRef: question.sourceRef,
        rn: sql<number>`row_number() over (partition by ${question.bookId} order by ${question.id} asc)::int`.as(
          'rn',
        ),
      })
      .from(question)
      .as('ranked_questions');

    const [countRows, sampleRows] = await Promise.all([
      database
        .select({
          totalCount: sql<number>`count(*)::int`,
          revisedCount: sql<number>`(
            select count(distinct ${questionRevision.questionId})::int
            from ${questionRevision}
            where ${questionRevision.kind} <> 'verified'
          )`,
        })
        .from(question),
      database
        .select({
          revision: questionRevision,
          questionId: rankedQuestions.id,
          bookId: book.id,
          bookName: book.name,
          stem: rankedQuestions.stem,
          options: rankedQuestions.options,
          sourceRef: rankedQuestions.sourceRef,
        })
        .from(questionRevision)
        .innerJoin(
          rankedQuestions,
          eq(questionRevision.questionId, rankedQuestions.id),
        )
        .innerJoin(book, eq(rankedQuestions.bookId, book.id))
        .where(
          and(
            ne(questionRevision.kind, 'verified'),
            or(
              eq(book.access, 'free'),
              lte(rankedQuestions.rn, PAID_TRIAL_LIMIT),
            ),
          ),
        )
        .orderBy(
          accessPriority,
          kindPriority,
          asc(book.sort),
          asc(rankedQuestions.id),
          desc(questionRevision.createdAt),
          asc(questionRevision.id),
        )
        .limit(REVISION_SAMPLES_LIMIT * 10),
    ]);

    const seenQuestionIds = new Set<string>();
    const samples: RevisionSample[] = [];
    for (const row of sampleRows) {
      if (seenQuestionIds.has(row.questionId)) {
        continue;
      }
      seenQuestionIds.add(row.questionId);
      samples.push({
        revision: toQuestionRevisionDto(row.revision, row.options),
        questionId: row.questionId,
        bookId: row.bookId,
        bookName: row.bookName,
        stem: row.stem,
        sourceRef: row.sourceRef,
      });
      if (samples.length >= REVISION_SAMPLES_LIMIT) {
        break;
      }
    }

    const totalCount = Number(countRows[0]?.totalCount ?? 0);
    const revisedCount = Number(countRows[0]?.revisedCount ?? 0);

    return c.json(
      {
        samples,
        verifiedCount: totalCount,
        revisedCount,
        totalCount,
      },
      200,
    );
  });
}

export const booksRoutes = createBooksRoutes();
export const revisionsRoutes = createRevisionsRoutes();
