import { OpenAPIHono } from '@hono/zod-openapi';
import { healthRoutes } from './routes/health.js';
import {
  authStubRoutes,
  booksStubRoutes,
  reviewsStubRoutes,
  unlockStubRoutes,
} from './routes/stubs.js';

export function createApp() {
  const app = new OpenAPIHono();

  app.doc31('/api/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'Changshi Xiaoben API',
      version: '0.1.0',
    },
  });

  return app
    .route('/api', healthRoutes)
    .route('/api/books', booksStubRoutes)
    .route('/api/auth', authStubRoutes)
    .route('/api/reviews', reviewsStubRoutes)
    .route('/api/unlock', unlockStubRoutes);
}

export const app = createApp();

export type AppType = typeof app;
