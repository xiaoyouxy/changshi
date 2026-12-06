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
import { healthRoutes } from './routes/health.js';
import {
  booksStubRoutes,
  reviewsStubRoutes,
  unlockStubRoutes,
} from './routes/stubs.js';

export interface CreateAppDeps {
  readonly auth?: AuthRoutesDeps;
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

  return app
    .route('/api', healthRoutes)
    .route('/api/books', booksStubRoutes)
    .route('/api/auth', resolvedAuthRoutes)
    .route('/api/reviews', reviewsStubRoutes)
    .route('/api/unlock', unlockStubRoutes);
}

export const app = createApp();

export type AppType = typeof app;
