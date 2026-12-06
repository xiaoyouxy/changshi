import { Hono } from 'hono';

export type StubModule = 'books' | 'auth' | 'reviews' | 'unlock';

export function createStubRouter<TModule extends StubModule>(module: TModule): Hono {
  return new Hono().all('*', (c) => {
    return c.json(
      {
        error: 'NOT_IMPLEMENTED' as const,
        module,
      },
      501,
    );
  });
}

export const booksStubRoutes = createStubRouter('books');
export const authStubRoutes = createStubRouter('auth');
export const reviewsStubRoutes = createStubRouter('reviews');
export const unlockStubRoutes = createStubRouter('unlock');
