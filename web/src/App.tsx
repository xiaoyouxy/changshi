import { QueryClientProvider } from '@tanstack/react-query';
import { LazyMotion } from 'motion/react';
import { BrowserRouter } from 'react-router';
import { queryClient } from './lib/query-client';
import { AppRoutes } from './routes';

const loadMotionFeatures = () =>
  import('./lib/motion-features').then((mod) => mod.default);

export function App() {
  return (
    <LazyMotion features={loadMotionFeatures} strict>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </QueryClientProvider>
    </LazyMotion>
  );
}
