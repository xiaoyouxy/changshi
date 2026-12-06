import { HealthResponseSchema } from '@changshi/shared';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';

const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  tags: ['Health'],
  responses: {
    200: {
      content: {
        'application/json': {
          schema: HealthResponseSchema,
        },
      },
      description: 'Service health check',
    },
  },
});

export const healthRoutes = new OpenAPIHono().openapi(healthRoute, (c) => {
  return c.json(
    {
      status: 'ok' as const,
      service: 'changshi-server',
      timestamp: new Date().toISOString(),
    },
    200,
  );
});
