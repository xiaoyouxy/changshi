import { hc } from 'hono/client';
import type { AppType } from '@changshi/server/app';
import type { HealthResponse } from '@changshi/shared';

export const apiClient = hc<AppType>('/');

export async function fetchHealth(): Promise<HealthResponse> {
  const response = await apiClient.api.health.$get();
  if (!response.ok) {
    throw new Error(`Health check failed: ${response.status}`);
  }
  const payload = await response.json();
  if (payload.status !== 'ok') {
    throw new Error('Unexpected health status');
  }
  return payload;
}
