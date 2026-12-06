/// <reference types="node" />
import { OpenAPIHono } from '@hono/zod-openapi';
import {
  type AppEnv,
} from './middleware/session.js';
import {
  type AuthRoutesDeps,
  authRoutes,
  createAuthRoutes,
} from './routes/auth.js';
import {
  type BooksRoutesDeps,
  booksRoutes,
  createBooksRoutes,
  createRevisionsRoutes,
  type RevisionsRoutesDeps,
  revisionsRoutes,
} from './routes/books.js';
import { healthRoutes } from './routes/health.js';
import {
  createProgressRoutes,
  createReviewsRoutes,
  type ProgressRoutesDeps,
  progressRoutes,
  type ReviewsRoutesDeps,
  reviewsRoutes,
} from './routes/reviews.js';
import {
  createUnlockRoutes,
  type UnlockRoutesDeps,
  unlockRoutes,
} from './routes/unlock.js';

export interface CreateAppDeps {
  readonly auth?: AuthRoutesDeps;
  readonly books?: BooksRoutesDeps;
  readonly revisions?: RevisionsRoutesDeps;
  readonly reviews?: ReviewsRoutesDeps;
  readonly progress?: ProgressRoutesDeps;
  readonly unlock?: UnlockRoutesDeps;
}

export function createApp(deps: CreateAppDeps = {}) {
  const app = new OpenAPIHono<AppEnv>({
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

  app.doc31('/api/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'Changshi Xiaoben API',
      version: '0.1.0',
    },
  });

  const resolvedAuthRoutes = deps.auth
    ? createAuthRoutes(deps.auth)
    : authRoutes;
  const resolvedBooksRoutes = deps.books
    ? createBooksRoutes(deps.books)
    : booksRoutes;
  const resolvedRevisionsRoutes = deps.revisions
    ? createRevisionsRoutes(deps.revisions)
    : revisionsRoutes;
  const resolvedReviewsRoutes = deps.reviews
    ? createReviewsRoutes(deps.reviews)
    : reviewsRoutes;
  const resolvedProgressRoutes = deps.progress
    ? createProgressRoutes(deps.progress)
    : progressRoutes;
  const resolvedUnlockRoutes = deps.unlock
    ? createUnlockRoutes(deps.unlock)
    : unlockRoutes;

  return app
    .route('/api', healthRoutes)
    .route('/api/books', resolvedBooksRoutes)
    .route('/api/revisions', resolvedRevisionsRoutes)
    .route('/api/auth', resolvedAuthRoutes)
    .route('/api/reviews', resolvedReviewsRoutes)
    .route('/api/progress', resolvedProgressRoutes)
    .route('/api/unlock', resolvedUnlockRoutes);
}

export const app = createApp();

export type AppType = typeof app;
