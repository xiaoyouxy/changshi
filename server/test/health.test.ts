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

  it('GET /api/openapi.json returns 200 with all Phase 1 route groups and zero 501 stubs', async () => {
    const res = await app.request('/api/openapi.json');

    expect(res.status).toBe(200);
    const doc = (await res.json()) as {
      openapi?: string;
      info?: { title?: string; version?: string };
      paths?: Record<string, Record<string, { responses?: Record<string, unknown> }>>;
    };

    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info?.title).toBe('Changshi Xiaoben API');
    expect(doc.paths?.['/api/health']?.get).toBeDefined();
    expect(doc.paths?.['/api/auth/login']?.post).toBeDefined();
    expect(doc.paths?.['/api/books']?.get).toBeDefined();
    expect(doc.paths?.['/api/revisions/samples']?.get).toBeDefined();
    expect(doc.paths?.['/api/unlock/config']?.get).toBeDefined();
    expect(doc.paths?.['/api/reviews']?.post).toBeDefined();
    expect(doc.paths?.['/api/reviews/import-guest']?.post).toBeDefined();
    expect(doc.paths?.['/api/progress']?.get).toBeDefined();
    expect(doc.paths?.['/api/progress/defer']?.post).toBeDefined();

    for (const methods of Object.values(doc.paths ?? {})) {
      for (const operation of Object.values(methods)) {
        expect(operation.responses?.['501']).toBeUndefined();
      }
    }
  });
});
