import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ChangshiDb } from '../src/db/dexie';

function SmokeBanner({ label }: { readonly label: string }) {
  return <section aria-label="smoke-banner">{label}</section>;
}

describe('web test environment smoke', () => {
  it('renders JSX components under happy-dom', () => {
    render(<SmokeBanner label="常识校本测试基建就绪" />);
    expect(screen.getByText('常识校本测试基建就绪').tagName).toBe('SECTION');
  });

  it('reads and writes Dexie IndexedDB records via fake-indexeddb', async () => {
    const db = new ChangshiDb('changshi-env-smoke');
    try {
      await db.preferences.put({ key: 'dailyNewLimit', value: 25 });
      const stored = await db.preferences.get('dailyNewLimit');
      expect(stored).toEqual({ key: 'dailyNewLimit', value: 25 });
    } finally {
      await db.delete();
    }
  });
});
