import { HealthResponseSchema } from '@changshi/shared';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app.js';

describe('@changshi/server skeleton routes', () => {
  it('GET /api/health returns 200 matching HealthResponseSchema', async () => {
    const res = await app.request('/api/health');

    expect(res.status).toBe(200);
    const body: unknown = await res.json();
    const parsed = HealthResponseSchema.safeParse(body);

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.status).toBe('ok');
      expect(parsed.data.service).toBe('changshi-server');
    }
  });

  it('GET /api/openapi.json returns 200 with a valid OpenAPI 3.1 document', async () => {
    const res = await app.request('/api/openapi.json');

    expect(res.status).toBe(200);
    const doc = (await res.json()) as {
      openapi?: string;
      info?: { title?: string; version?: string };
      paths?: Record<string, Record<string, unknown>>;
    };

    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info?.title).toBe('Changshi Xiaoben API');
    expect(doc.paths?.['/api/health']?.get).toBeDefined();
  });

  it.each([
    { method: 'GET', path: '/api/books', module: 'books' },
    { method: 'POST', path: '/api/auth/login', module: 'auth' },
    { method: 'POST', path: '/api/reviews', module: 'reviews' },
    { method: 'POST', path: '/api/unlock', module: 'unlock' },
  ])(
    '$method $path returns 501 NOT_IMPLEMENTED for $module stub',
    async ({ method, path, module }) => {
      const res = await app.request(path, { method });

      expect(res.status).toBe(501);
      expect(await res.json()).toEqual({
        error: 'NOT_IMPLEMENTED',
        module,
      });
    },
  );
});
